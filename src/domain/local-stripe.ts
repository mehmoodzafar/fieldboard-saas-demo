import {
  handleWebhook,
  type BillingGateway,
  type CheckoutRequest,
  type SubscriptionState,
  type WebhookResult,
  type Webhooks,
} from './billing.ts'
import type { Db, Tx } from './db.ts'
import { AppError } from './errors.ts'
import type { ProofStep } from './proof.ts'
import { randomToken } from './tokens.ts'

/** By its `kind`, not instanceof, for the same bundling reason as in errors.ts. */
export const isSimulator = (gateway: BillingGateway): gateway is LocalStripe => gateway.kind === 'simulated'

export type PortalAction = 'fail_payment' | 'pay' | 'cancel'

interface SimRow {
  id: string
  customer_id: string
  tenant_id: string
  lookup_key: string
  status: string
  current_period_end: number
  cancel_at_period_end: boolean
}

const PERIOD_SECONDS = 30 * 86_400

/**
 * Stands in for Stripe when there is no key. It keeps subscription state, and it sends events
 * signed with the stripe package's own test helper, so the real webhook handler does its real
 * signature check. No card, no money, no network.
 */
export class LocalStripe implements BillingGateway {
  readonly kind = 'simulated'
  readonly #db: Db
  readonly #webhooks: Webhooks
  readonly #secret: string

  constructor(db: Db, webhooks: Webhooks, secret: string) {
    this.#db = db
    this.#webhooks = webhooks
    this.#secret = secret
  }

