/**
 * Time zones. The database stores instants (timestamptz). The board shows wall-clock time
 * in the company's zone. A day is not always 24 hours, so the board is built from real
 * instants and only the labels are local time. No library: Intl knows every zone.
 */
const MINUTE = 60_000

const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(tz, f)
  }
  return f
}

export interface Wall {
  date: string // YYYY-MM-DD
  hour: number
  minute: number
}

export function toWall(instant: number, tz: string): Wall {
  const p: Record<string, string> = {}
  for (const part of formatter(tz).formatToParts(instant)) p[part.type] = part.value
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) }
}

/** Minutes ahead of UTC at that instant. */
export function offsetMinutes(instant: number, tz: string): number {
  const w = toWall(instant, tz)
  return Math.round((asUtc(w) - Math.floor(instant / MINUTE) * MINUTE) / MINUTE)
}

const asUtc = (w: Wall) => Date.parse(`${w.date}T${pad(w.hour)}:${pad(w.minute)}:00Z`)
const pad = (n: number) => String(n).padStart(2, '0')

/**
 * Every instant that shows this wall-clock time.
 * Normally one. None when clocks jumped over it. Two when clocks went back over it.
 */
export function wallToInstants(wall: Wall, tz: string): number[] {
  const naive = asUtc(wall)
  const offsets = new Set([offsetMinutes(naive - 26 * 60 * MINUTE, tz), offsetMinutes(naive + 26 * 60 * MINUTE, tz)])
  return [...offsets]
    .map((offset) => naive - offset * MINUTE)
    .filter((instant) => asUtc(toWall(instant, tz)) === naive)
    .sort((a, b) => a - b)
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

/** First instant of a local day, also in zones where midnight itself is skipped. */
export function dayStart(date: string, tz: string): number {
  for (let minute = 0; minute <= 180; minute += 15) {
    const [first] = wallToInstants({ date, hour: Math.floor(minute / 60), minute: minute % 60 }, tz)
    if (first !== undefined) return first
  }
  throw new RangeError(`No start of day for ${date} in ${tz}`)
}

export interface Day {
  date: string
  start: number
  end: number
  hours: number
  /** 23, 25 or similar when the clocks change on this day. */
  clockChange: 'none' | 'forward' | 'back'
}

export function localDay(date: string, tz: string): Day {
  const start = dayStart(date, tz)
  const end = dayStart(addDays(date, 1), tz)
  const hours = (end - start) / 3_600_000
  return { date, start, end, hours, clockChange: hours === 24 ? 'none' : hours < 24 ? 'forward' : 'back' }
}

/** Slot starts for one local day, as instants. 46 half-hours on a spring day, 50 in autumn. */
export function daySlots(day: Day, stepMinutes = 30): number[] {
  const slots: number[] = []
  for (let t = day.start; t < day.end; t += stepMinutes * MINUTE) slots.push(t)
  return slots
}

export const today = (tz: string, now = Date.now()) => toWall(now, tz).date

/** Next local date on which the clocks change, or null if the zone never changes. */
export function nextClockChange(tz: string, from = Date.now()): string | null {
  let before = offsetMinutes(from, tz)
  for (let day = 1; day <= 370; day++) {
    const at = from + day * 86_400_000
    const now = offsetMinutes(at, tz)
    if (now !== before) {
      for (const candidate of [addDays(today(tz, at), -1), today(tz, at)]) {
        if (localDay(candidate, tz).clockChange !== 'none') return candidate
      }
    }
    before = now
  }
  return null
}

const labelers = new Map<string, Intl.DateTimeFormat>()
function labeler(tz: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = tz + JSON.stringify(options)
  let f = labelers.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...options })
    labelers.set(key, f)
  }
  return f
}

export const timeLabel = (instant: number, tz: string) =>
  labeler(tz, { hour: 'numeric', minute: '2-digit' }).format(instant).replaceAll('\u202f', ' ')

/** 'EST', 'EDT', 'GMT+1'. Shown only on days when it matters. */
export function zoneLabel(instant: number, tz: string): string {
  return labeler(tz, { timeZoneName: 'short' }).formatToParts(instant).find((p) => p.type === 'timeZoneName')?.value ?? ''
}

/** The year is only shown when it is not the current one. */
export const dateLabel = (date: string, today: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: date.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
  }).format(Date.parse(`${date}T12:00:00Z`))

export function dateTimeLabel(iso: string, tz: string): string {
  const at = Date.parse(iso)
  return `${labeler(tz, { month: 'short', day: 'numeric' }).format(at)}, ${timeLabel(at, tz)}`
}

export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ')
}
