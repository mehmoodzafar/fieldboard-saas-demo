import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { localDay } from '../../src/domain/time.ts'
import { openWorld, THEO, type Actor, type World } from '../helpers.ts'

let world: World
let theo: Actor
let techs: { id: string; name: string }[]
let customerId: string

beforeAll(async () => {
  world = await openWorld()
  theo = await world.as(THEO)
  techs = (await theo.call('board.get', { date: '2027-06-01' })).crew
  customerId = (await theo.call('customer.list', {}))[0]?.id ?? ''
})
afterAll(() => world.close())

const job = async (durationMinutes = 60) => {
  const { id } = await theo.call('job.create', { title: 'Test job', durationMinutes, customerId })
  return theo.call('job.get', { id })
}
const book = (who: Actor, j: { id: string; version: number }, startsAt: string, tech = 0) =>
  who.call('job.book', { id: j.id, version: j.version, startsAt, techId: techs[tech]?.id ?? '' })

describe('double booking', () => {
  it('lets exactly one of ten saves for the same hour win', async () => {
    const second = await world.as(THEO)
    const jobs = await Promise.all(Array.from({ length: 10 }, () => job()))
    const results = await Promise.allSettled(jobs.map((j, i) => book(i % 2 ? theo : second, j, '2027-06-01T14:00:00.000Z')))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'conflict', message: expect.stringMatching(/Dana Whitlock is already on job \d+/) as string })
    }
  })

  it('refuses a partial overlap, allows back to back, and allows another person', async () => {
    await book(theo, await job(), '2027-06-02T14:00:00.000Z')
    await expect(book(theo, await job(), '2027-06-02T14:45:00.000Z')).rejects.toMatchObject({ code: 'conflict' })
    await expect(book(theo, await job(120), '2027-06-02T13:15:00.000Z')).rejects.toMatchObject({ code: 'conflict' })
    await book(theo, await job(), '2027-06-02T15:00:00.000Z')
    await book(theo, await job(), '2027-06-02T14:00:00.000Z', 1)
  })

  it('leaves the old booking alone when a move is refused', async () => {
    const a = await job()
    const b = await job()
    await book(theo, a, '2027-06-03T14:00:00.000Z')
    const saved = await book(theo, b, '2027-06-03T16:00:00.000Z')
    await expect(book(theo, { id: b.id, version: saved.version }, '2027-06-03T14:30:00.000Z')).rejects.toMatchObject({ code: 'conflict' })
    expect((await theo.call('job.get', { id: b.id })).startsAt).toBe('2027-06-03T16:00:00.000Z')
  })

  it('refuses to stretch a job over the next one', async () => {
    const a = await job()
    await book(theo, a, '2027-06-04T14:00:00.000Z')
    await book(theo, await job(), '2027-06-04T15:00:00.000Z')
    await expect(theo.call('job.length', { id: a.id, durationMinutes: 90 })).rejects.toMatchObject({ code: 'conflict' })
    expect((await theo.call('job.get', { id: a.id })).durationMinutes).toBe(60)
  })

  it('frees the slot when a job is cancelled', async () => {
    const a = await job()
    await book(theo, a, '2027-06-05T14:00:00.000Z')
    await theo.call('job.status', { id: a.id, status: 'cancelled' })
    await book(theo, await job(), '2027-06-05T14:00:00.000Z')
  })
})

describe('two people on the same job', () => {
  it('tells the second one the board was out of date', async () => {
    const seen = await job()
    await book(theo, seen, '2027-06-06T14:00:00.000Z')
    await expect(book(theo, seen, '2027-06-06T18:00:00.000Z', 1)).rejects.toMatchObject({ code: 'stale' })
  })

  it('does not move a job that is under way', async () => {
    const a = await job()
    await book(theo, a, '2027-06-07T14:00:00.000Z')
    await theo.call('job.status', { id: a.id, status: 'en_route' })
    const now = await theo.call('job.get', { id: a.id })
    await expect(book(theo, now, '2027-06-07T18:00:00.000Z')).rejects.toMatchObject({ code: 'rule' })
    await expect(theo.call('job.unbook', { id: a.id, version: now.version })).rejects.toMatchObject({ code: 'rule' })
  })
})

it('loads sample data at any time of day, with statuses that fit the hour', async () => {
  // 11:15 AM in New York on a working day: some jobs done, some started, some still to come.
  const midday = await openWorld(Date.parse('2027-01-20T16:15:00Z'))
  const board = await (await midday.as(THEO)).call('board.get', { date: '2027-01-20' })
  expect(new Set(board.booked.map((j) => j.status))).toEqual(new Set(['done', 'in_progress', 'open']))
  await midday.close()
})

describe('clock changes, in Postgres', () => {
  it('agrees with the board about when a local day starts and ends', async () => {
    for (const tz of ['America/New_York', 'Europe/London', 'Africa/Cairo', 'Australia/Lord_Howe', 'Asia/Karachi']) {
      for (const date of ['2026-10-04', '2026-10-25', '2026-11-01', '2027-03-14', '2027-03-28', '2026-04-24', '2026-12-22']) {
        const [row] = await theo.db.member(theo.sessionHash, (tx) =>
          tx.query<{ from: string; to: string }>(
            `select $1::date::timestamp at time zone $2 as "from", ($1::date + 1)::timestamp at time zone $2 as "to"`,
            [date, tz],
          ),
        )
        const day = localDay(date, tz)
        expect([row?.from, row?.to], `${date} ${tz}`).toEqual([new Date(day.start).toISOString(), new Date(day.end).toISOString()])
      }
    }
  })

  it('counts real hours across the change, so the job ends at the right moment', async () => {
    // 1:00 AM EST plus 3 hours is 5:00 AM EDT, because 2:00 to 3:00 does not exist.
    const spring = await book(theo, await job(180), '2027-03-14T06:00:00.000Z', 3)
    expect(spring.endsAt).toBe('2027-03-14T09:00:00.000Z')
    // The two different 1:30 AMs in autumn are two different slots.
    await book(theo, await job(60), '2027-11-07T05:30:00.000Z', 3)
    await book(theo, await job(60), '2027-11-07T06:30:00.000Z', 3)
    const board = await theo.call('board.get', { date: '2027-11-07' })
    expect(board.booked.map((j) => j.startsAt)).toEqual(['2027-11-07T05:30:00.000Z', '2027-11-07T06:30:00.000Z'])
  })
})
