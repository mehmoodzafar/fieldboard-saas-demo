import { z } from 'zod'
import { startPlanChange, type BillingGateway } from './billing.ts'
import type { Db, Tx } from './db.ts'
import { AppError, pgCode } from './errors.ts'
import { isSimulator, type LocalStripe } from './local-stripe.ts'
import { randomToken, sha256 } from './tokens.ts'
import type * as T from './types.ts'

/**
 * Everything a signed-in person can do. The Next.js route and the in-browser demo both call
 * these functions, so there is one set of rules. None of the queries below filter by company:
 * row level security does it, and the tests prove it.
 */
export interface Ctx {
  db: Db
  sessionHash: string
  gateway: BillingGateway
}

const id = z.uuid()
const text = (max: number) => z.string().trim().min(1).max(max)
const date = z.iso.date()

function op<S extends z.ZodType, R>(input: S, run: (ctx: Ctx, input: z.output<S>) => Promise<R>) {
  return { input, run }
}
/** For the common case: one transaction as the signed-in member. */
function inTx<S extends z.ZodType, R>(input: S, run: (tx: Tx, input: z.output<S>) => Promise<R>) {
  return op(input, (ctx, value) => ctx.db.member(ctx.sessionHash, (tx) => run(tx, value)))
}

const JOB = `j.id, j.number, j.title, j.status, j.urgent, j.duration_minutes as "durationMinutes", j.version,
  c.name as "customerName", c.address, b.tech_id as "techId", b.starts_at as "startsAt", b.ends_at as "endsAt",
  (select count(*)::int from tickets t where t.job_id = j.id and t.status <> 'closed') as "openTickets"`
const JOB_FROM = `from jobs j join customers c on c.id = j.customer_id left join bookings b on b.job_id = j.id`

async function one<R>(rows: Promise<R[]>, message = 'Not found.'): Promise<R> {
  const [row] = await rows
  if (!row) throw new AppError('not_found', message)
  return row
}

