import '@fontsource/barlow/400.css'
import '@fontsource/barlow/600.css'
import '@fontsource/barlow-condensed/600.css'
import '../src/ui/ui.css'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Webhooks } from '../src/domain/billing.ts'
import type { Db } from '../src/domain/db.ts'
import { toAppError } from '../src/domain/errors.ts'
import { LocalStripe } from '../src/domain/local-stripe.ts'
import { runOp, type Ctx } from '../src/domain/ops.ts'
import { runProof } from '../src/domain/proof.ts'
import { createDemoSession, type DemoRole } from '../src/domain/sessions.ts'
import { today } from '../src/domain/time.ts'
import { randomToken } from '../src/domain/tokens.ts'
import type { Me } from '../src/domain/types.ts'
import { BoardView } from '../src/ui/board.tsx'
import { AppProvider, type Transport } from '../src/ui/client.tsx'
import { ProofView } from '../src/ui/proof-view.tsx'
import { Shell } from '../src/ui/shell.tsx'
import { BillingView, CrewView, JobsView, MyDayView, SimulatedStripeView, TicketsView } from '../src/ui/views.tsx'
import { openBrowserDb } from './browser-db.ts'

/** The stripe package, loaded only when something is signed or checked. */
const stripe = async () => (await import('stripe')).default.webhooks
const webhooks: Webhooks = {
  constructEventAsync: async (...args) => (await stripe()).constructEventAsync(...args),
  generateTestHeaderStringAsync: async (options) => (await stripe()).generateTestHeaderStringAsync(options),
}

interface Signed {
  ctx: Ctx
  me: Me
}

async function signIn(db: Db, gateway: LocalStripe, role: DemoRole): Promise<Signed> {
  const { hash } = await createDemoSession(db, role)
  const ctx: Ctx = { db, gateway, sessionHash: hash }
  return { ctx, me: (await runOp(ctx, 'me.get', {})) as Me }
}

const hashPath = () => location.hash.slice(1) || '/board'
const go = (path: string) => {
  location.hash = path
}
const HashLink: Transport['Link'] = ({ href, ...rest }) => <a href={`#${href}`} {...rest} />

/** Errors get the same words as on the server. */
async function polite<T>(work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    const app = toAppError(error)
    if (app.code === 'server') console.error(error)
    throw app
  }
}

function Demo({ first, db, gateway }: { first: Signed; db: Db; gateway: LocalStripe }) {
  const [signed, setSigned] = useState(first)
  const [path, setPath] = useState(hashPath)
  useEffect(() => {
    const update = () => setPath(hashPath())
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])

  const transport = useMemo<Transport>(
    () => ({
      mode: 'browser',
      demo: true,
      call: (op, input) => polite(runOp(signed.ctx, op, input)) as never,
      proof: (id) => polite(runProof(signed.ctx, id)),
      sql: async (statement) => {
        try {
          const rows = await db.member(signed.ctx.sessionHash, (tx) => tx.query(statement))
          return rows.length ? rows.map((r) => JSON.stringify(r)).join('\n') : '0 rows'
        } catch (error) {
          const code = typeof error === 'object' && error && 'code' in error ? ` ${String(error.code)}` : ''
          return `ERROR${code}: ${error instanceof Error ? error.message : String(error)}`
        }
      },
      switchRole: async (role) => {
        setSigned(await signIn(db, gateway, role))
        go('/board')
      },
      open: go,
      Link: HashLink,
    }),
    [db, gateway, signed],
  )

  const { me } = signed
  const day = today(me.timezone)
  const [route = '/board', query = ''] = path.split('?')
  const staff = me.role !== 'technician'
  const owner = me.role === 'owner'
  const screens: Record<string, ReactNode> = {
    '/board': staff ? <BoardView today={day} /> : <MyDayView today={day} />,
    '/tickets': <TicketsView today={day} />,
    '/proof': <ProofView />,
    ...(staff ? { '/jobs': <JobsView today={day} />, '/crew': <CrewView /> } : {}),
    ...(owner
      ? { '/billing': <BillingView />, '/simulated-stripe': <SimulatedStripeView checkout={new URLSearchParams(query).get('checkout')} /> }
      : {}),
  }
  const screen = screens[route] ? route : '/board'
  return (
    <AppProvider key={me.id} transport={transport} me={me}>
      <Shell path={screen}>{screens[screen]}</Shell>
    </AppProvider>
  )
}

const container = document.getElementById('root')
if (container) {
  try {
    const bar = container.querySelector('progress')
    if (bar) bar.max = 5.3e6
    const db = await openBrowserDb((bytes) => {
      if (bar) bar.value = bytes
    })
    const gateway = new LocalStripe(db, webhooks, `whsec_local_${randomToken()}`)
    const first = await signIn(db, gateway, 'dispatcher')
    createRoot(container).render(<Demo first={first} db={db} gateway={gateway} />)
  } catch (error) {
    console.error(error)
    const note = container.querySelector('p')
    container.querySelector('progress')?.remove()
    if (note) note.textContent = 'This browser could not start the database. Try a current Chrome, Edge, Firefox or Safari.'
  }
}
