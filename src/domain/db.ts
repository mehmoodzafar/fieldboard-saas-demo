/** One open transaction. Both drivers (PGlite and pg) are wrapped to look like this. */
export interface Tx {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
}

/**
 * The only two ways application code can reach the database.
 * `member` runs as fieldboard_app, with row level security tied to one session.
 * `system` runs as fieldboard_system, which has no access to jobs, customers or tickets.
 */
export interface Db {
  member<T>(sessionHash: string, run: (tx: Tx) => Promise<T>): Promise<T>
  system<T>(run: (tx: Tx) => Promise<T>): Promise<T>
}

/** Postgres prints '2026-03-08 06:00:00+00'. The app uses ISO strings everywhere. */
export function toIso(value: string): string {
  return new Date(value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')).toISOString()
}

export async function begin(tx: Tx, role: 'fieldboard_app' | 'fieldboard_system', sessionHash = ''): Promise<void> {
  await tx.query(`select set_config('app.session', $1, true)`, [sessionHash])
  await tx.query(`set local role ${role}`)
}