export const ops = {
  'me.get': inTx(z.object({}), async (tx): Promise<T.Me> => {
    const [row] = await tx.query<T.Me>(
      `select u.id, u.name, u.email, app.member_role() as role, t.name as "tenantName", t.timezone
       from users u, tenants t where u.id = app.user_id() and t.id = app.tenant_id()`,
    )
    if (!row) throw new AppError('unauthenticated', 'Sign in first.')
    return row
  }),

  'board.get': inTx(z.object({ date }), async (tx, input): Promise<T.Board> => {
    const [tenant] = await tx.query<{ timezone: string }>('select timezone from tenants')
    if (!tenant) throw new AppError('unauthenticated', 'Sign in first.')
    const crew = await tx.query<T.CrewMember>(
      `select u.id, u.name from memberships m join users u on u.id = m.user_id
       where m.role = 'technician' and (m.active or exists (
         select 1 from bookings b where b.tech_id = m.user_id
           and b.starts_at < ($1::date + 1)::timestamp at time zone $2
           and b.ends_at > $1::date::timestamp at time zone $2))
       order by u.name`,
      [input.date, tenant.timezone],
    )
    const booked = await tx.query<T.JobCard>(
      `select ${JOB} ${JOB_FROM}
       where b.starts_at < ($1::date + 1)::timestamp at time zone $2
         and b.ends_at > $1::date::timestamp at time zone $2
       order by b.starts_at, j.number`,
      [input.date, tenant.timezone],
    )
    const waiting = await tx.query<T.JobCard>(
      `select ${JOB} ${JOB_FROM} where b.job_id is null and j.status = 'open' order by j.urgent desc, j.number`,
    )
    return { date: input.date, timezone: tenant.timezone, crew, booked, waiting }
  }),

  'job.list': inTx(z.object({ search: z.string().trim().max(80).default('') }), (tx, input) =>
    tx.query<T.JobCard>(
      `select ${JOB} ${JOB_FROM}
       where $1 = '' or strpos(lower(j.title || ' ' || c.name || ' ' || j.number), lower($1)) > 0
       order by j.number desc limit 200`,
      [input.search],
    ),
  ),

  'job.get': inTx(z.object({ id }), async (tx, input): Promise<T.JobDetail> => {
    const job = await one(
      tx.query<Omit<T.JobDetail, 'tickets'>>(
        `select ${JOB}, j.notes, c.phone,
           (select u.name from users u where u.id = b.tech_id) as "techName" ${JOB_FROM} where j.id = $1`,
        [input.id],
      ),
      'That job does not exist.',
    )
    const tickets = await tx.query<Omit<T.Ticket, 'messages'>>(
      'select id, subject, status, created_at as "createdAt" from tickets where job_id = $1 order by created_at desc',
      [input.id],
    )
    const messages = await tx.query<T.TicketMessage & { ticketId: string }>(
      `select m.id, m.ticket_id as "ticketId", m.body, m.created_at as "createdAt", u.name as author
       from ticket_messages m join tickets t on t.id = m.ticket_id join users u on u.id = m.author_id
       where t.job_id = $1 order by m.created_at`,
      [input.id],
    )
    return { ...job, tickets: tickets.map((t) => ({ ...t, messages: messages.filter((m) => m.ticketId === t.id) })) }
  }),

  'job.create': inTx(
    z
      .object({
        title: text(120),
        notes: z.string().trim().max(2000).default(''),
        durationMinutes: z.number().int().min(15).max(720),
        urgent: z.boolean().default(false),
        customerId: id.optional(),
        customer: z
          .object({ name: text(80), phone: z.string().trim().max(40), address: z.string().trim().max(200) })
          .optional(),
      })
      .refine((v) => Boolean(v.customerId) !== Boolean(v.customer), 'Choose a customer or add a new one.'),
    async (tx, input): Promise<{ id: string; number: number }> => {
      let customerId = input.customerId
      if (input.customer) {
        const row = await one(
          tx.query<{ id: string }>(
            'insert into customers (tenant_id, name, phone, address) values (app.tenant_id(), $1, $2, $3) returning id',
            [input.customer.name, input.customer.phone, input.customer.address],
          ),
        )
        customerId = row.id
      }
      return one(
        tx.query<{ id: string; number: number }>(
          `insert into jobs (tenant_id, customer_id, title, notes, duration_minutes, urgent)
           values (app.tenant_id(), $1, $2, $3, $4, $5) returning id, number`,
          [customerId, input.title, input.notes, input.durationMinutes, input.urgent],
        ),
      )
    },
  ),

  'job.status': inTx(
    z.object({ id, status: z.enum(['open', 'en_route', 'in_progress', 'done', 'cancelled']) }),
    async (tx, input): Promise<{ ok: true }> => {
      await one(
        tx.query('update jobs set status = $2 where id = $1 returning id', [input.id, input.status]),
        'That job does not exist.',
      )
      return { ok: true }
    },
  ),

  'job.length': inTx(
    z.object({ id, durationMinutes: z.number().int().min(15).max(720) }),
    async (tx, input): Promise<{ ok: true }> => {
      await one(
        tx.query('update jobs set duration_minutes = $2 where id = $1 returning id', [input.id, input.durationMinutes]),
        'That job does not exist.',
      )
      return { ok: true }
    },
  ),

  /** Book or move. There is no "is it free?" check first: the constraint in the database decides. */
  'job.book': inTx(
    z.object({ id, techId: id, startsAt: z.iso.datetime(), version: z.number().int() }),
    async (tx, input): Promise<{ version: number; startsAt: string; endsAt: string }> => {
      await lockVersion(tx, input.id, input.version)
      await tx.query('savepoint before_booking')
      try {
        const [saved] = await tx.query<{ startsAt: string; endsAt: string }>(
          `insert into bookings (job_id, tenant_id, tech_id, starts_at) values ($1, app.tenant_id(), $2, $3)
           on conflict (job_id) do update set tech_id = excluded.tech_id, starts_at = excluded.starts_at
           returning starts_at as "startsAt", ends_at as "endsAt"`,
          [input.id, input.techId, input.startsAt],
        )
        const [job] = await tx.query<{ version: number }>('select version from jobs where id = $1', [input.id])
        if (!saved || !job) throw new AppError('not_found', 'That job does not exist.')
        return { ...saved, version: job.version }
      } catch (error) {
        if (pgCode(error) !== '23P01') throw error
        await tx.query('rollback to savepoint before_booking')
        const [clash] = await tx.query<{ number: number; title: string; tech: string }>(
          `select j.number, j.title, u.name as tech
           from bookings b join jobs j on j.id = b.job_id join users u on u.id = b.tech_id
           where b.tech_id = $1 and b.job_id <> $2
             and b.starts_at < $3::timestamptz + make_interval(mins => (select duration_minutes from jobs where id = $2))
             and b.ends_at > $3::timestamptz
           order by b.starts_at limit 1`,
          [input.techId, input.id, input.startsAt],
        )
        throw new AppError(
          'conflict',
          clash
            ? `${clash.tech} is already on job ${clash.number}, ${clash.title}, at that time. Nothing was changed.`
            : 'That person is already booked at that time. Nothing was changed.',
        )
      }
    },
  ),

  'job.unbook': inTx(
    z.object({ id, version: z.number().int() }),
    async (tx, input): Promise<{ ok: true }> => {
      await lockVersion(tx, input.id, input.version)
      await one(tx.query('delete from bookings where job_id = $1 returning job_id', [input.id]), 'This job is not booked.')
      return { ok: true }
    },
  ),

  'customer.list': inTx(z.object({}), (tx) =>
    tx.query<T.Customer>('select id, name, phone, address from customers order by name limit 500'),
  ),

  'ticket.list': inTx(z.object({}), (tx) =>
    tx.query<T.TicketRow>(
      `select t.id, t.subject, t.status, t.created_at as "createdAt", j.id as "jobId", j.number as "jobNumber",
         j.title as "jobTitle", c.name as "customerName",
         (select count(*)::int from ticket_messages m where m.ticket_id = t.id) as messages,
         (select m.body from ticket_messages m where m.ticket_id = t.id order by m.created_at desc limit 1) as "lastMessage"
       from tickets t join jobs j on j.id = t.job_id join customers c on c.id = j.customer_id
       order by (t.status = 'closed'), t.created_at desc limit 200`,
    ),
  ),

  'ticket.create': inTx(
    z.object({ jobId: id, subject: text(140), body: text(4000) }),
    async (tx, input): Promise<{ id: string }> => {
      const ticket = await one(
        tx.query<{ id: string }>(
          `insert into tickets (tenant_id, job_id, subject, created_by)
           values (app.tenant_id(), $1, $2, app.user_id()) returning id`,
          [input.jobId, input.subject],
        ),
      )
      await addMessage(tx, ticket.id, input.body)
      return ticket
    },
  ),

  'ticket.reply': inTx(z.object({ id, body: text(4000) }), async (tx, input): Promise<{ ok: true }> => {
    await addMessage(tx, input.id, input.body)
    return { ok: true }
  }),

  'ticket.status': inTx(
    z.object({ id, status: z.enum(['open', 'waiting', 'closed']) }),
    async (tx, input): Promise<{ ok: true }> => {
      await one(
        tx.query('update tickets set status = $2 where id = $1 returning id', [input.id, input.status]),
        'That ticket does not exist.',
      )
      return { ok: true }
    },
  ),

  'crew.list': inTx(z.object({}), async (tx): Promise<T.Crew> => {
    const members = await tx.query<T.Member>(
      `select u.id, u.name, u.email, m.role, m.active from memberships m join users u on u.id = m.user_id
       order by m.active desc, array_position(array['owner','dispatcher','technician'], m.role), u.name`,
    )
    const invites = await tx.query<T.Invite>(
      `select id, email, role, expires_at as "expiresAt" from invites
       where accepted_at is null and expires_at > now() order by created_at desc`,
    )
    const [usage] = await tx.query<T.Usage>(USAGE)
    return { members, invites, usage: usage ?? null }
  }),

  /** The link is returned once. Only its hash is stored. */
  'crew.invite': op(
    z.object({ email: z.email().max(254), role: z.enum(['dispatcher', 'technician']) }),
    async (ctx, input): Promise<{ path: string }> => {
      const token = randomToken()
      const hash = await sha256(token)
      await ctx.db.member(ctx.sessionHash, (tx) =>
        tx.query(
          `insert into invites (tenant_id, email, role, token_hash, created_by)
           values (app.tenant_id(), $1, $2, $3, app.user_id())`,
          [input.email.toLowerCase(), input.role, hash],
        ),
      )
      return { path: `/invite/${token}` }
    },
  ),

  'crew.revokeInvite': inTx(z.object({ id }), async (tx, input): Promise<{ ok: true }> => {
    await one(tx.query('delete from invites where id = $1 and accepted_at is null returning id', [input.id]))
    return { ok: true }
  }),

  'crew.setActive': inTx(
    z.object({ userId: id, active: z.boolean() }),
    async (tx, input): Promise<{ ok: true }> => {
      const rows = await tx.query('update memberships set active = $2 where user_id = $1 returning user_id', [
        input.userId,
        input.active,
      ])
      if (rows.length === 0) throw new AppError('forbidden', 'Only the owner can do that, and not to an owner.')
      return { ok: true }
    },
  ),

  'billing.get': op(z.object({}), (ctx) =>
    ctx.db.member(ctx.sessionHash, async (tx): Promise<T.Billing> => {
      const [subscription] = await tx.query<T.Subscription>(
        `select plan_id as "planId", status, current_period_end as "currentPeriodEnd",
           cancel_at_period_end as "cancelAtPeriodEnd", stripe_subscription_id is not null as "hasSubscription"
         from subscriptions`,
      )
      if (!subscription) throw new AppError('forbidden', 'Only the owner can see billing.')
      const plans = await tx.query<T.Plan>(
        `select id, name, price_cents as "priceCents", max_members as "maxMembers",
           max_jobs_per_month as "maxJobsPerMonth" from plans order by position`,
      )
      const [usage] = await tx.query<T.Usage>(USAGE)
      const events = await tx.query<T.StripeEventRow>(
        'select id, type, received_at as "receivedAt" from stripe_events order by received_at desc limit 8',
      )
      return { subscription, plans, usage: usage as T.Usage, events, gateway: ctx.gateway.kind }
    }),
  ),

  'billing.change': op(z.object({ planId: z.string().max(40) }), (ctx, input) =>
    startPlanChange(ctx.db, ctx.sessionHash, ctx.gateway, input.planId),
  ),

  'billing.portal': op(z.object({}), async (ctx): Promise<{ url: string }> => {
    const [row] = await ctx.db.member(ctx.sessionHash, (tx) =>
      tx.query<{ customer: string | null }>('select stripe_customer_id as customer from subscriptions'),
    )
    if (!row) throw new AppError('forbidden', 'Only the owner can see billing.')
    if (!row.customer) throw new AppError('rule', 'There is no subscription yet.')
    return { url: await ctx.gateway.portalUrl(row.customer) }
  }),

  /** The next three only exist while Stripe is simulated. */
  'sim.checkout': op(z.object({ id: z.string().max(80) }), async (ctx, input) => {
    const { sim, tenantId } = await simulator(ctx)
    return sim.readCheckout(input.id, tenantId)
  }),
  'sim.pay': op(z.object({ id: z.string().max(80) }), async (ctx, input): Promise<{ ok: true }> => {
    const { sim, tenantId } = await simulator(ctx)
    await sim.payCheckout(input.id, tenantId)
    return { ok: true }
  }),
  'sim.portal': op(
    z.object({ action: z.enum(['fail_payment', 'pay', 'cancel']) }),
    async (ctx, input): Promise<{ ok: true }> => {
      const { sim, tenantId } = await simulator(ctx)
      await sim.portal(tenantId, input.action)
      return { ok: true }
    },
  ),
}

