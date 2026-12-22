import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import pg from 'pg'
import Stripe from 'stripe'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { migrate } from '../../scripts/migrate.ts'
import type { Db } from '../../src/domain/db.ts'
import { LocalStripe } from '../../src/domain/local-stripe.ts'
import { seed } from '../../src/domain/seed.ts'
import { createSession } from '../../src/domain/sessions.ts'
import { pgDb } from '../../src/server/pg-db.ts'
import { actor, IMOGEN, SECRET, THEO } from '../helpers.ts'

/**
 * The hosted-Postgres path: the `pg` driver, the migration script and the login role.
 * With TEST_OWNER_URL set (CI has a real Postgres server) connections are truly parallel.
 * Without it, PGlite answers on the same wire protocol, but one query at a time.
 */
const real = process.env.TEST_OWNER_URL
const PORT = 4103

let server: PGLiteSocketServer | undefined
let db: Db
let pool: pg.Pool
let end: () => Promise<void>

beforeAll(async () => {
  if (!real) {
    server = new PGLiteSocketServer({ db: await PGlite.create({ extensions: { btree_gist } }), port: PORT, host: '127.0.0.1', maxConnections: 16 })
    await server.start()
  }
  const ownerUrl = real ?? `postgres://postgres@127.0.0.1:${PORT}/postgres`
  const owner = new pg.Client({ connectionString: ownerUrl })
  await owner.connect()
  expect(await migrate(owner)).toEqual(['0001_schema.sql', '0002_security.sql', '0003_rules.sql', '0004_split_logins.sql'])
  expect(await migrate(owner)).toEqual([])
  await seed({ query: async <T,>(sql: string, params?: unknown[]) => (await owner.query(sql, params)).rows as T[] }, 'not-a-hash', { simulator: false })
  const login = (role: string) => {
    const url = new URL(ownerUrl)
    url.username = role
    url.password = 'test-only'
    return url.href
  }
  await owner.query(`alter role fieldboard_login login password 'test-only'`)
  await owner.query(`alter role fieldboard_service login password 'test-only'`)
  await owner.end()
  ;({ db, pool, end } = pgDb(login('fieldboard_login'), login('fieldboard_service')))
})
afterAll(async () => {
  await end()
  await server?.stop()
})

async function as(email: string) {
  const { hash } = await db.system(async (tx) => {
    const [user] = await tx.query<{ id: string }>('select id from users where email = $1', [email])
    return createSession(tx, user?.id ?? '')
  })
  return actor(db, new LocalStripe(db, Stripe.webhooks, SECRET), hash)
}

it('keeps companies apart through the pg driver', async () => {
  const [theo, imogen] = await Promise.all([as(THEO), as(IMOGEN)])
  const [a, b] = await Promise.all([theo.call('job.list', {}), imogen.call('job.list', {})])
  expect([a.length, b.length]).toEqual([21, 3])
  await expect(imogen.call('job.get', { id: a[0]?.id ?? '' })).rejects.toMatchObject({ code: 'not_found' })
  expect(a.find((j) => j.startsAt)?.startsAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/)
})

it('leaves no session behind on a pooled connection', async () => {
  await as(THEO)
  const clients = await Promise.all([pool.connect(), pool.connect()])
  for (const client of clients) {
    const { rows } = await client.query<{ s: string | null }>(`select nullif(current_setting('app.session', true), '') as s`)
    expect(rows).toEqual([{ s: null }])
    client.release()
  }
})

it('wipes settings made by one request before the next one gets the connection', async () => {
  const theo = await as(THEO)
  await db.member(theo.sessionHash, (tx) => tx.query('set default_transaction_read_only = on'))
  const add = () => db.member(theo.sessionHash, (tx) => tx.query(`insert into customers (tenant_id, name) values (app.tenant_id(), 'After') returning name`))
  expect(await Promise.all([add(), add(), add(), add()])).toEqual(Array(4).fill([{ name: 'After' }]))
})

// PGlite answers every login as its one superuser, so only a real server can check this.
it.runIf(real)('does not let the signed-in login become the sign-in role, or make temporary tables', async () => {
  const theo = await as(THEO)
  for (const sql of ['set local role fieldboard_system', 'reset session authorization; set role fieldboard_system', 'create temp table customers (id int)']) {
    await expect(db.member(theo.sessionHash, (tx) => tx.query(sql))).rejects.toMatchObject({ code: '42501' })
  }
})

it('lets one of eight connections win the same hour', async () => {
  const theo = await as(THEO)
  const board = await theo.call('board.get', { date: '2027-06-01' })
  const customerId = (await theo.call('customer.list', {}))[0]?.id ?? ''
  const jobs = await Promise.all(
    Array.from({ length: 8 }, async () => theo.call('job.get', { id: (await theo.call('job.create', { title: 'Race', durationMinutes: 60, customerId })).id })),
  )
  const results = await Promise.allSettled(
    jobs.map((j) => theo.call('job.book', { id: j.id, version: j.version, techId: board.crew[0]?.id ?? '', startsAt: '2027-06-01T14:00:00.000Z' })),
  )
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'conflict' })
})
