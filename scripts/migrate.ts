/**
 * Applies db/migrations to a hosted Postgres, once each, as the table owner:
 *   MIGRATION_DATABASE_URL=postgres://owner... npm run db:migrate
 */
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { sqlFiles } from '../src/server/pglite-node.ts'

export async function migrate(client: pg.Client): Promise<string[]> {
  const applied: string[] = []
  await client.query('select pg_advisory_lock(4103)')
  try {
    await client.query('create table if not exists schema_migrations (name text primary key, at timestamptz not null default now())')
    await client.query('alter table schema_migrations enable row level security')
    const { rows } = await client.query<{ name: string }>('select name from schema_migrations')
    const done = new Set(rows.map((r) => r.name))
    for (const file of (await sqlFiles('migrations')).sort((a, b) => a.name.localeCompare(b.name))) {
      if (done.has(file.name)) continue
      await client.query('begin')
      try {
        await client.query(file.sql)
        await client.query('insert into schema_migrations (name) values ($1)', [file.name])
        await client.query('commit')
      } catch (error) {
        await client.query('rollback')
        throw error
      }
      applied.push(file.name)
    }
  } finally {
    await client.query('select pg_advisory_unlock(4103)')
  }
  return applied
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const url = process.env.MIGRATION_DATABASE_URL
  if (!url) throw new Error('Set MIGRATION_DATABASE_URL to the owner connection string.')
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  const applied = await migrate(client)
  await client.end()
  console.log(applied.length ? `Applied ${applied.join(', ')}` : 'Already up to date.')
}