const USAGE = `select plan_id as "planId", members, max_members as "maxMembers", jobs, max_jobs as "maxJobs" from app.usage()`

async function lockVersion(tx: Tx, jobId: string, version: number): Promise<void> {
  const job = await one(
    tx.query<{ version: number }>('select version from jobs where id = $1 for update', [jobId]),
    'That job does not exist.',
  )
  if (job.version !== version) {
    throw new AppError('stale', 'Someone else changed this job a moment ago. The board is now up to date, try again.')
  }
}

function addMessage(tx: Tx, ticketId: string, body: string) {
  return tx.query(
    `insert into ticket_messages (tenant_id, ticket_id, author_id, body) values (app.tenant_id(), $1, app.user_id(), $2)`,
    [ticketId, body],
  )
}

async function simulator(ctx: Ctx): Promise<{ sim: LocalStripe; tenantId: string }> {
  if (!isSimulator(ctx.gateway)) throw new AppError('not_found', 'Real Stripe is connected.')
  const [row] = await ctx.db.member(ctx.sessionHash, (tx) =>
    tx.query<{ id: string }>('select tenant_id as id from subscriptions'),
  )
  if (!row) throw new AppError('forbidden', 'Only the owner can do that.')
  return { sim: ctx.gateway, tenantId: row.id }
}

export type Ops = typeof ops
export type OpName = keyof Ops
export type OpInput<K extends OpName> = z.input<Ops[K]['input']>
export type OpOutput<K extends OpName> = Awaited<ReturnType<Ops[K]['run']>>

export const isOpName = (name: string): name is OpName => Object.hasOwn(ops, name)

/** Checks the input, then runs the operation. */
export async function runOp(ctx: Ctx, name: OpName, input: unknown): Promise<unknown> {
  const parsed = ops[name].input.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new AppError('invalid', issue ? `${issue.path.join('.') || 'Input'}: ${issue.message}` : 'Invalid input.')
  }
  const run = ops[name].run as (ctx: Ctx, input: unknown) => Promise<unknown>
  return run(ctx, parsed.data)
}
