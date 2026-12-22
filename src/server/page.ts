import 'server-only'
import { redirect } from 'next/navigation'
import { cache } from 'react'
import { isAppError } from '../domain/errors.ts'
import { runOp, type OpInput, type OpName, type OpOutput } from '../domain/ops.ts'
import { currentSession } from './http.ts'
import { runtime } from './runtime.ts'

/** Checked where the data is read, once per page render. */
export const requireSession = cache(async () => {
  const session = await currentSession()
  if (!session) redirect('/')
  return session
})

export async function load<K extends OpName>(op: K, input: OpInput<K>): Promise<OpOutput<K>> {
  const session = await requireSession()
  const { db, gateway } = await runtime()
  try {
    return (await runOp({ db, gateway, sessionHash: session.hash }, op, input)) as OpOutput<K>
  } catch (error) {
    if (isAppError(error) && error.code === 'forbidden') redirect('/board')
    throw error
  }
}

export const loadMe = cache(() => load('me.get', {}))
