export type ErrorCode =
  | 'conflict'
  | 'stale'
  | 'rule'
  | 'plan_limit'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'unauthenticated'
  | 'rate_limited'
  | 'csrf'
  | 'server'

const STATUS: Record<ErrorCode, number> = {
  conflict: 409,
  stale: 409,
  rule: 409,
  plan_limit: 402,
  forbidden: 403,
  not_found: 404,
  invalid: 422,
  unauthenticated: 401,
  rate_limited: 429,
  csrf: 403,
  server: 500,
}

export class AppError extends Error {
  readonly code: ErrorCode
  readonly retryAfter?: number
  constructor(code: ErrorCode, message: string, retryAfter?: number) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.retryAfter = retryAfter
  }
  get status(): number {
    return STATUS[this.code]
  }
}

/** By name, not instanceof: Next.js can load this file more than once, in separate bundles. */
export const isAppError = (error: unknown): error is AppError => error instanceof Error && error.name === 'AppError'

export function pgCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code
  return undefined
}

/** Turns a Postgres refusal into a message a person can act on. Unknown errors stay unknown. */
export function toAppError(error: unknown): AppError {
  if (isAppError(error)) return error
  const message = error instanceof Error ? error.message : ''
  switch (pgCode(error)) {
    case '23P01':
      return new AppError('conflict', 'That person is already booked at that time. Nothing was changed.')
    case 'FBL01':
      return new AppError('plan_limit', message)
    case 'FBR01':
      return new AppError('rule', message)
    case '42501':
      return new AppError('forbidden', 'Your role is not allowed to do that.')
    case '23503':
      return new AppError('not_found', 'That item does not exist.')
    case '23505':
      return new AppError('rule', 'That already exists.')
    case '23514':
    case '22P02':
    case '22007':
    case '22008':
    case '22023':
      return new AppError('invalid', 'One of the values is not valid.')
    case '40001':
    case '40P01':
      return new AppError('stale', 'Someone else saved at the same moment. Try again.')
    default:
      return new AppError('server', 'Something went wrong on the server.')
  }
}
