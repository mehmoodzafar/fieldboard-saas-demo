'use client'
import { useState, type FormEvent, type ReactNode } from 'react'
import type { DemoRole } from '../src/domain/sessions.ts'
import { post } from './client-app.tsx'

const message = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.')

export function DemoButtons() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async (role: DemoRole) => {
    setBusy(true)
    try {
      await post('/api/auth/demo', { role })
      location.assign('/board')
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <div className="demo-doors">
      <button type="button" className="primary" disabled={busy} onClick={() => void go('dispatcher')}>
        Open the board as dispatcher
      </button>
      <button type="button" disabled={busy} onClick={() => void go('owner')}>
        As owner, with billing
      </button>
      <button type="button" disabled={busy} onClick={() => void go('technician')}>
        As technician
      </button>
      {error && <p className="bad">{error}</p>}
    </div>
  )
}

function AuthForm({ action, extra, button, children }: { action: string; extra?: Record<string, string>; button: string; children: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await post(`/api/auth/${action}`, { ...Object.fromEntries(new FormData(event.currentTarget)), ...extra })
      location.assign('/board')
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      {children}
      {error && (
        <p className="bad" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="primary" disabled={busy}>
        {button}
      </button>
    </form>
  )
}

export const LoginForm = () => (
  <AuthForm action="login" button="Sign in">
    <label>
      Email
      <input name="email" type="email" required autoComplete="username" />
    </label>
    <label>
      Password
      <input name="password" type="password" required autoComplete="current-password" />
    </label>
  </AuthForm>
)

export function SignupForm({ zones }: { zones: string[] }) {
  return (
    <AuthForm action="signup" button="Create the company">
      <label>
        Company name
        <input name="company" required maxLength={80} autoComplete="organization" />
      </label>
      <label>
        Time zone
        <select name="timezone" defaultValue="America/New_York">
          {zones.map((zone) => (
            <option key={zone}>{zone}</option>
          ))}
        </select>
      </label>
      <label>
        Your name
        <input name="name" required maxLength={80} autoComplete="name" />
      </label>
      <label>
        Email
        <input name="email" type="email" required autoComplete="username" />
      </label>
      <label>
        Password, 10 characters or more
        <input name="password" type="password" required minLength={10} autoComplete="new-password" />
      </label>
    </AuthForm>
  )
}

export const AcceptForm = ({ token }: { token: string }) => (
  <AuthForm action="accept" extra={{ token }} button="Join">
    <label>
      Your name
      <input name="name" required maxLength={80} autoComplete="name" />
    </label>
    <label>
      Password, 10 characters or more
      <input name="password" type="password" required minLength={10} autoComplete="new-password" />
    </label>
  </AuthForm>
)
