import type { NextRequest } from 'next/server'
import Stripe from 'stripe'
import { handleWebhook } from '../../../../src/domain/billing.ts'
import { readText } from '../../../../src/server/http.ts'
import { runtime } from '../../../../src/server/runtime.ts'

/** No session and no CSRF check here: the signature over the raw body is the only proof that counts. */
export async function POST(request: NextRequest): Promise<Response> {
  const body = await readText(request, 512 * 1024).catch(() => null)
  if (body === null) return Response.json({ received: false }, { status: 413 })
  const { db, gateway, webhookSecret } = await runtime()
  const result = await handleWebhook(
    { db, gateway, webhooks: Stripe.webhooks, secret: webhookSecret },
    body,
    request.headers.get('stripe-signature'),
  )
  return Response.json({ received: result.status === 200, outcome: result.outcome }, { status: result.status })
}
