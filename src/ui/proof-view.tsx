'use client'
import { useState, type FormEvent } from 'react'
import type { ProofId, ProofStep } from '../domain/proof.ts'
import { messageOf, useApp } from './client.tsx'

const CHECKS: { id: ProofId; title: string; why: string; staffOnly?: boolean }[] = [
  { id: 'read', title: "Read another company's jobs", why: 'The query has no company filter at all. The database adds one.' },
  { id: 'write', title: 'Write into another company', why: 'The attacker already knows the right id. It does not help.' },
  { id: 'forge', title: 'Pretend to be someone else', why: 'The server never tells the database which company it is. The database looks it up from the session.' },
  { id: 'race', title: 'Book one person twice at the same time', why: 'There is no "is it free?" check to get around. A rule inside the table decides. This small demo database runs saves one after another, so this shows the rule, not a load test.', staffOnly: true },
  { id: 'webhook', title: 'Send fake, old, late and double Stripe events', why: 'Signature first, then the event id, then the current state of the subscription.' },
]

export function ProofView() {
  const { me, sql, mode } = useApp()
  const checks = CHECKS.filter((c) => !c.staffOnly || me.role !== 'technician')
  return (
    <div className="page proof">
      <h1>Try to break it</h1>
      <p className="lede">
        Each button runs the attack for real, against the database behind this page, signed in as {me.name} of {me.tenantName}. You see
        what was sent and what came back.
      </p>
      {checks.map((c) => (
        <Check key={`${c.id}${me.id}`} {...c} />
      ))}
      {sql && <SqlBox run={sql} />}
      {mode === 'server' && <p>The in-browser build of this demo also lets you type your own SQL, because there the database runs in your browser.</p>}
    </div>
  )
}

function Check({ id, title, why }: { id: ProofId; title: string; why: string }) {
  const { proof } = useApp()
  const [steps, setSteps] = useState<ProofStep[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    setError('')
    try {
      setSteps(await proof(id))
    } catch (e) {
      setSteps(null)
      setError(messageOf(e))
    } finally {
      setBusy(false)
    }
  }
  const held = steps?.every((s) => s.held)
  return (
    <section className="check-row">
      <div>
        <h2>{title}</h2>
        <p>{why}</p>
      </div>
      <button type="button" className="primary" disabled={busy} onClick={() => void run()}>
        {steps ? 'Run it again' : 'Run it'}
      </button>
      <div className="answers" role="status">
        {error && <p className="bad">{error}</p>}
        {steps?.map((s) => (
          <div key={s.label} className="answer">
            <p>{s.label}</p>
            <pre>{s.ran}</pre>
            <pre className={s.held ? 'held' : 'broke'}>{s.got}</pre>
          </div>
        ))}
        {steps && <p className={held ? 'verdict' : 'verdict bad'}>{held ? 'It held.' : 'It did not hold.'}</p>}
      </div>
    </section>
  )
}

function SqlBox({ run }: { run(statement: string): Promise<string> }) {
  const { me } = useApp()
  const [text, setText] = useState('select number, title, status from jobs order by number')
  const [answer, setAnswer] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setAnswer(await run(text))
  }
  return (
    <section className="sql">
      <h2>Your own SQL</h2>
      <p>
        Runs as {me.name}, with the same database role the app uses. This database lives in your browser tab, so nothing you do here can
        hurt anyone. Someone who controls the browser can always become its admin. The server version keeps sign-in work and signed-in work on two separate database logins.
      </p>
      <form onSubmit={(e) => void submit(e)}>
        <label>
          <span className="sr">SQL</span>
          <textarea value={text} rows={3} spellCheck={false} onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="submit" className="primary">
          Run the SQL
        </button>
      </form>
      {answer && <pre role="status">{answer}</pre>}
    </section>
  )
}
