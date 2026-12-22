import Stripe from 'stripe'
import { expect, it } from 'vitest'
import { StripeGateway } from '../../src/server/stripe-gateway.ts'

/** The real stripe package talks to this instead of api.stripe.com. No account, no network. */
function stub(answers: Record<string, unknown>) {
  const seen: { call: string; body: URLSearchParams }[] = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const call = `${init?.method ?? 'GET'} ${url.pathname}`
    seen.push({ call, body: new URLSearchParams(typeof init?.body === 'string' ? init.body : url.search) })
    return Response.json(answers[call] ?? { error: { message: `no stub for ${call}` } }, { status: answers[call] ? 200 : 404 })
  }
  const stripe = new Stripe('sk_test_not_a_real_key', { httpClient: Stripe.createFetchHttpClient(fakeFetch), maxNetworkRetries: 0 })
  return { seen, gateway: new StripeGateway(stripe, 'https://app.example') }
}

const prices = { object: 'list', data: [{ id: 'price_fleet', object: 'price' }] }

it('opens a subscription Checkout that can be traced back to the company', async () => {
  const { gateway, seen } = stub({
    'GET /v1/prices': prices,
    'POST /v1/checkout/sessions': { id: 'cs_1', object: 'checkout.session', url: 'https://checkout.stripe.com/c/pay/cs_1' },
  })
  const url = await gateway.checkoutUrl({ tenantId: 'tenant-1', customerId: null, email: 'a@b.example', lookupKey: 'fieldboard_fleet_monthly' })
  expect(url).toBe('https://checkout.stripe.com/c/pay/cs_1')
  expect(seen[0]?.body.get('lookup_keys[0]')).toBe('fieldboard_fleet_monthly')
  expect(Object.fromEntries(seen[1]?.body ?? [])).toMatchObject({
    mode: 'subscription',
    'line_items[0][price]': 'price_fleet',
    'line_items[0][quantity]': '1',
    client_reference_id: 'tenant-1',
    'subscription_data[metadata][tenant_id]': 'tenant-1',
    customer_email: 'a@b.example',
  })
})

it('changes the running subscription and reads the period end from its item', async () => {
  const subscription = {
    id: 'sub_1',
    object: 'subscription',
    customer: 'cus_1',
    status: 'active',
    cancel_at_period_end: false,
    metadata: { tenant_id: 'tenant-1' },
    items: { object: 'list', data: [{ id: 'si_1', current_period_end: 1_800_000_000, price: { id: 'price_crew', lookup_key: 'fieldboard_crew_monthly' } }] },
  }
  const { gateway, seen } = stub({
    'GET /v1/prices': prices,
    'GET /v1/subscriptions/sub_1': subscription,
    'POST /v1/subscriptions/sub_1': subscription,
  })
  await gateway.changePlan('sub_1', 'fieldboard_fleet_monthly')
  expect(Object.fromEntries(seen.at(-1)?.body ?? [])).toMatchObject({ 'items[0][id]': 'si_1', 'items[0][price]': 'price_fleet' })
  expect(await gateway.getSubscription('sub_1')).toEqual({
    id: 'sub_1',
    customerId: 'cus_1',
    tenantId: 'tenant-1',
    lookupKey: 'fieldboard_crew_monthly',
    status: 'active',
    currentPeriodEnd: 1_800_000_000,
    cancelAtPeriodEnd: false,
  })
})
