import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import type { Db } from '../src/domain/db.ts'
import { dropPrivileges, migratePglite, pgliteDb, pgliteParsers, type SqlFile } from '../src/domain/pglite-db.ts'
import { seed } from '../src/domain/seed.ts'

// The very same files the server runs. Nothing is rewritten for the browser.
const read = (found: Record<string, string>): SqlFile[] =>
  Object.entries(found).map(([path, sql]) => ({ name: path.split('/').at(-1) ?? path, sql }))
const migrations = read(import.meta.glob<string>('../db/migrations/*.sql', { query: '?raw', import: 'default', eager: true }))
const simulator = read(import.meta.glob<string>('../db/local/*.sql', { query: '?raw', import: 'default', eager: true }))

async function unpack(name: string, onBytes: (count: number) => void): Promise<Response> {
  const response = await fetch(`./assets/${name}`)
  if (!response.ok || !response.body) throw new Error(`Could not load ${name}`)
  const counted = response.body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        onBytes(chunk.byteLength)
        controller.enqueue(chunk)
      },
    }),
  )
  return new Response(counted.pipeThrough(new DecompressionStream('gzip')))
}

export async function openBrowserDb(onBytes: (total: number) => void): Promise<Db> {
  let options = {}
  if (import.meta.env.PROD) {
    let total = 0
    const count = (n: number) => onBytes((total += n))
    const [pgliteWasmModule, fsBundle] = await Promise.all([
      unpack('postgres-wasm.bin', count).then(async (r) => WebAssembly.compile(await r.arrayBuffer())),
      unpack('postgres-data.bin', count).then((r) => r.blob()),
    ])
    options = { pgliteWasmModule, fsBundle }
  }
  const pg = await PGlite.create({ ...options, extensions: { btree_gist }, parsers: pgliteParsers })
  await migratePglite(pg, migrations)
  await migratePglite(pg, simulator)
  await pg.transaction((tx) =>
    seed(
      { query: async <T,>(sql: string, params?: unknown[]) => (await tx.query<T>(sql, params)).rows },
      'no-passwords-in-the-browser-demo',
      { simulator: true },
    ),
  )
  await dropPrivileges(pg)
  return pgliteDb(pg)
}
