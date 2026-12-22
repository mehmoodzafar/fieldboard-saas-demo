import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CALLUM, DANA, HELEN, IMOGEN, openWorld, THEO, type Actor, type World } from '../helpers.ts'

let world: World
let theo: Actor
let callum: Actor
let harbor: { tenant: string; job: string; customer: string; tech: string; ticket: string }

const TENANT_TABLES = ['customers', 'jobs', 'bookings', 'tickets', 'ticket_messages', 'memberships', 'invites', 'subscriptions'] as const

/** Raw SQL as fieldboard_app with someone's session, the way a bug or an injection would run it. */
const raw = (who: Actor, sql: string, params?: unknown[]) => who.db.member(who.sessionHash, (tx) => tx.query(sql, params))

/** Looks past the rules, as the database owner, to check what is really stored. */
async function truth<T>(sql: string): Promise<T[]> {
  await world.pg.exec('set session authorization postgres')
  try {
    return (await world.pg.query<T>(sql)).rows
  } finally {
    await world.pg.exec('set session authorization fieldboard_login')
  }
}

beforeAll(async () => {
  world = await openWorld()
  ;[theo, callum] = [await world.as(THEO), await world.as(CALLUM)]
  const imogen = await world.as(IMOGEN)
  const [job] = await callum.call('job.list', {})
  const ticket = await callum.call('ticket.create', { jobId: job?.id ?? '', subject: 'Private to Harbor', body: 'Secret' })
  const [row] = await truth<{ tenant: string; customer: string; tech: string }>(
    `select j.tenant_id as tenant, j.customer_id as customer, b.tech_id as tech from jobs j join bookings b on b.job_id = j.id where j.id = '${job?.id}'`,
  )
  harbor = { tenant: row?.tenant ?? '', customer: row?.customer ?? '', tech: row?.tech ?? '', job: job?.id ?? '', ticket: ticket.id }
  // Something in every table, so an empty answer below means "hidden", not "nothing there".
  await raw(imogen, 'select 1')
  await world.pg.exec('set session authorization postgres')
  await world.pg.exec(`insert into subscriptions (tenant_id) values ('${harbor.tenant}') on conflict do nothing;
    update subscriptions set plan_id = 'crew', status = 'active' where tenant_id = '${harbor.tenant}'`)
  await world.pg.exec('set session authorization fieldboard_login')
  await imogen.call('crew.invite', { email: 'new@harborlane.example', role: 'technician' })
})
afterAll(() => world.close())

