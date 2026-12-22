import { expect, it } from 'vitest'
import { hashPassword, verifyPassword } from '../../src/server/passwords.ts'

it('stores a salted scrypt hash and checks it', async () => {
  const [a, b] = await Promise.all([hashPassword('correct horse battery'), hashPassword('correct horse battery')])
  expect(a).toMatch(/^scrypt\$131072\$8\$1\$/)
  expect(a).not.toBe(b)
  expect(await verifyPassword('correct horse battery', a)).toBe(true)
  expect(await verifyPassword('wrong', a)).toBe(false)
  expect(await verifyPassword('anything', undefined)).toBe(false)
})
