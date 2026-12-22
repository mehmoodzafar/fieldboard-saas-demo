import type { ReactNode } from 'react'

const HONEST = 'Self-made portfolio project by Mehmood Zafar. Not client work. Every company, person and job here is invented.'

/** The plain page around sign-in, sign-up and invites. With `aside`, the wide front page. */
export function Door({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const body = (
    <>
      <p className="wordmark">Fieldboard</p>
      <h1>{title}</h1>
      {children}
    </>
  )
  return (
    <div className={aside ? 'door wide' : 'door'}>
      <main>
        {aside ? <div className="pitch">{body}</div> : body}
        {aside}
      </main>
      <footer>{HONEST}</footer>
    </div>
  )
}
