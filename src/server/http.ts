import { timingSafeEqual } from 'node:crypto'
import { cookies } from 'next/headers'
import { NextResponse, type NextRequest } from 'next/server'
import type { z } from 'zod'
import { AppError, toAppError } from '../domain/errors.ts'
import { SESSION_DAYS } from '../domain/sessions.ts'
import { sha256 } from '../domain/tokens.ts'
import { APP_ORIGIN, runtime } from './runtime.ts'

const HTTPS = APP_ORIGIN.startsWith('https://')
/** The __Host- prefix makes browsers refuse the cookie unless it is secure and bound to this host. */
export const COOKIE = HTTPS ? '__Host-fieldboard' : 'fieldboard'
const MAX_BODY = 64 * 1024

export interface ServerSession {
  hash: string
  csrfToken: string
}

/** Looks the cookie up in the database on every request, so sign-out and removal act at once. */
export async function currentSession(): Promise<ServerSession | null> {
  const token = (await cookies()).get(COOKIE)?.value
  if (!token) return null
  const hash = await sha256(token)
  const { db } = await runtime()
  const [row] = await db.system((tx) =>
    tx.query<{ csrf: string }>(
      `select s.csrf_token as csrf from sessions s
       join memberships m on m.tenant_id = s.tenant_id and m.user_id = s.user_id
       where s.token_hash = $1 and s.expires_at > now() and m.active`,
      [hash],
    ),
  )
  return row ? { hash, csrfToken: row.csrf } : null
}

/** Signs in: drops the session this browser had before, and sets the new cookie. */
export async function startSession(session: { token: string }): Promise<void> {
  await endSession()
  ;(await cookies()).set(COOKIE, session.token, {
    httpOnly: true,
    secure: HTTPS,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
  })
}

export async function endSession(): Promise<void> {
  const jar = await cookies()
  const token = jar.get(COOKIE)?.value
  if (!token) return
  const hash = await sha256(token)
  const { db } = await runtime()
  await db.system((tx) => tx.query('delete from sessions where token_hash = $1 or expires_at < now()', [hash]))
  jar.delete(COOKIE)
}

/** First CSRF check: the browser itself says which site sent the request. */
export function assertSameOrigin(request: NextRequest): void {
  const site = request.headers.get('sec-fetch-site')
  const origin = request.headers.get('origin')
  if ((site && site !== 'same-origin') || (origin && origin !== APP_ORIGIN)) {
    throw new AppError('csrf', 'This request came from another site.')
  }
}

/** Second CSRF check: a token tied to the session that another site cannot read. */
export function assertCsrfToken(request: NextRequest, session: ServerSession): void {
  const sent = Buffer.from(request.headers.get('x-csrf-token') ?? '')
  const expected = Buffer.from(session.csrfToken)
  if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
    throw new AppError('csrf', 'Your page is out of date. Reload it and try again.')
  }
}

/** Only believed when a proxy you control sets it. */
export function clientAddress(request: NextRequest): string | null {
  if (process.env.TRUST_PROXY !== '1') return null
  return request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? null
}

export async function readText(request: NextRequest, limit = MAX_BODY): Promise<string> {
  if (Number(request.headers.get('content-length') ?? 0) > limit) throw new AppError('invalid', 'The request is too large.')
  const body = await request.text()
  if (body.length > limit) throw new AppError('invalid', 'The request is too large.')
  return body
}

export async function readJson(request: NextRequest): Promise<unknown> {
  const body = await readText(request)
  try {
    return body ? JSON.parse(body) : {}
  } catch {
    throw new AppError('invalid', 'The request is not valid JSON.')
  }
}

export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  const issue = result.error.issues[0]
  throw new AppError('invalid', issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid input.')
}

/** Wraps a handler so every failure becomes the same small JSON shape and no stack trace leaks. */
export function handler<A extends unknown[]>(run: (request: NextRequest, ...args: A) => Promise<unknown>) {
  return async (request: NextRequest, ...args: A): Promise<NextResponse> => {
    try {
      return NextResponse.json((await run(request, ...args)) ?? null, { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      const app = toAppError(error)
      if (app.code === 'server') console.error(error)
      return NextResponse.json(
        { error: { code: app.code, message: app.message } },
        {
          status: app.status,
          headers: { 'cache-control': 'no-store', ...(app.retryAfter ? { 'retry-after': String(app.retryAfter) } : {}) },
        },
      )
    }
  }
}
