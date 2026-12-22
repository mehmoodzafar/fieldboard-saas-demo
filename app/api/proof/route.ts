import { z } from 'zod'
import { AppError } from '../../../src/domain/errors.ts'
import { PROOF_IDS, runProof } from '../../../src/domain/proof.ts'
import { assertCsrfToken, assertSameOrigin, currentSession, handler, parse, readJson } from '../../../src/server/http.ts'
import { runtime } from '../../../src/server/runtime.ts'

const input = z.object({ id: z.enum(PROOF_IDS) })

export const POST = handler(async (request) => {
  assertSameOrigin(request)
  const { db, gateway, demo } = await runtime()
  if (!demo) throw new AppError('not_found', 'Not found.')
  const session = await currentSession()
  if (!session) throw new AppError('unauthenticated', 'Sign in first.')
  assertCsrfToken(request, session)
  return runProof({ db, gateway, sessionHash: session.hash }, parse(input, await readJson(request)).id)
})
