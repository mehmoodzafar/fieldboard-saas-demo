'use client'
import { useState, type ReactNode } from 'react'
import type { DemoRole } from '../domain/sessions.ts'
import { useApp } from './client.tsx'

const ROLES: { role: DemoRole; label: string }[] = [
  { role: 'owner', label: 'Owner' },
  { role: 'dispatcher', label: 'Dispatcher' },
  { role: 'technician', label: 'Technician' },
]

export function Shell({ path, children }: { path: string; children: ReactNode }) {
  const { me, demo, mode, Link, signOut, switchRole } = useApp()
  const [switching, setSwitching] = useState(false)
  const staff = me.role !== 'technician'
  const tabs = [
    { href: '/board', label: staff ? 'Board' : 'My day' },
    ...(staff ? [{ href: '/jobs', label: 'Jobs' }] : []),
    { href: '/tickets', label: 'Tickets' },
    ...(staff ? [{ href: '/crew', label: 'Crew' }] : []),
    ...(me.role === 'owner' ? [{ href: '/billing', label: 'Billing' }] : []),
    ...(demo ? [{ href: '/proof', label: 'Break it' }] : []),
  ]
  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <strong>Fieldboard</strong>
          <span>{me.tenantName}</span>
        </div>
        <nav aria-label="Main">
          {tabs.map((tab) => (
            <Link key={tab.href} href={tab.href} aria-current={path === tab.href ? 'page' : undefined}>
              {tab.label}
            </Link>
          ))}
        </nav>
        <div className="who">
          {demo ? (
            <fieldset className="roles" disabled={switching}>
              <legend>See it as</legend>
              {ROLES.map(({ role, label }) => (
                <button
                  key={role}
                  type="button"
                  aria-pressed={me.role === role}
                  onClick={() => {
                    if (me.role === role) return
                    setSwitching(true)
                    void switchRole(role).finally(() => setSwitching(false))
                  }}
                >
                  {label}
                </button>
              ))}
            </fieldset>
          ) : (
            <span className="me">{me.name}</span>
          )}
          {signOut && (
            <button type="button" className="quiet" onClick={() => void signOut()}>
              Sign out
            </button>
          )}
        </div>
      </header>
      <main>{children}</main>
      <footer>
        Self-made portfolio project by Mehmood Zafar. Not client work. Every company, person and job here is invented.
        {mode === 'browser' && (
          <details>
            <summary>What is real on this page, and what is simulated</summary>
            <p>
              Real: Postgres (PGlite) running in this tab, with the same SQL files, access rules and operations as the server version.
              Stripe signatures are made and checked by the official stripe package.
            </p>
            <p>
              Simulated: there is no server, so there are no passwords, cookies or network calls. The role buttons sign you in directly.
              There is no Stripe account and no payment. Other visitors do not see your changes. Reload to reset.
            </p>
          </details>
        )}
      </footer>
    </div>
  )
}
