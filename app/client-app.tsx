'use client'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useMemo, type ReactNode } from 'react'
import type { Me } from '../src/domain/types.ts'
import { AppProvider, type Transport } from '../src/ui/client.tsx'
import { Shell } from '../src/ui/shell.tsx'

export async function post<T>(url: string, body: unknown, csrfToken?: string): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new Error('No connection to the server. Nothing was saved.')
  })
  const data = (await response.json().catch(() => null)) as (T & { error?: { message: string } }) | null
  if (response.status === 401 && csrfToken) location.assign('/')
  if (!response.ok) throw new Error(data?.error?.message ?? 'The server did not answer properly.')
  return data as T
}

export function ClientApp({ me, csrfToken, demo, children }: { me: Me; csrfToken: string; demo: boolean; children: ReactNode }) {
  const router = useRouter()
  const path = usePathname()
  const transport = useMemo<Transport>(
    () => ({
      mode: 'server',
      demo,
      call: (op, input) => post(`/api/op/${op}`, input, csrfToken),
      proof: (id) => post('/api/proof', { id }, csrfToken),
      switchRole: async (role) => {
        await post('/api/auth/demo', { role })
        // A full load: the new session has a new CSRF token.
        location.assign('/board')
      },
      signOut: async () => {
        await post('/api/auth/logout', {}, csrfToken)
        location.assign('/')
      },
      open: (to) => (to.startsWith('/') ? router.push(to) : location.assign(to)),
      Link,
    }),
    [demo, csrfToken, router],
  )
  return (
    <AppProvider transport={transport} me={me}>
      <Shell path={path}>{children}</Shell>
    </AppProvider>
  )
}
