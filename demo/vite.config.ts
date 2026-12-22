import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const pgliteDist = path.dirname(createRequire(import.meta.url).resolve('@electric-sql/pglite'))

/**
 * Postgres is 16 MB. Static hosts do not reliably compress these two files, so they are
 * gzipped here and unpacked in the browser. That makes the first load about 5 MB.
 */
const packedPostgres = (): Plugin => ({
  name: 'packed-postgres',
  apply: 'build',
  generateBundle() {
    for (const [file, name] of [['pglite.wasm', 'postgres-wasm.bin'], ['pglite.data', 'postgres-data.bin']] as const) {
      this.emitFile({ type: 'asset', fileName: `assets/${name}`, source: gzipSync(readFileSync(path.join(pgliteDist, file)), { level: 9 }) })
    }
  },
})

/** Static build of the same screens, the same operations and the same SQL files, for GitHub Pages. */
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  publicDir: false,
  plugins: [react(), packedPostgres()],
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  build: {
    outDir: path.resolve(import.meta.dirname, '../demo-dist'),
    emptyOutDir: true,
    target: 'es2023',
    chunkSizeWarningLimit: 900,
  },
  server: { host: '127.0.0.1', port: 4103, strictPort: true, fs: { allow: ['..'] } },
  preview: { host: '127.0.0.1', port: 4103, strictPort: true },
})
