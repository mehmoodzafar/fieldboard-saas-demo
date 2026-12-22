'use client'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import {
  addDays,
  dateLabel,
  durationLabel,
  localDay,
  nextClockChange,
  timeLabel,
  toWall,
  zoneLabel,
  type Day,
} from '../domain/time.ts'
import type { Board, CrewMember, JobCard } from '../domain/types.ts'
import { useAction, useApp, useOp } from './client.tsx'
import { JobDialog, statusText } from './job-dialog.tsx'
import { NewJobDialog } from './new-job.tsx'

const MIN = 60_000
const SNAP = 15
const PX = 0.96 // one minute of board height

interface Target {
  job: JobCard
  techId: string
  start: number
}

/** The part of the day on screen. Working hours, stretched to fit any job outside them. */
export function visibleRange(day: Day, booked: JobCard[], timezone: string, fullDay: boolean): { from: number; to: number } {
  if (fullDay) return { from: day.start, to: day.end }
  const hourStart = (hour: number) => {
    for (let t = day.start; t < day.end; t += 30 * MIN) if (toWall(t, timezone).hour >= hour) return t
    return day.end
  }
  let from = hourStart(7)
  let to = hourStart(19)
  for (const job of booked) {
    if (!job.startsAt || !job.endsAt) continue
    from = Math.min(from, Math.max(day.start, floorHour(Date.parse(job.startsAt))))
    to = Math.max(to, Math.min(day.end, Date.parse(job.endsAt)))
  }
  return { from, to }
}
const floorHour = (t: number) => Math.floor(t / (60 * MIN)) * 60 * MIN

export const isBusy = (booked: JobCard[], target: Target) =>
  booked.some(
    (other) =>
      other.id !== target.job.id &&
      other.techId === target.techId &&
      Date.parse(other.startsAt ?? '') < target.start + target.job.durationMinutes * MIN &&
      Date.parse(other.endsAt ?? '') > target.start,
  )

export function BoardView({ initial, today }: { initial?: Board; today: string }) {
  const { me, say } = useApp()
  const { act } = useAction()
  const [date, setDate] = useState(initial?.date ?? today)
  const { data, error, loading } = useOp('board.get', { date }, initial)
  const [fullDay, setFullDay] = useState(false)
  const [openJob, setOpenJob] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [target, setTarget] = useState<Target | null>(null)
  const [saving, setSaving] = useState<Target | null>(null)
  const [heard, setHeard] = useState('')
  const [lane, setLane] = useState(0)

  if (!data) return <p className="empty">{error ?? 'Loading the board'}</p>

  // While the next day loads, the old day is still on screen. Nothing may be booked from it.
  const settled = data.date === date
  const tz = data.timezone
  const day = localDay(data.date, tz)
  const change = nextClockChange(tz, day.start)

  const describe = (t: Target) => {
    const who = data.crew.find((c) => c.id === t.techId)?.name ?? ''
    const end = t.start + t.job.durationMinutes * MIN
    return `${who}, ${timeLabel(t.start, tz)} to ${timeLabel(end, tz)}. ${isBusy(data.booked, t) ? 'Busy.' : 'Free.'}`
  }

  const drop = async (t: Target | null) => {
    setTarget(null)
    if (!t) return
    if (t.job.techId === t.techId && t.job.startsAt && Date.parse(t.job.startsAt) === t.start) return
    setSaving(t)
    const result = await act('job.book', {
      id: t.job.id,
      techId: t.techId,
      startsAt: new Date(t.start).toISOString(),
      version: t.job.version,
    })
    setSaving(null)
    if (result) {
      const who = data.crew.find((c) => c.id === t.techId)?.name ?? ''
      say(`Job ${t.job.number} is booked: ${who}, ${timeLabel(t.start, tz)}.`)
    }
  }

  const takeOff = async (job: JobCard) => {
    setTarget(null)
    if (job.techId) await act('job.unbook', { id: job.id, version: job.version }, `Job ${job.number} is off the board.`)
  }

  return (
    <div className="board-page" aria-busy={loading || !settled}>
      <div className="bar">
        <h1>
          {dateLabel(date, today)}
          {date === today && <em>Today</em>}
        </h1>
        <div className="bar-tools">
          <div className="steps">
            <button type="button" onClick={() => setDate(addDays(date, -1))}>
              Day before
            </button>
            <button type="button" disabled={date === today} onClick={() => setDate(today)}>
              Today
            </button>
            <button type="button" onClick={() => setDate(addDays(date, 1))}>
              Day after
            </button>
          </div>
          <label className="check">
            <input type="checkbox" checked={fullDay} onChange={(e) => setFullDay(e.target.checked)} />
            All 24 hours
          </label>
          {change && (
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setDate(change)
                setFullDay(true)
              }}
            >
              Next clock change
            </button>
          )}
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            New job
          </button>
        </div>
      </div>

      {error && !settled && (
        <p className="clock-note" role="alert">
          This day did not load. {error} The board below still shows {dateLabel(data.date, today)}.
        </p>
      )}
      {day.clockChange !== 'none' && (
        <p className="clock-note">
          {day.clockChange === 'forward'
            ? `Clocks go forward on this date, so the day has ${day.hours} hours. The skipped hour is not on the board, so nobody can be booked into it.`
            : `Clocks go back on this date, so the day has ${day.hours} hours. One hour happens twice and shows twice, with its zone.`}
        </p>
      )}

      <BoardGrid
        board={data}
        day={day}
        fullDay={fullDay}
        target={target}
        saving={saving}
        lane={lane}
        canEdit={settled && me.role !== 'technician'}
        onLane={setLane}
        onTarget={(t, spoken) => {
          setTarget(t)
          if (spoken && t) setHeard(describe(t))
        }}
        onDrop={(t) => void drop(t)}
        onTakeOff={(job) => void takeOff(job)}
        onOpen={setOpenJob}
      />
      <p className="sr" aria-live="assertive">
        {target ? heard : ''}
      </p>
      <p className="hint" id="board-hint">
        Drag a job to a person and time. By keyboard: focus a job, press Space, move it with the arrow keys, press Enter to
        save or Escape to stop. Press Enter on a job to open it.
      </p>
      {openJob && <JobDialog id={openJob} timezone={tz} crew={data.crew} day={date} onClose={() => setOpenJob(null)} />}
      {adding && <NewJobDialog onClose={() => setAdding(false)} />}
    </div>
  )
}

