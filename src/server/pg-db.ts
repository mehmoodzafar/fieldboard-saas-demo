import pg from 'pg'
import { begin, toIso, type Db, type Tx } from '../domain/db.ts'

const types = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary'): unknown =>
    oid === 1184 ? toIso : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
}

/**
 * Hosted Postgres (Supabase, Neon, any server), with two logins, never the table owner:
 * owners skip row level security. `appUrl` is fieldboard_login, `serviceUrl` is fieldboard_service.
 * Two logins, because raw SQL in a signed-in request can switch to any role its login may use.
 */
export function pgDb(appUrl: string, serviceUrl: string): { db: Db; pool: pg.Pool; end(): Promise<void> } {
  const pool = new pg.Pool({ connectionString: appUrl, max: 10, types })
  const service = new pg.Pool({ connectionString: serviceUrl, max: 4, types })
  const run = async <T,>(from: pg.Pool, prepare: (tx: Tx) => Promise<void>, work: (tx: Tx) => Promise<T>): Promise<T> => {
    const client = await from.connect()
    const tx: Tx = { query: async <R,>(sql: string, params?: unknown[]) => (await client.query(sql, params)).rows as R[] }
    let broken: Error | undefined
    try {
      await client.query('begin')
      await prepare(tx)
      const result = await work(tx)
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback').catch((e: Error) => (broken = e))
      throw error
    } finally {
      // Nothing one request set on this connection may reach the next request.
      if (!broken) await client.query('discard all').catch((e: Error) => (broken = e))
      client.release(broken)
    }
  }
  return {
    pool,
    end: async () => void (await Promise.all([pool.end(), service.end()])),
    db: {
      member: (sessionHash, work) => run(pool, (tx) => begin(tx, 'fieldboard_app', sessionHash), work),
      system: (work) => run(service, (tx) => begin(tx, 'fieldboard_system'), work),
    },
  }
}
