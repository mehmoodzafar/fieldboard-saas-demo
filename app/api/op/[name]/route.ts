import { AppError } from '../../../../src/domain/errors.ts'
import { isOpName, runOp } from '../../../../src/domain/ops.ts'
import { assertCsrfToken, assertSameOrigin, currentSession, handler, readJson } from '../../../../src/server/http.ts'
import { runtime } from '../../../../src/server/runtime.ts'

/** The one door for signed-in requests. Session, CSRF, input check, then the database decides the rest. */
export const POST = handler(async (request, { params }: { params: Promise<{ name: string }> }) => {
  assertSameOrigin(request)
  const session = await currentSession()
  if (!session) throw new AppError('unauthenticated', 'Sign in first.')
  assertCsrfToken(request, session)
  const { name } = await params
  if (!isOpName(name)) throw new AppError('not_found', 'Not found.')
  const { db, gateway } = await runtime()
  return runOp({ db, gateway, sessionHash: session.hash }, name, await readJson(request))
})
