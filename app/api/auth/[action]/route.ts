import { z } from 'zod'
import { AppError } from '../../../../src/domain/errors.ts'
import { createDemoSession } from '../../../../src/domain/sessions.ts'
import { acceptInput, acceptInvite, login, loginInput, signup, signupInput } from '../../../../src/server/auth.ts'
import {
  assertCsrfToken,
  assertSameOrigin,
  clientAddress,
  currentSession,
  endSession,
  handler,
  parse,
  readJson,
  startSession,
} from '../../../../src/server/http.ts'
import { runtime } from '../../../../src/server/runtime.ts'

const demoInput = z.object({ role: z.enum(['owner', 'dispatcher', 'technician']) })

export const POST = handler(async (request, { params }: { params: Promise<{ action: string }> }) => {
  assertSameOrigin(request)
  const { action } = await params
  const { db, demo } = await runtime()
  const body = await readJson(request)
  const address = clientAddress(request)
  switch (action) {
    case 'login':
      await startSession(await login(db, parse(loginInput, body), address))
      return { ok: true }
    case 'signup':
      await startSession(await signup(db, parse(signupInput, body), address))
      return { ok: true }
    case 'accept':
      await startSession(await acceptInvite(db, parse(acceptInput, body), address))
      return { ok: true }
    case 'demo':
      if (!demo) break
      await startSession(await createDemoSession(db, parse(demoInput, body).role))
      return { ok: true }
    case 'logout': {
      const session = await currentSession()
      if (session) assertCsrfToken(request, session)
      await endSession()
      return { ok: true }
    }
  }
  throw new AppError('not_found', 'Not found.')
})
