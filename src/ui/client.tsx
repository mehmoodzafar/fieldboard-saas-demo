'use client'
import { createContext, use, useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { OpInput, OpName, OpOutput } from '../domain/ops.ts'
import type { ProofId, ProofStep } from '../domain/proof.ts'
import type { DemoRole } from '../domain/sessions.ts'
import type { Me } from '../domain/types.ts'

/** The screens only know this interface. The Next.js app and the in-browser demo each provide one. */
export interface Transport {
  mode: 'server' | 'browser'
  demo: boolean
  call<K extends OpName>(op: K, input: OpInput<K>): Promise<OpOutput<K>>
  proof(id: ProofId): Promise<ProofStep[]>
  sql?(statement: string): Promise<string>
  switchRole(role: DemoRole): Promise<void>
  signOut?(): Promise<void>
  open(path: string): void
  Link: ComponentType<{ href: string; className?: string; children: ReactNode; 'aria-current'?: 'page' }>
}

interface AppState extends Transport {
  me: Me
  /** Goes up after every change, so every screen reads fresh data. */
  version: number
  refresh(): void
  say(message: string, tone?: 'good' | 'bad'): void
}

const Context = createContext<AppState | null>(null)

export function useApp(): AppState {
  const app = use(Context)
  if (!app) throw new Error('AppProvider is missing')
  return app
}

export function AppProvider({ transport, me, children }: { transport: Transport; me: Me; children: ReactNode }) {
  const [version, setVersion] = useState(0)
  const [note, setNote] = useState<{ message: string; tone: 'good' | 'bad'; key: number } | null>(null)
  const refresh = useCallback(() => setVersion((v) => v + 1), [])
  const say = useCallback((message: string, tone: 'good' | 'bad' = 'good') => {
    setNote({ message, tone, key: Date.now() })
  }, [])

  useEffect(() => {
    if (!note) return
    const timer = setTimeout(() => setNote(null), note.tone === 'bad' ? 9000 : 4000)
    return () => clearTimeout(timer)
  }, [note])

  // A second dispatcher may be working on the same day.
  useEffect(() => {
    if (transport.mode !== 'server') return
    const timer = setInterval(() => document.visibilityState === 'visible' && refresh(), 15_000)
    return () => clearInterval(timer)
  }, [transport.mode, refresh])

  return (
    <Context value={{ ...transport, me, version, refresh, say }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {note && (
          <p key={note.key} className={`toast ${note.tone}`}>
            <span>{note.message}</span>
            <button type="button" onClick={() => setNote(null)}>
              Close
            </button>
          </p>
        )}
      </div>
    </Context>
  )
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.')

/** One text field of a submitted form. */
export function field(form: FormData, name: string): string {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}

/** Reads one operation, and reads it again after every change. */
export function useOp<K extends OpName>(op: K, input: OpInput<K>, initial?: OpOutput<K>) {
  const { call, version } = useApp()
  const key = JSON.stringify(input)
  const [state, setState] = useState<{ key: string; data: OpOutput<K> | undefined; error: string | null }>({
    key,
    data: initial,
    error: null,
  })
  const fresh = useRef(initial !== undefined ? `${key}:${version}` : '')
  useEffect(() => {
    if (fresh.current === `${key}:${version}`) return
    let current = true
    call(op, JSON.parse(key) as OpInput<K>).then(
      (data) => {
        if (!current) return
        fresh.current = `${key}:${version}`
        setState({ key, data, error: null })
      },
      (error: unknown) => current && setState((s) => ({ key, data: s.data, error: messageOf(error) })),
    )
    return () => {
      current = false
    }
  }, [call, op, key, version])
  return { data: state.data, error: state.error, loading: state.key !== key }
}

/** Runs a change, tells the user what happened, and refreshes the screens. */
export function useAction() {
  const { call, refresh, say } = useApp()
  const [busy, setBusy] = useState(false)
  const act = useCallback(
    async <K extends OpName>(op: K, input: OpInput<K>, done?: string): Promise<OpOutput<K> | undefined> => {
      setBusy(true)
      try {
        const result = await call(op, input)
        if (done) say(done)
        return result
      } catch (error) {
        say(messageOf(error), 'bad')
        return undefined
      } finally {
        setBusy(false)
        refresh()
      }
    },
    [call, refresh, say],
  )
  return { act, busy }
}
