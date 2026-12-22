import type { Db, Tx } from './db.ts'
import { AppError } from './errors.ts'
import { randomToken, sha256 } from './tokens.ts'

export const SESSION_DAYS = 7

export interface Session {
  hash: string
  csrfToken: string
}

/** The browser gets the token. The database only ever stores its hash. */
export async function createSession(tx: Tx, userId: string, tenantId?: string): Promise<{ token: string; hash: string }> {
  const token = randomToken()
  const hash = await sha256(token)
  const rows = await tx.query(
    `insert into sessions (token_hash, tenant_id, user_id, csrf_token, expires_at)
     select $1, m.tenant_id, m.user_id, $2, now() + make_interval(days => $3)
     from memberships m where m.user_id = $4 and m.active and ($5::uuid is null or m.tenant_id = $5)
     order by m.created_at limit 1 returning token_hash`,
    [hash, randomToken(), SESSION_DAYS, userId, tenantId ?? null],
  )
  if (rows.length === 0) throw new AppError('forbidden', 'This account has no active company.')
  return { token, hash }
}

/** Fixed people from the sample data. Used only by the "try the demo" buttons. */
export const DEMO_EMAILS = {
  owner: 'helen@northside.example',
  dispatcher: 'theo@northside.example',
  technician: 'dana@northside.example',
} as const
export type DemoRole = keyof typeof DEMO_EMAILS

export function createDemoSession(db: Db, role: DemoRole): Promise<{ token: string; hash: string }> {
  return db.system(async (tx) => {
    const [user] = await tx.query<{ id: string }>('select id from users where lower(email) = $1', [DEMO_EMAILS[role]])
    if (!user) throw new AppError('not_found', 'The demo data is not loaded.')
    return createSession(tx, user.id)
  })
}