describe('raw SQL as the app role', () => {
  it('has rows of both companies in every table', async () => {
    for (const table of TENANT_TABLES.filter((t) => t !== 'invites')) {
      const rows = await truth(`select distinct tenant_id from ${table}`)
      expect(rows, table).toHaveLength(2)
    }
  })

  it.each(TENANT_TABLES)('cannot read %s of another company', async (table) => {
    const helen = await world.as(HELEN)
    for (const who of [theo, helen]) {
      const rows = await raw(who, `select 1 from ${table} where tenant_id = $1`, [harbor.tenant])
      expect(rows).toEqual([])
    }
  })

  it('cannot see the other company or its people', async () => {
    expect(await raw(theo, 'select name from tenants')).toEqual([{ name: 'Northside Heating and Air' }])
    expect(await raw(theo, `select 1 from users where email like '%harborlane%'`)).toEqual([])
  })

  it.each([
    ['customers', (h: typeof harbor) => `insert into customers (tenant_id, name) values ('${h.tenant}', 'x')`],
    ['jobs', (h: typeof harbor) => `insert into jobs (tenant_id, customer_id, title, duration_minutes) values ('${h.tenant}', '${h.customer}', 'x', 60)`],
    ['bookings', (h: typeof harbor) => `insert into bookings (job_id, tenant_id, tech_id, starts_at) values ('${h.job}', '${h.tenant}', '${h.tech}', now())`],
    ['tickets', (h: typeof harbor) => `insert into tickets (tenant_id, job_id, subject, created_by) values ('${h.tenant}', '${h.job}', 'x', app.user_id())`],
    ['ticket_messages', (h: typeof harbor) => `insert into ticket_messages (tenant_id, ticket_id, author_id, body) values ('${h.tenant}', '${h.ticket}', app.user_id(), 'x')`],
  ])('cannot insert into %s of another company', async (table, sql) => {
    // 42501 = refused. A booking fails even earlier: the job does not exist for this person.
    await expect(raw(theo, sql(harbor))).rejects.toMatchObject({ code: table === 'bookings' ? '23503' : '42501' })
  })

  it('changes and deletes nothing in another company', async () => {
    const before = await truth('select * from jobs order by id')
    expect(await raw(theo, `update jobs set title = 'taken' where id = $1 returning id`, [harbor.job])).toEqual([])
    expect(await raw(theo, `update bookings set starts_at = now() where job_id = $1 returning job_id`, [harbor.job])).toEqual([])
    expect(await raw(theo, `delete from bookings where job_id = $1 returning job_id`, [harbor.job])).toEqual([])
    expect(await raw(theo, `update tickets set status = 'closed' where id = $1 returning id`, [harbor.ticket])).toEqual([])
    expect(await truth('select * from jobs order by id')).toEqual(before)
  })

  it('cannot attach its own rows to another company', async () => {
    // tenant_id is mine, the customer is theirs. The foreign key includes the company.
    await expect(
      raw(theo, `insert into jobs (tenant_id, customer_id, title, duration_minutes) values (app.tenant_id(), $1, 'x', 60)`, [harbor.customer]),
    ).rejects.toMatchObject({ code: '23503' })
    await expect(raw(theo, `update jobs set tenant_id = $1`, [harbor.tenant])).rejects.toMatchObject({ code: '42501' })
  })

  it('cannot widen its access by changing settings or role', async () => {
    const jobsAfter = (sql: string) =>
      theo.db.member(theo.sessionHash, async (tx) => {
        await tx.query(sql)
        return tx.query('select count(*)::int as n from jobs')
      })
    expect(await jobsAfter(`set local app.session = 'made-up'`)).toEqual([{ n: 0 }])
    expect(await jobsAfter(`set local app.tenant_id = '${harbor.tenant}'`)).toEqual([{ n: 21 }])
    await expect(jobsAfter('reset role')).rejects.toMatchObject({ code: '42501' })
  })

  it.each([
    'set local role fieldboard_system',
    `select set_config('role', 'fieldboard_system', true), query_to_xml('select password_hash from public.users', true, true, '')`,
    `select set_config('session_authorization', 'postgres', true), query_to_xml('select title from public.jobs', true, true, '')`,
    `do $$ begin perform set_config('role', 'fieldboard_system', true); end $$`,
    'create temp table customers (id uuid, tenant_id uuid, name text)',
  ])('is refused itself: %s', async (sql) => {
    await expect(raw(theo, sql)).rejects.toMatchObject({ code: '42501' })
  })

  it('leaves nothing behind for the next request, even when it changes who the connection is', async () => {
    await raw(theo, 'reset session authorization')
    await expect(raw(theo, 'set local role fieldboard_system')).rejects.toMatchObject({ code: '42501' })
    expect(await raw(theo, 'select name from tenants')).toHaveLength(1)
    await world.pg.exec('set session authorization fieldboard_login')
  })

  it.each(['select token_hash from sessions', 'select password_hash from users', 'select token_hash from invites', 'select * from login_attempts'])(
    'cannot run: %s',
    async (sql) => {
      await expect(raw(theo, sql)).rejects.toMatchObject({ code: '42501' })
    },
  )
})

