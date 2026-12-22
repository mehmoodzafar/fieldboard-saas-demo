import type { PGlite, Transaction } from '@electric-sql/pglite'
import { begin, toIso, type Db, type Tx } from './db.ts'

/** Options every PGlite instance in this project needs. 1184 is timestamptz. */
export const pgliteParsers = { 1184: toIso }

const wrap = (tx: Transaction): Tx => ({
  query: async <T,>(sql: string, params?: unknown[]) => (await tx.query<T>(sql, params)).rows,
})

export function pgliteDb(pg: PGlite): Db {
  return {
    member: (sessionHash, run) =>
      pg.transaction(async (raw) => {
        const tx = wrap(raw)
        await tx.query('set local session authorization fieldboard_login')
        await begin(tx, 'fieldboard_app', sessionHash)
        return run(tx)
      }),
    system: (run) =>
      pg.transaction(async (raw) => {
        const tx = wrap(raw)
        await tx.query('set local session authorization fieldboard_service')
        await begin(tx, 'fieldboard_system')
        return run(tx)
      }),
  }
}

export interface SqlFile {
  name: string
  sql: string
}

/** Runs each file once, in name order, each in its own transaction. */
export async function migratePglite(pg: PGlite, files: SqlFile[]): Promise<string[]> {
  await pg.exec('create table if not exists schema_migrations (name text primary key, at timestamptz not null default now())')
  await pg.exec('alter table schema_migrations enable row level security')
  const done = new Set((await pg.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name))
  const applied: string[] = []
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    if (done.has(file.name)) continue
    await pg.transaction(async (tx) => {
      await tx.exec(file.sql)
      await tx.query('insert into schema_migrations (name) values ($1)', [file.name])
    })
    applied.push(file.name)
  }
  return applied
}

/** From here on the connection is a login role, which can do nothing until it switches role. */
export async function dropPrivileges(pg: PGlite): Promise<void> {
  await pg.exec('set session authorization fieldboard_login')
}
