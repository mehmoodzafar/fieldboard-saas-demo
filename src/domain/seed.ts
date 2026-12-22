import type { Tx } from './db.ts'
import { addDays, nextClockChange, today, wallToInstants } from './time.ts'

/** Invented sample data. No real business, person, phone number or address. */
const NORTHSIDE = 'America/New_York'

interface SeedJob {
  title: string
  customer: number
  minutes: number
  /** [technician, day offset, 'HH:MM'] or nothing when it still waits for a slot */
  at?: [number, number, string]
  urgent?: boolean
  notes?: string
}

const CREW = [
  ['Dana Whitlock', 'dana'],
  ['Marcus Bell', 'marcus'],
  ['Owen Castillo', 'owen'],
  ['Priya Nair', 'priya'],
  ['Ruth Ferreira', 'ruth'],
] as const

const CUSTOMERS = [
  ['Alder Street Bakery', '12 Alder Street'],
  ['Joan Petrakis', '88 Millrace Road, unit 4'],
  ['Kestrel Dental', '240 Foundry Avenue, floor 2'],
  ['Tomas Reyes', '7 Pinder Court'],
  ['Lakeview Apartments', '1500 Shore Drive, boiler room'],
  ['Wendell Cho', '31 Orchard Lane'],
  ['Brightwater Gym', '410 Canal Street'],
  ['Nadia Ostrowski', '19 Hollis Place'],
] as const

const JOBS: SeedJob[] = [
  { title: 'Furnace will not light', customer: 1, minutes: 90, at: [0, 0, '08:00'], notes: 'Lives alone, call before you arrive. Filter was changed in October.' },
  { title: 'Oven hood fan rattles', customer: 0, minutes: 60, at: [0, 0, '10:30'] },
  { title: 'Annual boiler service', customer: 4, minutes: 150, at: [0, 0, '13:00'], notes: 'Key is with the site manager.' },
  { title: 'Heat pump service', customer: 6, minutes: 120, at: [1, 0, '08:30'] },
  { title: 'Thermostat swap', customer: 5, minutes: 60, at: [1, 0, '11:30'] },
  { title: 'Duct leak in back hall', customer: 2, minutes: 90, at: [1, 0, '15:00'] },
  { title: 'Water heater leak', customer: 3, minutes: 120, at: [2, 0, '09:00'], urgent: true, notes: 'Shut-off valve is behind the washing machine.' },
  { title: 'Radiator balancing', customer: 7, minutes: 90, at: [2, 0, '14:00'] },
  { title: 'Rooftop unit filters', customer: 2, minutes: 60, at: [3, 0, '07:30'] },
  { title: 'Mini split install, day 1', customer: 6, minutes: 240, at: [3, 0, '10:00'] },
  { title: 'Carbon monoxide check', customer: 1, minutes: 45, at: [4, 0, '09:30'] },
  { title: 'Walk-in cooler not holding', customer: 0, minutes: 120, at: [4, 0, '12:00'], urgent: true },
  { title: 'No heat on third floor', customer: 4, minutes: 90, urgent: true, notes: 'Three tenants called this morning.' },
  { title: 'Humidifier install', customer: 7, minutes: 120 },
  { title: 'Quote for new furnace', customer: 5, minutes: 45 },
  { title: 'Bathroom fan replacement', customer: 3, minutes: 60 },
  { title: 'Mini split install, day 2', customer: 6, minutes: 240, at: [3, 1, '10:00'] },
  { title: 'Gas line inspection', customer: 0, minutes: 90, at: [0, 1, '09:00'] },
  { title: 'Condensate drain blocked', customer: 2, minutes: 60, at: [2, -1, '11:00'] },
]