describe('the operations behind the API, with ids from another company', () => {
  const at = '2027-06-01T14:00:00.000Z'
  it.each([
    ['job.get', () => ({ id: harbor.job })],
    ['job.status', () => ({ id: harbor.job, status: 'cancelled' })],
    ['job.length', () => ({ id: harbor.job, durationMinutes: 30 })],
    ['job.unbook', () => ({ id: harbor.job, version: 2 })],
    ['job.book', () => ({ id: harbor.job, techId: harbor.tech, startsAt: at, version: 2 })],
    ['ticket.status', () => ({ id: harbor.ticket, status: 'closed' })],
  ] as const)('%s says it does not exist', async (op, input) => {
    await expect(theo.call(op, input() as never)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuses the rest too', async () => {
    const [mine] = (await theo.call('board.get', { date: '2027-06-01' })).waiting
    await expect(theo.call('ticket.reply', { id: harbor.ticket, body: 'hi' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(theo.call('ticket.create', { jobId: harbor.job, subject: 'x', body: 'x' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      theo.call('job.book', { id: mine?.id ?? '', techId: harbor.tech, startsAt: at, version: mine?.version ?? 0 }),
    ).rejects.toMatchObject({ code: 'rule' })
    await expect(theo.call('job.create', { title: 'x', durationMinutes: 60, customerId: harbor.customer })).rejects.toMatchObject({ code: 'not_found' })
    const helen = await world.as(HELEN)
    await expect(helen.call('crew.setActive', { userId: harbor.tech, active: false })).rejects.toMatchObject({ code: 'forbidden' })
  })
})

describe('roles inside one company', () => {
  it('shows a technician only their own jobs, customers and tickets', async () => {
    const dana = await world.as(DANA)
    const me = await dana.call('me.get', {})
    const jobs = await dana.call('job.list', {})
    expect(jobs.length).toBeGreaterThan(0)
    expect(jobs.every((j) => j.techId === me.id)).toBe(true)
    const customers = new Set((await dana.call('customer.list', {})).map((c) => c.name))
    expect(customers).toEqual(new Set(jobs.map((j) => j.customerName)))
    expect((await dana.call('ticket.list', {})).every((t) => jobs.some((j) => j.id === t.jobId))).toBe(true)
  })

  it('stops a technician from dispatching, renaming, inviting and seeing billing', async () => {
    const dana = await world.as(DANA)
    const [job] = (await dana.call('job.list', {})).filter((j) => j.status === 'open')
    if (!job) throw new Error('Dana needs an open job')
    await expect(
      dana.call('job.book', { id: job.id, techId: job.techId ?? '', startsAt: '2027-06-01T14:00:00.000Z', version: job.version }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(raw(dana, `update jobs set title = 'mine now' where id = $1`, [job.id])).rejects.toMatchObject({ code: 'FBR01' })
    await expect(dana.call('crew.invite', { email: 'a@b.example', role: 'technician' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(dana.call('billing.get', {})).rejects.toMatchObject({ code: 'forbidden' })
    await expect(dana.call('job.status', { id: job.id, status: 'done' })).rejects.toMatchObject({ code: 'rule' })
    await dana.call('job.status', { id: job.id, status: 'en_route' })
  })

  it('keeps invites, access and billing with the owner', async () => {
    await expect(theo.call('crew.invite', { email: 'a@b.example', role: 'technician' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(theo.call('billing.get', {})).rejects.toMatchObject({ code: 'forbidden' })
    await expect(theo.call('billing.change', { planId: 'fleet' })).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('locks a person out at once when the owner removes them', async () => {
    const helen = await world.as(HELEN)
    const other = await world.as(THEO)
    const me = await other.call('me.get', {})
    await helen.call('crew.setActive', { userId: me.id, active: false })
    await expect(other.call('me.get', {})).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(await other.call('job.list', {})).toEqual([])
    await helen.call('crew.setActive', { userId: me.id, active: true })
  })
})

it('gives the sign-in role no way into business data', async () => {
  for (const table of ['jobs', 'customers', 'bookings', 'tickets', 'ticket_messages']) {
    await expect(world.db.system((tx) => tx.query(`select 1 from ${table}`))).rejects.toMatchObject({ code: '42501' })
  }
})

it('has row level security on every table, and no run-time role that skips it', async () => {
  const open = await truth(
    `select relname from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace and not relrowsecurity`,
  )
  expect(open).toEqual([])
  const strong = await truth(`select rolname from pg_roles where rolname like 'fieldboard%' and (rolsuper or rolbypassrls or rolinherit and rolname in ('fieldboard_login', 'fieldboard_service'))`)
  expect(strong).toEqual([])
  const owned = await truth(`select tablename from pg_tables where schemaname = 'public' and tableowner like 'fieldboard%'`)
  expect(owned).toEqual([])
})
