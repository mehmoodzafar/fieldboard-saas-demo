import type { Stripe } from 'stripe'
import type { Db, Tx } from './db.ts'
import { AppError } from './errors.ts'

/** The few fields of a Stripe subscription this app acts on. */
export interface SubscriptionState {
  id: string
  customerId: string
  tenantId: string | null
  lookupKey: string | null
  status: string
  currentPeriodEnd: number | null
  cancelAtPeriodEnd: boolean
}

export interface CheckoutRequest {
  tenantId: string
  customerId: string | null
  email: string
  lookupKey: string
}

/** Real Stripe and the local simulator both implement this. */
export interface BillingGateway {
  readonly kind: 'stripe' | 'simulated'
  checkoutUrl(request: CheckoutRequest): Promise<string>
  changePlan(subscriptionId: string, lookupKey: string): Promise<void>
  portalUrl(customerId: string): Promise<string>
  /** Always the newest state. The simulator reads it through the open transaction. */
  getSubscription(id: string, tx: Tx): Promise<SubscriptionState | null>
}

const LIVE = new Set(['active', 'trialing', 'past_due', 'incomplete', 'unpaid', 'paused'])
export const isLive = (status: string) => LIVE.has(status)

export function fromStripe(sub: Stripe.Subscription): SubscriptionState {
  const item = sub.items.data[0]
  return {
    id: sub.id,
    customerId: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
    tenantId: sub.metadata.tenant_id ?? null,
    lookupKey: item?.price.lookup_key ?? null,
    status: sub.status,
    // Lives on the item, not on the subscription, since API version 2025-03-31.basil.
    currentPeriodEnd: item?.current_period_end ?? null,
    cancelAtPeriodEnd: sub.cancel_at_period_end,
  }
}

const idOf = (ref: string | { id: string } | null | undefined) => (typeof ref === 'string' ? ref : (ref?.id ?? null))

export function subscriptionIdOf(event: Stripe.Event): string | null {
  switch (event.type) {
    case 'checkout.session.completed':
      return idOf(event.data.object.subscription)
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed':
      return event.data.object.id
    case 'invoice.paid':
    case 'invoice.payment_failed':
      return idOf(event.data.object.parent?.subscription_details?.subscription)
    default:
      return null
  }
}

export type Outcome = 'applied' | 'duplicate' | 'ignored'

/**
 * Applies one verified event exactly once.
 * - Duplicates: the event id is a primary key, written in the same transaction as the change.
 * - Order: Stripe does not promise order and says not to sort by `created`. So the event is only
 *   a hint that something changed, and the current subscription is read from Stripe every time.
 * - Failure: anything thrown rolls the event id back too, so Stripe's retry gets a clean run.
 */
export async function applyEvent(db: Db, gateway: BillingGateway, event: Stripe.Event): Promise<Outcome> {
  return db.system(async (tx) => {
    const fresh = await tx.query(
      `insert into stripe_events (id, type, outcome) values ($1, $2, 'ignored') on conflict (id) do nothing returning id`,
      [event.id, event.type],
    )
    if (fresh.length === 0) return 'duplicate'

    const subscriptionId = subscriptionIdOf(event)
    if (!subscriptionId) return 'ignored'

    // One event per subscription at a time, taken before the read, so an older read can never win.
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [subscriptionId])
    const state = await gateway.getSubscription(subscriptionId, tx)
    if (!state) return 'ignored'

    const [row] = await tx.query<{ tenant_id: string; stripe_subscription_id: string | null; status: string }>(
      `select tenant_id, stripe_subscription_id, status from subscriptions
       where stripe_customer_id = $1 or tenant_id::text = $2
       order by (stripe_customer_id = $1) desc nulls last limit 1 for update`,
      [state.customerId, state.tenantId],
    )
    const [plan] = await tx.query<{ id: string }>('select id from plans where lookup_key = $1', [state.lookupKey])
    if (!row || !plan) return 'ignored'
    await tx.query('update stripe_events set tenant_id = $2 where id = $1', [event.id, row.tenant_id])

    // A late event about an old, ended subscription must not switch off the new one.
    const isOld = row.stripe_subscription_id !== null && row.stripe_subscription_id !== state.id
    if (isOld && isLive(row.status) && !isLive(state.status)) return 'ignored'

    await tx.query(
      `update subscriptions set plan_id = $2, status = $3, stripe_customer_id = $4, stripe_subscription_id = $5,
         current_period_end = to_timestamp($6::double precision), cancel_at_period_end = $7, updated_at = now()
       where tenant_id = $1`,
      [row.tenant_id, plan.id, state.status, state.customerId, state.id, state.currentPeriodEnd, state.cancelAtPeriodEnd],
    )
    await tx.query(`update stripe_events set outcome = 'applied' where id = $1`, [event.id])
    return 'applied'
  })
}

export type Webhooks = Pick<
  typeof Stripe.webhooks,
  'constructEventAsync' | 'generateTestHeaderStringAsync'
>

export interface WebhookResult {
  status: number
  outcome: Outcome | 'rejected' | 'failed'
}

export async function handleWebhook(
  deps: { db: Db; gateway: BillingGateway; webhooks: Webhooks; secret: string },
  rawBody: string,
  signature: string | null,
): Promise<WebhookResult> {
  let event: Stripe.Event
  try {
    event = await deps.webhooks.constructEventAsync(rawBody, signature ?? '', deps.secret)
  } catch {
    return { status: 400, outcome: 'rejected' }
  }
  try {
    return { status: 200, outcome: await applyEvent(deps.db, deps.gateway, event) }
  } catch (error) {
    console.error('stripe webhook failed', event.id, error)
    return { status: 500, outcome: 'failed' }
  }
}

/** Decides between a first Checkout and a change to the running subscription. */
export async function startPlanChange(
  db: Db,
  sessionHash: string,
  gateway: BillingGateway,
  planId: string,
): Promise<{ url: string | null }> {
  const { current, lookupKey } = await db.member(sessionHash, async (tx) => {
    const [current] = await tx.query<{
      tenant_id: string
      email: string
      plan_id: string
      status: string
      stripe_customer_id: string | null
      stripe_subscription_id: string | null
    }>(
      `select s.*, u.email from subscriptions s, users u where u.id = (select app.user_id())`,
    )
    if (!current) throw new AppError('forbidden', 'Only the owner can change the plan.')
    const [plan] = await tx.query<{ lookup_key: string | null }>('select lookup_key from plans where id = $1', [planId])
    return { current, lookupKey: plan?.lookup_key }
  })
  if (!lookupKey) throw new AppError('invalid', 'Pick a paid plan. To stop paying, use the billing portal.')

  if (current.stripe_subscription_id && isLive(current.status)) {
    if (current.plan_id === planId) throw new AppError('rule', 'You are already on this plan.')
    // A second Checkout here would bill the customer twice.
    await gateway.changePlan(current.stripe_subscription_id, lookupKey)
    return { url: null }
  }
  const url = await gateway.checkoutUrl({
    tenantId: current.tenant_id,
    customerId: current.stripe_customer_id,
    email: current.email,
    lookupKey,
  })
  return { url }
}