/** Runs as the database owner, once, on an empty database. */
export async function seed(tx: Tx, passwordHash: string, options: { simulator: boolean; now?: number }): Promise<void> {
  const now = options.now ?? Date.now()
  const northside = await company(tx, 'Northside Heating and Air', NORTHSIDE)
  // Before the crew is added, so the plan limit lets seven people in.
  await tx.query(
    `update subscriptions set plan_id = 'crew', status = 'active', stripe_customer_id = 'cus_local_northside',
       stripe_subscription_id = 'sub_local_northside', current_period_end = to_timestamp($2::double precision) where tenant_id = $1`,
    [northside, now / 1000 + 21 * 86_400],
  )
  if (options.simulator) {
    await tx.query(
      `insert into sim_subscriptions (id, customer_id, tenant_id, lookup_key, status, current_period_end)
       values ('sub_local_northside', 'cus_local_northside', $1, 'fieldboard_crew_monthly', 'active', $2)`,
      [northside, Math.floor(now / 1000) + 21 * 86_400],
    )
  }
  const owner = await person(tx, northside, 'Helen Marsh', 'helen@northside.example', 'owner', passwordHash)
  const dispatcher = await person(tx, northside, 'Theo Lindqvist', 'theo@northside.example', 'dispatcher', passwordHash)
  const crew: string[] = []
  for (const [name, email] of CREW) {
    crew.push(await person(tx, northside, name, `${email}@northside.example`, 'technician', passwordHash))
  }
  const customers: string[] = []
  for (const [i, [name, address]] of CUSTOMERS.entries()) {
    customers.push(await customer(tx, northside, name, `(212) 555-01${String(20 + i * 7)}`, address))
  }

  const day = today(NORTHSIDE, now)
  const jobIds: string[] = []
  const add = async (job: SeedJob, date: string) => {
    const [row] = await tx.query<{ id: string }>(
      `insert into jobs (tenant_id, customer_id, title, notes, duration_minutes, urgent)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [northside, customers[job.customer], job.title, job.notes ?? '', job.minutes, job.urgent ?? false],
    )
    if (!row) throw new Error('seed job failed')
    jobIds.push(row.id)
    if (!job.at) return
    const [tech, , clock] = job.at
    const start = wallToInstants({ date, hour: Number(clock.slice(0, 2)), minute: Number(clock.slice(3)) }, NORTHSIDE)[0]
    if (start === undefined) throw new Error('seed time does not exist')
    await tx.query('insert into bookings (job_id, tenant_id, tech_id, starts_at) values ($1, $2, $3, $4)', [
      row.id,
      northside,
      crew[tech],
      new Date(start).toISOString(),
    ])
    const end = start + job.minutes * 60_000
    const status = end < now ? 'done' : start <= now ? 'in_progress' : 'open'
    if (status !== 'open') await tx.query('update jobs set status = $2 where id = $1', [row.id, status])
  }
  for (const job of JOBS) await add(job, addDays(day, job.at?.[1] ?? 0))

  // Two night jobs on the next clock change, so that day has something to look at.
  const change = nextClockChange(NORTHSIDE, now)
  if (change) {
    await add({ title: 'Overnight boiler cover', customer: 4, minutes: 180, at: [0, 0, '01:00'] }, change)
    await add({ title: 'Ice machine alarm', customer: 0, minutes: 60, at: [2, 0, '03:00'] }, change)
  }

  await ticket(tx, northside, jobIds[0], owner, 'Customer asks about the warranty', [
    [owner, 'Joan says the furnace is under 5 years old. Can you photograph the serial plate?'],
    [crew[0], 'Will do. Plate is inside the lower door.'],
  ])
  await ticket(tx, northside, jobIds[6], dispatcher, 'Part needed: 3/4 inch valve', [
    [crew[2], 'Old valve is seized. I need a 3/4 inch ball valve before I can finish.'],
    [dispatcher, 'Ruth has one on her truck. She will drop it off.'],
  ])
  await ticket(tx, northside, jobIds[12], dispatcher, 'Tenants want an arrival time', [
    [dispatcher, 'Site manager needs a time to give the third floor. Book this one first.'],
  ])

  // A second company. It exists so the wall between companies can be tested.
  const harbor = await company(tx, 'Harbor Lane Cleaning', 'Europe/London')
  await person(tx, harbor, 'Imogen Pryce', 'imogen@harborlane.example', 'owner', passwordHash)
  await person(tx, harbor, 'Callum Tate', 'callum@harborlane.example', 'dispatcher', passwordHash)
  const cleaner = await person(tx, harbor, 'Sadie Okafor', 'sadie@harborlane.example', 'technician', passwordHash)
  const office = await customer(tx, harbor, 'Quayside Offices', '020 7946 0188', '3 Harbor Lane')
  for (const [i, title] of ['Deep clean, floor 1', 'Window clean', 'End of lease clean'].entries()) {
    const [row] = await tx.query<{ id: string }>(
      'insert into jobs (tenant_id, customer_id, title, duration_minutes) values ($1, $2, $3, 120) returning id',
      [harbor, office, title],
    )
    const [start] = wallToInstants({ date: today('Europe/London', now), hour: 9 + i * 3, minute: 0 }, 'Europe/London')
    await tx.query('insert into bookings (job_id, tenant_id, tech_id, starts_at) values ($1, $2, $3, $4)', [
      row?.id,
      harbor,
      cleaner,
      new Date(start ?? now).toISOString(),
    ])
  }
}

async function company(tx: Tx, name: string, timezone: string): Promise<string> {
  const [row] = await tx.query<{ id: string }>('insert into tenants (name, timezone) values ($1, $2) returning id', [
    name,
    timezone,
  ])
  if (!row) throw new Error('seed company failed')
  return row.id
}

async function person(tx: Tx, tenant: string, name: string, email: string, role: string, hash: string): Promise<string> {
  const [row] = await tx.query<{ id: string }>(
    'insert into users (email, name, password_hash) values ($1, $2, $3) returning id',
    [email, name, hash],
  )
  if (!row) throw new Error('seed person failed')
  await tx.query('insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)', [tenant, row.id, role])
  return row.id
}

async function customer(tx: Tx, tenant: string, name: string, phone: string, address: string): Promise<string> {
  const [row] = await tx.query<{ id: string }>(
    'insert into customers (tenant_id, name, phone, address) values ($1, $2, $3, $4) returning id',
    [tenant, name, phone, address],
  )
  if (!row) throw new Error('seed customer failed')
  return row.id
}

async function ticket(
  tx: Tx,
  tenant: string,
  job: string | undefined,
  by: string,
  subject: string,
  messages: [string | undefined, string][],
): Promise<void> {
  const [row] = await tx.query<{ id: string }>(
    'insert into tickets (tenant_id, job_id, subject, created_by) values ($1, $2, $3, $4) returning id',
    [tenant, job, subject, by],
  )
  for (const [author, body] of messages) {
    await tx.query('insert into ticket_messages (tenant_id, ticket_id, author_id, body) values ($1, $2, $3, $4)', [
      tenant,
      row?.id,
      author,
      body,
    ])
  }
}
