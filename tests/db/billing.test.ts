import Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handleWebhook, type BillingGateway } from '../../src/domain/billing.ts'
import { signedEvent } from '../../src/domain/local-stripe.ts'
import { HELEN, IMOGEN, openWorld, SECRET, type Actor, type World } from '../helpers.ts'

let world: World
let helen: Actor
let imogen: Actor

beforeAll(async () => {
  world = await openWorld()
  helen = await world.as(HELEN)
  imogen = await world.as(IMOGEN)
})
afterAll(() => world.close())

const NORTHSIDE_SUB = 'sub_local_northside'
const post = (event: { body: string; signature: string | null }, gateway: BillingGateway = world.gateway) =>
  handleWebhook({ db: world.db, gateway, webhooks: Stripe.webhooks, secret: SECRET }, event.body, event.signature)
const event = (type: string, object: object, options?: { id?: string; timestamp?: number }, secret = SECRET) =>
  signedEvent(Stripe.webhooks, secret, type, object as Record<string, unknown>, options)
/** Changes the pretend Stripe account without sending any event. */
const setInStripe = (id: string, status: string, plan = 'fieldboard_crew_monthly') =>
  world.db.system((tx) => tx.query('update sim_subscriptions set status = $2, lookup_key = $3 where id = $1', [id, status, plan]))
const planOf = async (who: Actor) => {
  const { subscription, usage } = await who.call('billing.get', {})
  return [subscription.planId, subscription.status, usage.planId]
}

describe('signature', () => {
  const object = { id: NORTHSIDE_SUB, object: 'subscription' }
  it('refuses forged, unsigned, edited and hour-old events', async () => {
    const good = await event('customer.subscription.updated', object)
    const cases = [
      await event('customer.subscription.updated', object, {}, 'whsec_guess'),
      { body: good.body, signature: null },
      { body: good.body.replace('updated', 'deleted'), signature: good.signature },
      await event('customer.subscription.updated', object, { timestamp: Math.floor(Date.now() / 1000) - 3600 }),
    ]
    for (const c of cases) expect(await post(c)).toEqual({ status: 400, outcome: 'rejected' })
    const stored = await world.db.system((tx) => tx.query('select id from stripe_events'))
    expect(stored).toEqual([])
  })
})

describe('delivery', () => {
  it('applies an event once, also when ten copies arrive together', async () => {
    const one = await event('customer.subscription.updated', { id: NORTHSIDE_SUB, object: 'subscription' })
    const results = await Promise.all(Array.from({ length: 10 }, () => post(one)))
    expect(results.filter((r) => r.outcome === 'applied')).toHaveLength(1)
    expect(results.filter((r) => r.outcome === 'duplicate')).toHaveLength(9)
  })

  it('ends on the newest state whatever the order of the events', async () => {
    const paid = await event('invoice.paid', { id: 'in_1', parent: { type: 'subscription_details', subscription_details: { subscription: NORTHSIDE_SUB } } })
    const failed = await event('invoice.payment_failed', { id: 'in_1', parent: { type: 'subscription_details', subscription_details: { subscription: NORTHSIDE_SUB } } })
    // In Stripe: failed first, then paid. Delivered: paid first, failed late.
    await setInStripe(NORTHSIDE_SUB, 'active')
    await post(paid)
    await post(failed)
    expect(await planOf(helen)).toEqual(['crew', 'active', 'crew'])
  })

  it('answers 500 and forgets the event when Stripe cannot be read, so the retry works', async () => {
    const e = await event('customer.subscription.updated', { id: NORTHSIDE_SUB, object: 'subscription' })
    const down: BillingGateway = {
      kind: 'stripe',
      checkoutUrl: () => Promise.reject(new Error('down')),
      changePlan: () => Promise.reject(new Error('down')),
      portalUrl: () => Promise.reject(new Error('down')),
      getSubscription: () => Promise.reject(new Error('Stripe is down')),
    }
    const log = console.error
    console.error = () => undefined
    expect((await post(e, down)).status).toBe(500)
    console.error = log
    expect(await post(e)).toEqual({ status: 200, outcome: 'applied' })
  })

  it('answers 200 to events it does not use', async () => {
    expect(await post(await event('customer.created', { id: 'cus_x' }))).toEqual({ status: 200, outcome: 'ignored' })
    expect(await post(await event('customer.subscription.updated', { id: 'sub_unknown' }))).toEqual({ status: 200, outcome: 'ignored' })
  })
})

describe('checkout and plan limits', () => {
  it('stops a fourth person on Starter, and lets them in after checkout', async () => {
    const invite = () => imogen.call('crew.invite', { email: 'fourth@harborlane.example', role: 'technician' })
    expect(await planOf(imogen)).toEqual(['starter', 'none', 'starter'])
    await expect(invite()).rejects.toMatchObject({ code: 'plan_limit', message: 'The Starter plan allows 3 people, counting open invites.' })

    const { url } = await imogen.call('billing.change', { planId: 'crew' })
    const id = new URLSearchParams(url?.split('?')[1]).get('checkout') ?? ''
    expect(await planOf(imogen)).toEqual(['starter', 'none', 'starter']) // opening checkout gives nothing
    await expect(helen.call('sim.pay', { id })).rejects.toMatchObject({ code: 'not_found' }) // not her checkout
    await imogen.call('sim.pay', { id })
    expect(await planOf(imogen)).toEqual(['crew', 'active', 'crew'])
    await expect(imogen.call('sim.pay', { id })).rejects.toMatchObject({ code: 'not_found' }) // works once
    await invite()
  })

  it('changes a running subscription instead of selling a second one', async () => {
    expect(await imogen.call('billing.change', { planId: 'fleet' })).toEqual({ url: null })
    expect((await planOf(imogen))[0]).toBe('fleet')
  })

  it('keeps access while a payment is late, and drops to Starter when it ends', async () => {
    await imogen.call('sim.portal', { action: 'fail_payment' })
    expect(await planOf(imogen)).toEqual(['fleet', 'past_due', 'fleet'])
    await imogen.call('sim.portal', { action: 'cancel' })
    expect(await planOf(imogen)).toEqual(['fleet', 'canceled', 'starter'])
    await expect(imogen.call('crew.invite', { email: 'fifth@harborlane.example', role: 'technician' })).rejects.toMatchObject({ code: 'plan_limit' })
  })

  it('ignores a late event about the old subscription after a new one started', async () => {
    const [old] = await world.db.system((tx) =>
      tx.query<{ id: string }>(`select id from sim_subscriptions where status = 'canceled'`),
    )
    const { url } = await imogen.call('billing.change', { planId: 'crew' })
    await imogen.call('sim.pay', { id: new URLSearchParams(url?.split('?')[1]).get('checkout') ?? '' })
    expect(await post(await event('customer.subscription.deleted', { id: old?.id }))).toEqual({ status: 200, outcome: 'ignored' })
    expect(await planOf(imogen)).toEqual(['crew', 'active', 'crew'])
  })

  it('counts jobs on the server, also when they are added at the same time', async () => {
    await imogen.call('sim.portal', { action: 'cancel' })
    const customerId = (await imogen.call('customer.list', {}))[0]?.id ?? ''
    const add = () => imogen.call('job.create', { title: 'One more', durationMinutes: 60, customerId })
    const results = await Promise.allSettled(Array.from({ length: 45 }, add)) // 3 exist, 40 allowed
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(37)
    await expect(add()).rejects.toMatchObject({ code: 'plan_limit' })
  })
})
