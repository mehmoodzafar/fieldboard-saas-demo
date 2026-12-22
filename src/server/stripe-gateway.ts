import type { Stripe } from 'stripe'
import { fromStripe, type BillingGateway, type CheckoutRequest, type SubscriptionState } from '../domain/billing.ts'

/** The real thing. Used only when STRIPE_SECRET_KEY is set. Tested against a local stub, never a live account. */
export class StripeGateway implements BillingGateway {
  readonly kind = 'stripe'
  readonly #stripe: Stripe
  readonly #origin: string

  constructor(stripe: Stripe, origin: string) {
    this.#stripe = stripe
    this.#origin = origin
  }

  async checkoutUrl(request: CheckoutRequest): Promise<string> {
    const session = await this.#stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: await this.#priceId(request.lookupKey), quantity: 1 }],
      client_reference_id: request.tenantId,
      // On the subscription itself, so any later event can be traced to the company.
      subscription_data: { metadata: { tenant_id: request.tenantId } },
      ...(request.customerId ? { customer: request.customerId } : { customer_email: request.email }),
      success_url: `${this.#origin}/billing?checkout=done`,
      cancel_url: `${this.#origin}/billing`,
    })
    if (!session.url) throw new Error('Stripe returned a Checkout session without a URL')
    return session.url
  }

  async changePlan(subscriptionId: string, lookupKey: string): Promise<void> {
    const [price, subscription] = await Promise.all([
      this.#priceId(lookupKey),
      this.#stripe.subscriptions.retrieve(subscriptionId),
    ])
    const item = subscription.items.data[0]
    if (!item) throw new Error('Subscription has no items')
    await this.#stripe.subscriptions.update(subscriptionId, {
      items: [{ id: item.id, price }],
      proration_behavior: 'create_prorations',
    })
  }

  async portalUrl(customerId: string): Promise<string> {
    const session = await this.#stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${this.#origin}/billing`,
    })
    return session.url
  }

  async getSubscription(id: string): Promise<SubscriptionState | null> {
    return fromStripe(await this.#stripe.subscriptions.retrieve(id))
  }

  async #priceId(lookupKey: string): Promise<string> {
    const { data } = await this.#stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 })
    if (!data[0]) throw new Error(`No active Stripe price has the lookup key ${lookupKey}`)
    return data[0].id
  }
}