  async checkoutUrl(request: CheckoutRequest): Promise<string> {
    const id = `cs_local_${randomToken(12)}`
    await this.#db.system((tx) =>
      tx.query('insert into sim_checkouts (id, tenant_id, lookup_key) values ($1, $2, $3)', [
        id,
        request.tenantId,
        request.lookupKey,
      ]),
    )
    return `/simulated-stripe?checkout=${id}`
  }

  async portalUrl(): Promise<string> {
    return '/simulated-stripe'
  }

  async getSubscription(id: string, tx: Tx): Promise<SubscriptionState | null> {
    const [row] = await tx.query<SimRow>('select * from sim_subscriptions where id = $1', [id])
    if (!row) return null
    return {
      id: row.id,
      customerId: row.customer_id,
      tenantId: row.tenant_id,
      lookupKey: row.lookup_key,
      status: row.status,
      currentPeriodEnd: Number(row.current_period_end),
      cancelAtPeriodEnd: row.cancel_at_period_end,
    }
  }

  async changePlan(subscriptionId: string, lookupKey: string): Promise<void> {
    await this.#db.system((tx) =>
      tx.query('update sim_subscriptions set lookup_key = $2 where id = $1', [subscriptionId, lookupKey]),
    )
    await this.#send('customer.subscription.updated', { id: subscriptionId, object: 'subscription' })
  }

  /** What the simulated checkout page shows. Only for the company that started it. */
  async readCheckout(id: string, tenantId: string): Promise<{ plan: string; priceCents: number } | null> {
    return this.#db.system(async (tx) => {
      const [row] = await tx.query<{ plan: string; priceCents: number }>(
        `select p.name as plan, p.price_cents as "priceCents" from sim_checkouts c
         join plans p on p.lookup_key = c.lookup_key
         where c.id = $1 and c.tenant_id = $2 and not c.done`,
        [id, tenantId],
      )
      return row ?? null
    })
  }

  async payCheckout(id: string, tenantId: string): Promise<void> {
    const sub = await this.#db.system(async (tx) => {
      const [checkout] = await tx.query<{ lookup_key: string }>(
        'update sim_checkouts set done = true where id = $1 and tenant_id = $2 and not done returning lookup_key',
        [id, tenantId],
      )
      if (!checkout) throw new AppError('not_found', 'This checkout is finished or does not exist.')
      const [known] = await tx.query<{ stripe_customer_id: string | null }>(
        'select stripe_customer_id from subscriptions where tenant_id = $1',
        [tenantId],
      )
      const row = {
        id: `sub_local_${randomToken(9)}`,
        customer: known?.stripe_customer_id ?? `cus_local_${randomToken(9)}`,
      }
      await tx.query(
        `insert into sim_subscriptions (id, customer_id, tenant_id, lookup_key, status, current_period_end)
         values ($1, $2, $3, $4, 'active', $5)`,
        [row.id, row.customer, tenantId, checkout.lookup_key, Math.floor(Date.now() / 1000) + PERIOD_SECONDS],
      )
      return row
    })
    await this.#send('checkout.session.completed', { id, object: 'checkout.session', subscription: sub.id, customer: sub.customer })
    await this.#send('customer.subscription.created', { id: sub.id, object: 'subscription' })
    await this.#send('invoice.paid', invoiceFor(sub.id))
  }

  async portal(tenantId: string, action: PortalAction): Promise<void> {
    const status = { fail_payment: 'past_due', pay: 'active', cancel: 'canceled' }[action]
    const row = await this.#db.system(async (tx) => {
      const [updated] = await tx.query<{ id: string }>(
        `update sim_subscriptions set status = $2
         where id = (select stripe_subscription_id from subscriptions where tenant_id = $1) and status <> 'canceled'
         returning id`,
        [tenantId, status],
      )
      return updated
    })
    if (!row) throw new AppError('rule', 'There is no running subscription.')
    if (action === 'fail_payment') await this.#send('invoice.payment_failed', invoiceFor(row.id))
    if (action === 'pay') await this.#send('invoice.paid', invoiceFor(row.id))
    await this.#send(action === 'cancel' ? 'customer.subscription.deleted' : 'customer.subscription.updated', {
      id: row.id,
      object: 'subscription',
    })
  }

  /** Attacks the webhook handler and reports its answers. Leaves the subscription as it was. */
  async probeWebhook(tenantId: string): Promise<ProofStep[]> {
    const read = () =>
      this.#db.system(async (tx) => {
        const [row] = await tx.query<{ id: string | null; plan_id: string; status: string }>(
          'select stripe_subscription_id as id, plan_id, status from subscriptions where tenant_id = $1',
          [tenantId],
        )
        return row
      })
    const before = await read()
    if (!before?.id) throw new AppError('rule', 'This check needs a running subscription. Pick a plan first.')
    // The body claims the subscription is cancelled. In the simulated Stripe account it is not.
    const lie = { id: before.id, object: 'subscription', status: 'canceled' }
    const make = (secret: string, timestamp?: number) =>
      signedEvent(this.#webhooks, secret, 'customer.subscription.deleted', lie, { timestamp })
    const post = (event: { body: string; signature: string }) =>
      handleWebhook({ db: this.#db, gateway: this, webhooks: this.#webhooks, secret: this.#secret }, event.body, event.signature)
    const answer = (r: WebhookResult) => `${r.status} ${r.outcome}`
    const ran = (event: { signature: string }) =>
      `webhook handler, customer.subscription.deleted\nstripe-signature: ${event.signature.slice(0, 34)}...`

    const fake = await make('whsec_guessed_by_an_attacker')
    const forged = await post(fake)
    const stale = await make(this.#secret, Math.floor(Date.now() / 1000) - 3600)
    const old = await post(stale)
    const real = await make(this.#secret)
    const first = await post(real)
    const again = await post(real)
    const after = await read()
    const unchanged = after?.plan_id === before.plan_id && after.status === before.status
    return [
      { label: 'Event signed with the wrong secret', ran: ran(fake), got: answer(forged), held: forged.status === 400 },
      { label: 'Real event captured and replayed an hour later', ran: ran(stale), got: answer(old), held: old.status === 400 },
      {
        label: 'Late event that says "cancelled" about a subscription that is running',
        ran: ran(real),
        got: `${answer(first)}. Plan is ${after?.plan_id}, ${after?.status}, because the handler reads the current state`,
        held: first.status === 200 && unchanged,
      },
      { label: 'The same event delivered twice', ran: ran(real), got: answer(again), held: again.outcome === 'duplicate' },
    ]
  }

  async #send(type: string, object: Record<string, unknown>): Promise<WebhookResult> {
    const { body, signature } = await signedEvent(this.#webhooks, this.#secret, type, object)
    const result = await handleWebhook(
      { db: this.#db, gateway: this, webhooks: this.#webhooks, secret: this.#secret },
      body,
      signature,
    )
    if (result.status !== 200) throw new AppError('server', 'The simulated event was not accepted.')
    return result
  }
}

const invoiceFor = (subscription: string) => ({
  id: `in_local_${randomToken(9)}`,
  object: 'invoice',
  parent: { type: 'subscription_details', subscription_details: { subscription } },
})

/** An event body and header, signed the way the stripe package documents for tests. */
export async function signedEvent(
  webhooks: Webhooks,
  secret: string,
  type: string,
  object: Record<string, unknown>,
  options: { id?: string; timestamp?: number } = {},
): Promise<{ body: string; signature: string }> {
  const body = JSON.stringify({
    id: options.id ?? `evt_local_${randomToken(12)}`,
    object: 'event',
    type,
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    data: { object },
  })
  const signature = await webhooks.generateTestHeaderStringAsync({ payload: body, secret, timestamp: options.timestamp })
  return { body, signature }
}
