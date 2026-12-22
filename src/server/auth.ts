import { z } from 'zod'
import type { Db, Tx } from '../domain/db.ts'
import { AppError } from '../domain/errors.ts'
import { createSession } from '../domain/sessions.ts'
import { sha256 } from '../domain/tokens.ts'
import { hashPassword, verifyPassword } from './passwords.ts'

type NewSession = { token: string; hash: string }

const WINDOW_MINUTES = 15
const MAX_PER_ACCOUNT = 5
const MAX_PER_ADDRESS = 30

const email = z.email().max(254).transform((v) => v.trim().toLowerCase())
const password = z.string().min(10, 'Use at least 10 characters.').max(200)
const name = z.string().trim().min(1).max(80)

export const loginInput = z.object({ email, password: z.string().min(1).max(200) })
export const signupInput = z.object({ company: name, name, email, password, timezone: z.string().max(60) })
export const acceptInput = z.object({ token: z.string().min(20).max(100), name, password })

/** Counted in the database, so it also holds with several server processes. */
async function countAttempt(db: Db, keys: { key: string; max: number }[]): Promise<void> {
  const wait = await db.system(async (tx) => {
    await tx.query('delete from login_attempts where at < now() - make_interval(mins => $1)', [WINDOW_MINUTES])
    let longest = 0
    for (const { key, max } of keys) {
      // One request per key at a time, so parallel guesses cannot slip past the count.
      await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [key])
      const [row] = await tx.query<{ n: number; wait: number }>(
        `select count(*)::int as n,
           coalesce(ceil(extract(epoch from min(at) + make_interval(mins => $2) - now())), 0)::int as wait
         from login_attempts where key = $1`,
        [key, WINDOW_MINUTES],
      )
      if (row && row.n >= max) longest = Math.max(longest, row.wait, 1)
    }
    if (longest === 0) {
      for (const { key } of keys) await tx.query('insert into login_attempts (key) values ($1)', [key])
    }
    return longest
  })
  if (wait > 0) throw new AppError('rate_limited', `Too many tries. Wait ${Math.ceil(wait / 60)} min and try again.`, wait)
}

const limitsFor = (account: string, address: string | null) => [
  { key: `account:${account}`, max: MAX_PER_ACCOUNT },
  ...(address ? [{ key: `address:${address}`, max: MAX_PER_ADDRESS }] : []),
]

const forgetAttempts = (tx: Tx, account: string) =>
  tx.query('delete from login_attempts where key = $1', [`account:${account}`])

export async function login(db: Db, input: z.output<typeof loginInput>, address: string | null): Promise<NewSession> {
  await countAttempt(db, limitsFor(input.email, address))
  const [user] = await db.system((tx) =>
    tx.query<{ id: string; password_hash: string }>('select id, password_hash from users where lower(email) = $1', [
      input.email,
    ]),
  )
  // Outside any transaction: hashing is slow on purpose.
  if (!(await verifyPassword(input.password, user?.password_hash)) || !user) {
    throw new AppError('unauthenticated', 'Email or password is wrong.')
  }
  return db.system(async (tx) => {
    await forgetAttempts(tx, input.email)
    return createSession(tx, user.id)
  })
}

export async function signup(db: Db, input: z.output<typeof signupInput>, address: string | null): Promise<NewSession> {
  await countAttempt(db, limitsFor(input.email, address))
  const hash = await hashPassword(input.password)
  return db.system(async (tx) => {
    const [taken] = await tx.query('select 1 from users where lower(email) = $1', [input.email])
    if (taken) throw new AppError('rule', 'This email already has an account. Sign in instead.')
    const [tenant] = await tx.query<{ id: string }>('insert into tenants (name, timezone) values ($1, $2) returning id', [
      input.company,
      input.timezone,
    ])
    const [user] = await tx.query<{ id: string }>(
      'insert into users (email, name, password_hash) values ($1, $2, $3) returning id',
      [input.email, input.name, hash],
    )
    if (!tenant || !user) throw new Error('signup insert returned nothing')
    await tx.query(`insert into memberships (tenant_id, user_id, role) values ($1, $2, 'owner')`, [tenant.id, user.id])
    return createSession(tx, user.id, tenant.id)
  })
}

export async function readInvite(db: Db, token: string): Promise<{ company: string; email: string; role: string } | null> {
  const hash = await sha256(token)
  const [row] = await db.system((tx) =>
    tx.query<{ company: string; email: string; role: string }>(
      `select t.name as company, i.email, i.role from invites i join tenants t on t.id = i.tenant_id
       where i.token_hash = $1 and i.accepted_at is null and i.expires_at > now()`,
      [hash],
    ),
  )
  return row ?? null
}

/** Works once. Someone who already has an account must know its password to join a second company. */
export async function acceptInvite(db: Db, input: z.output<typeof acceptInput>, address: string | null): Promise<NewSession> {
  const invite = await readInvite(db, input.token)
  if (!invite) throw new AppError('not_found', 'This invite was used, cancelled or is older than 7 days.')
  await countAttempt(db, limitsFor(invite.email, address))
  const [existing] = await db.system((tx) =>
    tx.query<{ id: string; password_hash: string }>('select id, password_hash from users where lower(email) = $1', [
      invite.email,
    ]),
  )
  if (existing && !(await verifyPassword(input.password, existing.password_hash))) {
    throw new AppError('unauthenticated', 'You already have an account. Use its password here.')
  }
  const newHash = existing ? null : await hashPassword(input.password)
  const tokenHash = await sha256(input.token)
  return db.system(async (tx) => {
    const [used] = await tx.query<{ tenant_id: string; role: string }>(
      `update invites set accepted_at = now()
       where token_hash = $1 and accepted_at is null and expires_at > now() returning tenant_id, role`,
      [tokenHash],
    )
    if (!used) throw new AppError('not_found', 'This invite was used, cancelled or is older than 7 days.')
    let userId = existing?.id
    if (!userId) {
      const [user] = await tx.query<{ id: string }>(
        'insert into users (email, name, password_hash) values ($1, $2, $3) returning id',
        [invite.email, input.name, newHash],
      )
      userId = user?.id
    }
    if (!userId) throw new Error('invite insert returned nothing')
    await tx.query('insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)', [used.tenant_id, userId, used.role])
    await forgetAttempts(tx, invite.email)
    return createSession(tx, userId, used.tenant_id)
  })
}
