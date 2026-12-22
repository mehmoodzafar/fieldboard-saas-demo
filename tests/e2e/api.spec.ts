import { expect, request, test, type APIRequestContext } from '@playwright/test'
import Stripe from 'stripe'

/** Straight HTTP against the built server, no page involved. */
const BASE = 'http://127.0.0.1:4103'
const SECRET = 'whsec_e2e_only'
const PASSWORD = 'e2e-only-password'

interface Client {
  http: APIRequestContext
  csrf: string
  op(name: string, data?: object): Promise<{ status: number; body: unknown }>
}

async function signIn(email: string): Promise<Client> {
  const http = await request.newContext({ baseURL: BASE })
  const login = await http.post('/api/auth/login', { data: { email, password: PASSWORD } })
  expect(login.status(), await login.text()).toBe(200)
  const cookie = login.headers()['set-cookie'] ?? ''
  expect(cookie).toContain('HttpOnly')
  expect(cookie).toContain('SameSite=lax')
  // The CSRF token is only inside the page, where another site cannot read it.
  const csrf = /csrfToken\\?":\\?"([\w-]+)/.exec(await (await http.get('/board')).text())?.[1] ?? ''
  expect(csrf).not.toBe('')
  return {
    http,
    csrf,
    op: async (name, data = {}) => {
      const r = await http.post(`/api/op/${name}`, { data, headers: { 'x-csrf-token': csrf } })
      return { status: r.status(), body: (await r.json()) as unknown }
    },
  }
}

test('one company cannot reach another through the API', async () => {
  const theo = await signIn('theo@northside.example')
  const callum = await signIn('callum@harborlane.example')
  const jobs = (await callum.op('job.list')).body as { id: string; version: number; techId: string }[]
  const job = jobs[0]
  if (!job) throw new Error('no job')
  const at = '2027-06-01T14:00:00.000Z'
  const attacks: [string, object, number][] = [
    ['job.get', { id: job.id }, 404],
    ['job.status', { id: job.id, status: 'cancelled' }, 404],
    ['job.book', { id: job.id, techId: job.techId, startsAt: at, version: job.version }, 404],
    ['job.unbook', { id: job.id, version: job.version }, 404],
    ['ticket.create', { jobId: job.id, subject: 'x', body: 'x' }, 403],
  ]
  for (const [name, input, status] of attacks) expect((await theo.op(name, input)).status, name).toBe(status)
  const mine = (await theo.op('job.list')).body as { id: string }[]
  expect(mine.some((j) => j.id === job.id)).toBe(false)
  // An extra tenant id in the request changes nothing.
  const smuggled = (await theo.op('job.list', { tenantId: 'x', tenant_id: 'x' })).body as unknown[]
  expect(smuggled).toHaveLength(mine.length)
  expect((await callum.op('job.list')).body).toEqual(jobs)
})

test('no session, no token or a foreign origin means no', async () => {
  const anonymous = await request.newContext({ baseURL: BASE })
  expect((await anonymous.post('/api/op/job.list', { data: {} })).status()).toBe(401)
  expect((await anonymous.get('/board', { maxRedirects: 0 })).status()).toBe(307)

  const { http, csrf } = await signIn('theo@northside.example')
  const post = (headers: Record<string, string>) => http.post('/api/op/job.list', { data: {}, headers })
  expect((await post({})).status()).toBe(403)
  expect((await post({ 'x-csrf-token': 'guess' })).status()).toBe(403)
  expect((await post({ 'x-csrf-token': csrf, origin: 'https://evil.example' })).status()).toBe(403)
  expect((await post({ 'x-csrf-token': csrf, 'sec-fetch-site': 'cross-site' })).status()).toBe(403)
  expect((await post({ 'x-csrf-token': csrf })).status()).toBe(200)
  expect((await http.post('/api/auth/demo', { data: { role: 'owner' }, headers: { origin: 'https://evil.example' } })).status()).toBe(403)

  // Signing out ends the session on the server, not only in the browser.
  const cookie = (await http.storageState()).cookies.map((c) => `${c.name}=${c.value}`).join('; ')
  expect((await http.post('/api/auth/logout', { data: {}, headers: { 'x-csrf-token': csrf } })).status()).toBe(200)
  expect((await anonymous.post('/api/op/job.list', { data: {}, headers: { cookie, 'x-csrf-token': csrf } })).status()).toBe(401)
})

test('bad input gets a clear answer and no stack trace', async () => {
  const { op, http, csrf } = await signIn('theo@northside.example')
  expect((await op('job.book', { id: 'not-an-id' })).status).toBe(422)
  expect((await op('__proto__')).status).toBe(404)
  const broken = await http.post('/api/op/job.list', { data: '{', headers: { 'x-csrf-token': csrf, 'content-type': 'application/json' } })
  expect(broken.status()).toBe(422)
  const huge = await http.post('/api/op/job.list', { data: { search: 'x'.repeat(100_000) }, headers: { 'x-csrf-token': csrf } })
  expect(huge.status()).toBe(422)
})

test('the login limit answers 429 with a wait time', async () => {
  const http = await request.newContext({ baseURL: BASE })
  const guess = () => http.post('/api/auth/login', { data: { email: 'imogen@harborlane.example', password: 'wrong' } })
  for (let i = 0; i < 5; i++) expect((await guess()).status()).toBe(401)
  const blocked = await guess()
  expect(blocked.status()).toBe(429)
  expect(Number(blocked.headers()['retry-after'])).toBeGreaterThan(0)
})

test('the webhook route checks the signature over the raw body', async () => {
  const http = await request.newContext({ baseURL: BASE })
  // Spaces and key order on purpose: parsing and re-writing the body would break the signature.
  const payload = `{ "id": "evt_http_1",  "object": "event", "type": "customer.subscription.updated", "data": { "object": { "id": "sub_local_northside" } } }`
  const send = (signature: string, body = payload) =>
    http.post('/api/stripe/webhook', { data: Buffer.from(body), headers: { 'stripe-signature': signature, 'content-type': 'application/json' } })
  const good = Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET })
  expect((await send(Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_guess' }))).status()).toBe(400)
  expect((await send(good, payload.replace('updated', 'deleted'))).status()).toBe(400)
  const first = await send(good)
  expect([first.status(), ((await first.json()) as { outcome: string }).outcome]).toEqual([200, 'applied'])
  const again = await send(good)
  expect([again.status(), ((await again.json()) as { outcome: string }).outcome]).toEqual([200, 'duplicate'])
})
