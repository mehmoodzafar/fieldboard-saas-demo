import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { acceptInvite, login, readInvite, signup } from '../../src/server/auth.ts'
import { actor, HELEN, openWorld, type World } from '../helpers.ts'

let world: World
beforeAll(async () => {
  world = await openWorld()
})
afterAll(() => world.close())

const NEW = { company: 'Test Repairs', name: 'Ana', email: 'ana@test.example', password: 'long enough 1', timezone: 'Asia/Karachi' }

describe('sign up and sign in', () => {
  it('makes a company with its own empty board', async () => {
    const { hash } = await signup(world.db, NEW, null)
    const ana = actor(world.db, world.gateway, hash)
    expect(await ana.call('me.get', {})).toMatchObject({ role: 'owner', tenantName: 'Test Repairs', timezone: 'Asia/Karachi' })
    expect(await ana.call('job.list', {})).toEqual([])
    await expect(signup(world.db, NEW, null)).rejects.toMatchObject({ code: 'rule' })
    await expect(signup(world.db, { ...NEW, email: 'b@test.example', timezone: 'Mars/Base' }, null)).rejects.toMatchObject({ code: '22023' })
  })

  it('never stores the session token or the password', async () => {
    const { token } = await login(world.db, { email: NEW.email, password: NEW.password }, null)
    const stored = await world.db.system(async (tx) => JSON.stringify([await tx.query('select * from sessions'), await tx.query('select * from users')]))
    expect(stored).not.toContain(token)
    expect(stored).not.toContain(NEW.password)
  })

  it('stops guessing after five tries, also when they arrive together', async () => {
    const guess = () => login(world.db, { email: 'nobody@test.example', password: 'x' }, null).catch((e: { code: string }) => e.code)
    const results = await Promise.all(Array.from({ length: 8 }, guess))
    expect(results.filter((r) => r === 'unauthenticated')).toHaveLength(5)
    expect(results.filter((r) => r === 'rate_limited')).toHaveLength(3)
    await login(world.db, { email: NEW.email, password: NEW.password }, null) // someone else is not affected
  })
})

describe('invites', () => {
  it('works once, gives the invited role, and dies when cancelled', async () => {
    const helen = await world.as(HELEN)
    const { path } = await helen.call('crew.invite', { email: 'Sam@Northside.example', role: 'technician' })
    const token = path.split('/').at(-1) ?? ''
    expect(await readInvite(world.db, token)).toEqual({ company: 'Northside Heating and Air', email: 'sam@northside.example', role: 'technician' })
    const accept = () => acceptInvite(world.db, { token, name: 'Sam', password: 'long enough 2' }, null)
    const results = await Promise.allSettled([accept(), accept()])
    const winners = results.filter((r) => r.status === 'fulfilled')
    expect(winners).toHaveLength(1)
    const sam = actor(world.db, world.gateway, winners[0]?.value.hash ?? '')
    expect(await sam.call('me.get', {})).toMatchObject({ role: 'technician', email: 'sam@northside.example' })

    const second = await helen.call('crew.invite', { email: 'kit@northside.example', role: 'dispatcher' })
    const { invites } = await helen.call('crew.list', {})
    await helen.call('crew.revokeInvite', { id: invites[0]?.id ?? '' })
    expect(await readInvite(world.db, second.path.split('/').at(-1) ?? '')).toBeNull()
  })

  it('asks an existing account for its own password', async () => {
    const helen = await world.as(HELEN)
    const { path } = await helen.call('crew.invite', { email: NEW.email, role: 'dispatcher' })
    const token = path.split('/').at(-1) ?? ''
    await expect(acceptInvite(world.db, { token, name: 'Not Ana', password: 'attacker pass' }, null)).rejects.toMatchObject({ code: 'unauthenticated' })
    const { hash } = await acceptInvite(world.db, { token, name: 'Ana', password: NEW.password }, null)
    expect(await actor(world.db, world.gateway, hash).call('me.get', {})).toMatchObject({ role: 'dispatcher', tenantName: 'Northside Heating and Air' })
  })
})
