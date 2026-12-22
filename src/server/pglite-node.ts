import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import { dropPrivileges, migratePglite, pgliteDb, pgliteParsers, type SqlFile } from '../domain/pglite-db.ts'
import { seed } from '../domain/seed.ts'
import type { Db } from '../domain/db.ts'

const ROOT = process.cwd()

export async function sqlFiles(folder: string): Promise<SqlFile[]> {
  const dir = path.join(ROOT, 'db', folder)
  const names = (await readdir(dir)).filter((name) => name.endsWith('.sql'))
  return Promise.all(names.map(async (name) => ({ name, sql: await readFile(path.join(dir, name), 'utf8') })))
}

/** Real Postgres inside this Node process: migrations, sample data, then no more superuser. */
export async function openPglite(options: { dir?: string; passwordHash: string; now?: number }): Promise<{ pg: PGlite; db: Db }> {
  const pg = await PGlite.create({ dataDir: options.dir, extensions: { btree_gist }, parsers: pgliteParsers })
  const applied = [
    ...(await migratePglite(pg, await sqlFiles('migrations'))),
    ...(await migratePglite(pg, await sqlFiles('local'))),
  ]
  if (applied.includes('0001_schema.sql')) {
    await pg.transaction((tx) =>
      seed(
        { query: async <T,>(sql: string, params?: unknown[]) => (await tx.query<T>(sql, params)).rows },
        options.passwordHash,
        { simulator: true, now: options.now },
      ),
    )
  }
  await dropPrivileges(pg)
  return { pg, db: pgliteDb(pg) }
}
