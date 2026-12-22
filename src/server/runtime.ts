import { randomBytes } from 'node:crypto'
import Stripe from 'stripe'
import type { BillingGateway } from '../domain/billing.ts'
import type { Db } from '../domain/db.ts'
import { LocalStripe } from '../domain/local-stripe.ts'
import { hashPassword } from './passwords.ts'
import { pgDb } from './pg-db.ts'
import { openPglite } from './pglite-node.ts'
import { StripeGateway } from './stripe-gateway.ts'

export interface Runtime {
  db: Db
  gateway: BillingGateway
  webhookSecret: string
  /** One-click demo sign-in and the "try to break it" page. Never on when DATABASE_URL is set. */
  demo: boolean
}

export const APP_ORIGIN = process.env.APP_ORIGIN ?? 'http://127.0.0.1:4103'

async function start(): Promise<Runtime> {
  const { DATABASE_URL, DATABASE_SERVICE_URL, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, PGLITE_DIR } = process.env

  if (DATABASE_URL) {
    if (!DATABASE_SERVICE_URL || !STRIPE_SECRET_KEY || !STRIPE_WEBHOOK_SECRET) {
      throw new Error('With DATABASE_URL set, DATABASE_SERVICE_URL, STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are required too.')
    }
    return {
      db: pgDb(DATABASE_URL, DATABASE_SERVICE_URL).db,
      gateway: new StripeGateway(new Stripe(STRIPE_SECRET_KEY), APP_ORIGIN),
      webhookSecret: STRIPE_WEBHOOK_SECRET,
      demo: false,
    }
  }

  // Demo accounts get a random password nobody knows. Visitors use the demo buttons.
  const demoPassword = process.env.DEMO_PASSWORD ?? randomBytes(24).toString('hex')
  const { db } = await openPglite({ dir: PGLITE_DIR, passwordHash: await hashPassword(demoPassword) })
  const webhookSecret = STRIPE_WEBHOOK_SECRET ?? `whsec_local_${randomBytes(24).toString('hex')}`
  return { db, gateway: new LocalStripe(db, Stripe.webhooks, webhookSecret), webhookSecret, demo: true }
}

const store = globalThis as typeof globalThis & { fieldboard?: Promise<Runtime> }

/** One database per process. Kept on globalThis so hot reload does not open a second one. */
export function runtime(): Promise<Runtime> {
  store.fieldboard ??= start().catch((error: unknown) => {
    store.fieldboard = undefined
    throw error
  })
  return store.fieldboard
}
