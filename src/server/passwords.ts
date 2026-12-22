import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'

// OWASP password storage cheat sheet: scrypt with N=2^17, r=8, p=1 (128 MiB per hash).
const N = 2 ** 17
const OPTIONS: ScryptOptions = { N, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, 32, OPTIONS, (error, key) => (error ? reject(error) : resolve(key)))
  })

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt)
  return `scrypt$${N}$8$1$${salt.toString('base64')}$${key.toString('base64')}`
}

let decoy: Promise<string> | undefined

/** Does the same work when the account does not exist, so timing does not reveal who has one. */
export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  decoy ??= hashPassword(randomBytes(16).toString('hex'))
  const [, , , , salt, key] = (stored ?? (await decoy)).split('$')
  if (!salt || !key) return false
  const expected = Buffer.from(key, 'base64')
  const actual = await derive(password, Buffer.from(salt, 'base64'))
  return timingSafeEqual(actual, expected) && stored !== undefined
}
