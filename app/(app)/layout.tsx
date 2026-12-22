import type { ReactNode } from 'react'
import { loadMe, requireSession } from '../../src/server/page.ts'
import { runtime } from '../../src/server/runtime.ts'
import { ClientApp } from '../client-app.tsx'

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await requireSession()
  const [me, { demo }] = await Promise.all([loadMe(), runtime()])
  return (
    <ClientApp key={me.id} me={me} csrfToken={session.csrfToken} demo={demo}>
      {children}
    </ClientApp>
  )
}
