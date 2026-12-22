import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
}

/** Serves demo-dist from a made-up address with a sub-folder, the way GitHub Pages would. No port, no network. */
export async function openStaticDemo(page: Page, hash = ''): Promise<string[]> {
  const outside: string[] = []
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue()
    if (url.host !== 'pages.example' || !url.pathname.startsWith('/fieldboard/')) {
      outside.push(url.href)
      return route.abort()
    }
    const name = url.pathname.slice('/fieldboard/'.length) || 'index.html'
    try {
      const body = await readFile(path.join('demo-dist', name))
      await route.fulfill({ body, contentType: TYPES[path.extname(name)] ?? 'application/octet-stream' })
    } catch {
      await route.fulfill({ status: 404, body: 'missing' })
    }
  })
  await page.goto(`https://pages.example/fieldboard/${hash}`)
  return outside
}