interface GridProps {
  board: Board
  day: Day
  fullDay: boolean
  target: Target | null
  saving: Target | null
  lane: number
  canEdit: boolean
  onLane(index: number): void
  onTarget(target: Target | null, spoken?: boolean): void
  onDrop(target: Target | null): void
  onTakeOff(job: JobCard): void
  onOpen(id: string): void
}

export function BoardGrid(props: GridProps) {
  const { board, day, fullDay, target, saving, lane, canEdit, onLane, onTarget, onDrop, onTakeOff, onOpen } = props
  const tz = board.timezone
  const { from, to } = useMemo(() => visibleRange(day, board.booked, tz, fullDay), [day, board.booked, tz, fullDay])
  const lanes = useRef(new Map<string, HTMLDivElement>())
  const tray = useRef<HTMLElement>(null)
  const drag = useRef<{ job: JobCard; x: number; y: number; grab: number; moved: boolean; off: boolean; last: Target | null } | null>(null)
  const justDragged = useRef(false)
  const [ghost, setGhost] = useState<{ x: number; y: number; job: JobCard } | null>(null)
  const [now, setNow] = useState<number | null>(null)

  useEffect(() => {
    const tick = () => setNow(Date.now())
    tick()
    const timer = setInterval(tick, 30_000)
    return () => clearInterval(timer)
  }, [])

  const y = (t: number) => ((t - from) / MIN) * PX
  const clamp = (start: number, job: JobCard) => Math.min(Math.max(start, from), Math.max(from, day.end - job.durationMinutes * MIN))
  const hours: number[] = []
  for (let t = from; t < to; t += 30 * MIN) if (toWall(t, tz).minute === 0) hours.push(t)

  const canMove = (job: JobCard) => canEdit && job.status === 'open' && !saving

  // Pointer: a press only becomes a drag after 6 pixels, so a click still opens the job.
  const pointerDown = (event: PointerEvent, job: JobCard) => {
    if (event.button !== 0 || event.pointerType === 'touch' || !canMove(job)) return
    const box = event.currentTarget.getBoundingClientRect()
    drag.current = { job, x: event.clientX, y: event.clientY, grab: job.techId ? event.clientY - box.top : 14, moved: false, off: false, last: null }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const pointerMove = (event: PointerEvent) => {
    const d = drag.current
    if (!d) return
    if (!d.moved && Math.hypot(event.clientX - d.x, event.clientY - d.y) < 6) return
    d.moved = true
    setGhost({ x: event.clientX, y: event.clientY, job: d.job })
    for (const [techId, element] of lanes.current) {
      const box = element.getBoundingClientRect()
      if (event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top - 24 && event.clientY <= box.bottom) {
        const minutes = Math.round((event.clientY - d.grab - box.top) / PX / SNAP) * SNAP
        d.off = false
        d.last = { job: d.job, techId, start: clamp(from + minutes * MIN, d.job) }
        onTarget(d.last)
        return
      }
    }
    const box = tray.current?.getBoundingClientRect()
    d.off = Boolean(box && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom)
    d.last = null
    onTarget(null)
  }
  const pointerUp = (job: JobCard) => {
    const d = drag.current
    drag.current = null
    setGhost(null)
    if (!d?.moved) return
    // The browser still sends a click after a drag. That click must not open the job.
    justDragged.current = true
    setTimeout(() => (justDragged.current = false), 0)
    if (d.off) onTakeOff(job)
    else onDrop(d.last)
  }

  const keyDown = (event: KeyboardEvent, job: JobCard) => {
    const carrying = target?.job.id === job.id
    if (!carrying) {
      if (event.key !== ' ' || !canMove(job)) return
      event.preventDefault()
      const start = job.startsAt ? Date.parse(job.startsAt) : Math.max(from, Math.ceil((now ?? from) / (SNAP * MIN)) * SNAP * MIN)
      const techId = job.techId ?? board.crew[0]?.id
      if (techId) onTarget({ job, techId, start: clamp(start < to ? start : from, job) }, true)
      return
    }
    const index = board.crew.findIndex((c) => c.id === target.techId)
    const move = (step: number, minutes: number) => {
      const next = Math.min(Math.max(index + step, 0), board.crew.length - 1)
      const techId = board.crew[next]?.id ?? target.techId
      onLane(next)
      onTarget({ job, techId, start: clamp(target.start + minutes * MIN, job) }, true)
    }
    const keys: Record<string, () => void> = {
      ArrowLeft: () => move(-1, 0),
      ArrowRight: () => move(1, 0),
      ArrowUp: () => move(0, -SNAP),
      ArrowDown: () => move(0, SNAP),
      Enter: () => onDrop(target),
      ' ': () => onDrop(target),
      Escape: () => onTarget(null),
    }
    const run = keys[event.key]
    if (run) {
      event.preventDefault()
      event.stopPropagation()
      run()
    }
  }

  const card = (job: JobCard, style?: CSSProperties) => (
    <button
      key={job.id}
      type="button"
      className={`card ${job.status}${style && job.durationMinutes < 75 ? ' short' : ''}${target?.job.id === job.id ? ' lifted' : ''}${saving?.job.id === job.id ? ' saving' : ''}`}
      style={style}
      data-job={job.number}
      aria-label={cardLabel(job, tz, board.crew)}
      aria-describedby={canMove(job) ? 'board-hint' : undefined}
      onClick={() => !justDragged.current && target?.job.id !== job.id && onOpen(job.id)}
      onKeyDown={(e) => keyDown(e, job)}
      onKeyUp={(e) => e.key === ' ' && e.preventDefault()}
      onBlur={() => !drag.current && target?.job.id === job.id && onTarget(null)}
      onPointerDown={(e) => pointerDown(e, job)}
      onPointerMove={pointerMove}
      onPointerUp={() => pointerUp(job)}
      onPointerCancel={() => {
        drag.current = null
        setGhost(null)
        onTarget(null)
      }}
    >
      <CardBody job={job} tz={tz} />
    </button>
  )

  const preview = target ?? saving
  return (
    <div className="board">
      <section className="tray" ref={tray} aria-label="Waiting for a slot">
        <h2>
          Waiting for a slot <b>{board.waiting.length}</b>
        </h2>
        <div className="tray-list">
          {board.waiting.map((job) => card(job))}
          {board.waiting.length === 0 && <p>Nothing is waiting. Drag a job here to take it off the board.</p>}
        </div>
      </section>

      <div className="wall">
        <div className="lane-tabs" role="group" aria-label="Show one person">
          {board.crew.map((person, i) => (
            <button key={person.id} type="button" aria-pressed={i === lane} onClick={() => onLane(i)}>
              {person.name.split(' ')[0]}
            </button>
          ))}
        </div>
        <div className="heads">
          <span />
          {board.crew.map((person, i) => (
            <h2 key={person.id} data-on={i === lane}>
              {person.name}
              <small>{loadLabel(board.booked, person)}</small>
            </h2>
          ))}
        </div>
        <div className="lanes" style={{ height: y(to), '--half': `${30 * PX}px`, '--offset': `${y(hours[0] ?? from)}px` } as CSSProperties}>
          <div className="hours" aria-hidden="true">
            {hours.map((t) => (
              <span key={t} style={{ top: y(t) }}>
                {timeLabel(t, tz).replace(':00', '')}
                {day.clockChange !== 'none' && <i>{zoneLabel(t, tz)}</i>}
              </span>
            ))}
          </div>
          {board.crew.map((person, i) => (
            <div
              key={person.id}
              className="lane"
              data-on={i === lane}
              data-tech={person.name}
              ref={(element) => {
                if (element) lanes.current.set(person.id, element)
                else lanes.current.delete(person.id)
              }}
            >
              {board.booked
                .filter((job) => job.techId === person.id && Date.parse(job.startsAt ?? '') < to)
                .map((job) => {
                  const start = Math.max(Date.parse(job.startsAt ?? ''), from)
                  const end = Math.min(Date.parse(job.endsAt ?? ''), to)
                  return card(job, { top: y(start), height: Math.max(((end - start) / MIN) * PX - 3, 24) })
                })}
              {preview?.techId === person.id && (
                <div
                  className={`preview${isBusy(board.booked, preview) ? ' busy' : ''}`}
                  style={{ top: y(preview.start), height: preview.job.durationMinutes * PX - 3 }}
                >
                  <b>
                    {timeLabel(preview.start, tz)} to {timeLabel(preview.start + preview.job.durationMinutes * MIN, tz)}
                  </b>
                  <span>{saving ? 'Saving' : isBusy(board.booked, preview) ? 'Already booked' : preview.job.title}</span>
                </div>
              )}
            </div>
          ))}
          {now !== null && now > from && now < to && <div className="now" style={{ top: y(now) }} aria-hidden="true" />}
        </div>
      </div>
      {ghost && (
        <div className="ghost" style={{ left: ghost.x, top: ghost.y }} aria-hidden="true">
          {ghost.job.number} {ghost.job.title}
        </div>
      )}
    </div>
  )
}

function CardBody({ job, tz }: { job: JobCard; tz: string }) {
  return (
    <>
      <span className="card-top">
        <b>{job.startsAt ? timeLabel(Date.parse(job.startsAt), tz) : durationLabel(job.durationMinutes)}</b>
        <span>{job.number}</span>
        {job.urgent && <strong>Urgent</strong>}
        {job.openTickets > 0 && (
          <em>
            {job.openTickets} ticket{job.openTickets > 1 ? 's' : ''}
          </em>
        )}
      </span>
      <span className="card-title">{job.title}</span>
      <span className="card-who">
        {job.status !== 'open' && `${statusText(job)}. `}
        {job.customerName}
      </span>
    </>
  )
}

function cardLabel(job: JobCard, tz: string, crew: CrewMember[]): string {
  const when = job.startsAt
    ? `${crew.find((c) => c.id === job.techId)?.name ?? 'Booked'}, ${timeLabel(Date.parse(job.startsAt), tz)}`
    : 'Not booked'
  return `Job ${job.number}, ${job.title}, ${job.customerName}. ${when}, ${durationLabel(job.durationMinutes)}.${job.urgent ? ' Urgent.' : ''}${job.techId ? ` ${statusText(job)}.` : ''}`
}

function loadLabel(booked: JobCard[], person: CrewMember): string {
  const minutes = booked.filter((j) => j.techId === person.id).reduce((sum, j) => sum + j.durationMinutes, 0)
  return minutes ? `${durationLabel(minutes)} booked` : 'Free all day'
}
