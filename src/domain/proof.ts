import type { Ctx } from './ops.ts'
import { AppError, pgCode } from './errors.ts'
import { isSimulator } from './local-stripe.ts'
import { addDays, dayStart, today } from './time.ts'
import type { Tx } from './db.ts'

export const PROOF_IDS = ['read', 'write', 'forge', 'race', 'webhook'] as const
export type ProofId = (typeof PROOF_IDS)[number]

export interface ProofStep {
  label: string
  /** The exact SQL or request that ran. */
  ran: string
  /** What came back, word for word where the database answered. */
  got: string
  held: boolean
}

/** Runs real attacks against the running database and reports what it answered. */
export async function runProof(ctx: Ctx, id: ProofId): Promise<ProofStep[]> {
  return { read, write, forge, race, webhook }[id](ctx)
}

const show = (rows: unknown[]) => (rows.length === 0 ? '0 rows' : JSON.stringify(rows))

/** Runs one statement as the signed-in member and keeps the raw answer, error included. */
async function attempt(ctx: Ctx, sql: string, before?: (tx: Tx) => Promise<unknown>) {
  try {
    const rows = await ctx.db.member(ctx.sessionHash, async (tx) => {
      await before?.(tx)
      return tx.query(sql)
    })
    return { rows, got: show(rows), code: undefined }
  } catch (error) {
    const code = pgCode(error)
    if (!code) throw error
    return { rows: [], got: `ERROR ${code}: ${error instanceof Error ? error.message : ''}`, code }
  }
}

async function otherCompany(ctx: Ctx) {
  const [mine] = await ctx.db.member(ctx.sessionHash, (tx) => tx.query<{ id: string }>('select id from tenants'))
  if (!mine) throw new AppError('unauthenticated', 'Sign in first.')
  const all = await ctx.db.system((tx) => tx.query<{ id: string; name: string }>('select id, name from tenants'))
  const other = all.find((t) => t.id !== mine.id)
  if (!other) throw new AppError('rule', 'There is no second company in this database.')
  return { mine: mine.id, other, total: all.length }
}

async function read(ctx: Ctx): Promise<ProofStep[]> {
  const { other, total } = await otherCompany(ctx)
  const everything = 'select t.name as company, count(*)::int as jobs from jobs j join tenants t on t.id = j.tenant_id group by t.name'
  const a = await attempt(ctx, everything)
  const aimed = `select title from jobs where tenant_id = '${other.id}'`
  const b = await attempt(ctx, aimed)
  return [
    { label: `Read every job. No WHERE, ${total} companies in this database`, ran: everything, got: a.got, held: a.rows.length <= 1 },
    { label: `Ask for ${other.name} by its id`, ran: aimed, got: b.got, held: b.rows.length === 0 },
  ]
}

async function write(ctx: Ctx): Promise<ProofStep[]> {
  const { other } = await otherCompany(ctx)
  const insert = `insert into customers (tenant_id, name) values ('${other.id}', 'Planted row')`
  const a = await attempt(ctx, insert)
  const update = `update jobs set title = 'Changed by a stranger' where tenant_id = '${other.id}' returning id`
  const b = await attempt(ctx, update)
  return [
    { label: `Add a customer to ${other.name}`, ran: insert, got: a.got, held: a.code === '42501' },
    { label: 'Rename all their jobs', ran: update, got: b.got, held: b.rows.length === 0 },
  ]
}

async function forge(ctx: Ctx): Promise<ProofStep[]> {
  const made = `select count(*)::int as jobs from jobs`
  const a = await attempt(ctx, made, (tx) => tx.query(`set local app.session = 'made-up-session'`))
  const steal = 'select token_hash from sessions'
  const b = await attempt(ctx, steal)
  const hashes = 'select email, password_hash from users'
  const c = await attempt(ctx, hashes)
  return [
    {
      label: 'Pretend to be another session',
      ran: `set local app.session = 'made-up-session'; ${made}`,
      got: a.got,
      held: (a.rows[0] as { jobs?: number } | undefined)?.jobs === 0,
    },
    { label: 'Read the list of sessions', ran: steal, got: b.got, held: b.code === '42501' },
    { label: 'Read the password hashes', ran: hashes, got: c.got, held: c.code === '42501' },
  ]
}

async function race(ctx: Ctx): Promise<ProofStep[]> {
  const setup = await ctx.db.member(ctx.sessionHash, async (tx) => {
    const jobs = await tx.query<{ id: string; number: number }>(
      `select j.id, j.number from jobs j left join bookings b on b.job_id = j.id
       where b.job_id is null and j.status = 'open' order by j.number limit 2`,
    )
    const [tech] = await tx.query<{ id: string; name: string }>(
      `select u.id, u.name from memberships m join users u on u.id = m.user_id
       where m.role = 'technician' and m.active order by u.name limit 1`,
    )
    const [tenant] = await tx.query<{ timezone: string }>('select timezone from tenants')
    return { jobs, tech, tenant }
  })
  const [first, second] = setup.jobs
  if (!first || !second || !setup.tech || !setup.tenant) {
    throw new AppError('rule', 'This check needs two jobs that are not booked yet. Take two jobs off the board first.')
  }
  const { tech, tenant } = setup
  // Far in the future, so it never touches the board. Both bookings are removed again below.
  const at = new Date(dayStart(addDays(today(tenant.timezone), 400), tenant.timezone) + 9 * 3_600_000).toISOString()
  const save = (job: { id: string }) => `insert into bookings (job_id, tenant_id, tech_id, starts_at)
values ('${job.id}', app.tenant_id(), '${tech.id}', '${at}') returning job_id`
  const results = await Promise.all([attempt(ctx, save(first)), attempt(ctx, save(second))])
  await ctx.db.member(ctx.sessionHash, (tx) =>
    tx.query('delete from bookings where job_id in ($1, $2)', [first.id, second.id]),
  )
  const saved = results.filter((r) => r.code === undefined).length
  return [first, second].map((job, i) => ({
    label: `Dispatcher ${i + 1} books job ${job.number} to ${tech.name}, same hour, sent together`,
    ran: save(job),
    got: results[i]?.code ? (results[i]?.got ?? '') : 'saved',
    held: saved === 1,
  }))
}

async function webhook(ctx: Ctx): Promise<ProofStep[]> {
  if (!isSimulator(ctx.gateway)) throw new AppError('rule', 'This check only runs while Stripe is simulated.')
  const [mine] = await ctx.db.member(ctx.sessionHash, (tx) => tx.query<{ id: string }>('select id from tenants'))
  if (!mine) throw new AppError('unauthenticated', 'Sign in first.')
  return ctx.gateway.probeWebhook(mine.id)
}
