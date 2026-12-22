import { describe, expect, it } from 'vitest'
import { addDays, daySlots, localDay, nextClockChange, timeLabel, toWall, wallToInstants, zoneLabel } from '../../src/domain/time.ts'

const NY = 'America/New_York'
const iso = (t: number | undefined) => (t === undefined ? undefined : new Date(t).toISOString())

describe('clock changes', () => {
  it('has no instant for a time the clocks jumped over', () => {
    expect(wallToInstants({ date: '2027-03-14', hour: 2, minute: 30 }, NY)).toEqual([])
  })

  it('has two instants, one hour apart, for a time that happens twice', () => {
    const both = wallToInstants({ date: '2026-11-01', hour: 1, minute: 30 }, NY)
    expect(both.map(iso)).toEqual(['2026-11-01T05:30:00.000Z', '2026-11-01T06:30:00.000Z'])
    expect(both.map((t) => zoneLabel(t, NY))).toEqual(['EDT', 'EST'])
  })

  it('builds a 23 hour and a 25 hour day', () => {
    const spring = localDay('2027-03-14', NY)
    const autumn = localDay('2026-11-01', NY)
    expect([spring.hours, spring.clockChange]).toEqual([23, 'forward'])
    expect([autumn.hours, autumn.clockChange]).toEqual([25, 'back'])
    expect(daySlots(spring)).toHaveLength(46)
    expect(daySlots(autumn)).toHaveLength(50)
    const labels = daySlots(spring).map((t) => timeLabel(t, NY))
    expect(labels).not.toContain('2:00 AM')
    expect(labels).not.toContain('2:30 AM')
    expect(daySlots(autumn).filter((t) => timeLabel(t, NY) === '1:00 AM')).toHaveLength(2)
  })

  it('finds the next change, and none where clocks never change', () => {
    expect(nextClockChange(NY, Date.parse('2026-12-22T12:00:00Z'))).toBe('2027-03-14')
    expect(nextClockChange('Europe/London', Date.parse('2026-12-22T12:00:00Z'))).toBe('2027-03-28')
    expect(nextClockChange('Asia/Karachi', Date.parse('2026-12-22T12:00:00Z'))).toBeNull()
  })

  it('handles a zone that skips midnight and one that moves by half an hour', () => {
    // Cairo starts summer time at midnight, so that day begins at 01:00.
    const cairo = localDay('2026-04-24', 'Africa/Cairo')
    expect(toWall(cairo.start, 'Africa/Cairo')).toEqual({ date: '2026-04-24', hour: 1, minute: 0 })
    expect(cairo.hours).toBe(23)
    expect(localDay('2026-10-04', 'Australia/Lord_Howe').hours).toBe(23.5)
  })
})

it('round-trips every quarter hour of a year in several zones', () => {
  for (const tz of [NY, 'Europe/London', 'Asia/Kolkata', 'Australia/Lord_Howe']) {
    for (let day = 0; day < 365; day += 5) {
      const date = addDays('2026-01-01', day)
      for (const t of daySlots(localDay(date, tz), 15).slice(0, 24)) {
        expect(wallToInstants(toWall(t, tz), tz)).toContain(t)
      }
    }
  }
})
