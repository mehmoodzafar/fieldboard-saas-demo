'use client'
import { useMemo, useState, type FormEvent } from 'react'
import { dateTimeLabel, daySlots, durationLabel, localDay, timeLabel, toWall, zoneLabel } from '../domain/time.ts'
import type { CrewMember, JobDetail, JobStatus, Ticket, TicketStatus } from '../domain/types.ts'
import { field, useAction, useApp, useOp } from './client.tsx'
import { Dialog } from './dialog.tsx'

const NEXT: Partial<Record<JobStatus, { to: JobStatus; own: string; other: string }>> = {
  open: { to: 'en_route', own: 'On my way', other: 'Set to on the way' },
  en_route: { to: 'in_progress', own: 'Start the job', other: 'Set to started' },
  in_progress: { to: 'done', own: 'Mark as done', other: 'Set to done' },
}
const STATUS: Record<JobStatus, string> = {
  open: 'Open',
  en_route: 'On the way',
  in_progress: 'Started',
  done: 'Done',
  cancelled: 'Cancelled',
}
export const statusText = (job: { status: JobStatus; techId: string | null }) =>
  job.status === 'open' ? (job.techId ? 'Booked' : 'Waiting') : STATUS[job.status]
export const LENGTHS = [30, 45, 60, 90, 120, 150, 180, 240, 360, 480]

export function NextStep({ job }: { job: { id: string; number: number; status: JobStatus; techId: string | null } }) {
  const { me } = useApp()
  const { act, busy } = useAction()
  const own = me.role === 'technician'
  const next = NEXT[job.status]
  if (!next || !job.techId) return null
  return (
    <button
      type="button"
      className={own ? 'primary' : undefined}
      disabled={busy}
      onClick={() => void act('job.status', { id: job.id, status: next.to }, `Job ${job.number}: ${STATUS[next.to].toLowerCase()}.`)}
    >
      {own ? next.own : next.other}
    </button>
  )
}

interface Props {
  id: string
  timezone: string
  day: string
  crew: CrewMember[]
  onClose(): void
}

export function JobDialog({ id, timezone, crew, day, onClose }: Props) {
  const { data: job, error } = useOp('job.get', { id })
  return (
    <Dialog title={job ? `Job ${job.number}` : 'Job'} onClose={onClose}>
      {job ? <JobBody job={job} timezone={timezone} crew={crew} day={day} /> : <p className="empty">{error ?? 'Loading'}</p>}
    </Dialog>
  )
}

function JobBody({ job, timezone, crew, day }: { job: JobDetail; timezone: string; crew: CrewMember[]; day: string }) {
  const { me } = useApp()
  const { act, busy } = useAction()
  const staff = me.role !== 'technician'
  return (
    <>
      <p className="eyebrow">
        Job {job.number} <span className={`state ${job.status}`}>{statusText(job)}</span>
        {job.urgent && <span className="state urgent">Urgent</span>}
      </p>
      <h2>{job.title}</h2>
      <p className="where">
        <b>{job.customerName}</b>
        <br />
        {job.address}
        <br />
        {job.phone}
      </p>
      {job.notes && <p className="notes">{job.notes}</p>}

      <h3>Schedule</h3>
      <p>
        {job.startsAt && job.endsAt
          ? `${job.techName ?? ''}, ${dateTimeLabel(job.startsAt, timezone)} to ${timeLabel(Date.parse(job.endsAt), timezone)}`
          : `Not booked yet. Needs ${durationLabel(job.durationMinutes)}.`}
      </p>
      {staff && job.status === 'open' && (
        <PlaceForm key={job.version} job={job} timezone={timezone} crew={crew} day={day} />
      )}
      <div className="row">
        <NextStep job={job} />
        {staff && job.status === 'open' && job.techId && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act('job.unbook', { id: job.id, version: job.version }, `Job ${job.number} is off the board.`)}
          >
            Take off the board
          </button>
        )}
        {staff && (job.status === 'open' || job.status === 'en_route') && (
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => void act('job.status', { id: job.id, status: 'cancelled' }, `Job ${job.number} is cancelled.`)}
          >
            Cancel the job
          </button>
        )}
        {staff && (job.status === 'done' || job.status === 'cancelled') && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act('job.status', { id: job.id, status: 'open' }, `Job ${job.number} is open again.`)}
          >
            Open it again
          </button>
        )}
      </div>

      <h3>Tickets</h3>
      {job.tickets.length === 0 && <p>No tickets on this job.</p>}
      {job.tickets.map((ticket) => (
        <TicketThread key={ticket.id} ticket={ticket} timezone={timezone} />
      ))}
      <NewTicket jobId={job.id} />
    </>
  )
}

/** The form way to book. Works on a phone, with a keyboard and with a screen reader. */
function PlaceForm({ job, timezone, crew, day }: { job: JobDetail; timezone: string; crew: CrewMember[]; day: string }) {
  const { act, busy } = useAction()
  const [date, setDate] = useState(job.startsAt ? toWall(Date.parse(job.startsAt), timezone).date : day)
  const [techId, setTechId] = useState(job.techId ?? crew[0]?.id ?? '')
  const local = useMemo(() => localDay(date, timezone), [date, timezone])
  // Built from real instants: a skipped hour is missing, a repeated hour is listed twice.
  const slots = useMemo(() => daySlots(local, 15), [local])
  const nine = slots.find((t) => toWall(t, timezone).hour >= 9) ?? local.start
  const [start, setStart] = useState(job.startsAt ? Date.parse(job.startsAt) : nine)
  const chosen = slots.includes(start) ? start : nine
  return (
    <form
      className="place"
      onSubmit={(event) => {
        event.preventDefault()
        void act(
          'job.book',
          { id: job.id, techId, startsAt: new Date(chosen).toISOString(), version: job.version },
          `Job ${job.number} is booked.`,
        )
      }}
    >
      <label>
        Person
        <select value={techId} onChange={(e) => setTechId(e.target.value)}>
          {crew.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Date
        <input type="date" required value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
      </label>
      <label>
        Start
        <select value={chosen} onChange={(e) => setStart(Number(e.target.value))}>
          {slots.map((t) => (
            <option key={t} value={t}>
              {timeLabel(t, timezone)}
              {local.clockChange !== 'none' ? ` ${zoneLabel(t, timezone)}` : ''}
            </option>
          ))}
        </select>
      </label>
      <label>
        Length
        <select
          value={job.durationMinutes}
          disabled={busy}
          onChange={(e) =>
            void act('job.length', { id: job.id, durationMinutes: Number(e.target.value) }, `Job ${job.number} has a new length.`)
          }
        >
          {[...new Set([...LENGTHS, job.durationMinutes])]
            .sort((a, b) => a - b)
            .map((m) => (
              <option key={m} value={m}>
                {durationLabel(m)}
              </option>
            ))}
        </select>
      </label>
      <button type="submit" className="primary" disabled={busy || !techId}>
        {job.techId ? 'Move the job' : 'Book the job'}
      </button>
    </form>
  )
}

const TICKET_STATUS: Record<TicketStatus, string> = { open: 'Open', waiting: 'Waiting', closed: 'Closed' }

function TicketThread({ ticket, timezone }: { ticket: Ticket; timezone: string }) {
  const { act, busy } = useAction()
  const [body, setBody] = useState('')
  const reply = async (event: FormEvent) => {
    event.preventDefault()
    if (await act('ticket.reply', { id: ticket.id, body }, 'Reply added.')) setBody('')
  }
  return (
    <article className="thread">
      <header>
        <h4>{ticket.subject}</h4>
        <label className="inline">
          <span className="sr">Status of {ticket.subject}</span>
          <select
            value={ticket.status}
            disabled={busy}
            onChange={(e) => void act('ticket.status', { id: ticket.id, status: e.target.value as TicketStatus }, 'Ticket updated.')}
          >
            {Object.entries(TICKET_STATUS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </header>
      <ol>
        {ticket.messages.map((m) => (
          <li key={m.id}>
            <b>{m.author}</b> <time dateTime={m.createdAt}>{dateTimeLabel(m.createdAt, timezone)}</time>
            <p>{m.body}</p>
          </li>
        ))}
      </ol>
      <form onSubmit={(e) => void reply(e)} className="reply">
        <label>
          <span className="sr">Reply to {ticket.subject}</span>
          <input value={body} required maxLength={4000} placeholder="Write a reply" onChange={(e) => setBody(e.target.value)} />
        </label>
        <button type="submit" disabled={busy}>
          Reply
        </button>
      </form>
    </article>
  )
}

function NewTicket({ jobId }: { jobId: string }) {
  const { act, busy } = useAction()
  const [open, setOpen] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const saved = await act(
      'ticket.create',
      { jobId, subject: field(form, 'subject'), body: field(form, 'body') },
      'Ticket opened.',
    )
    if (saved) setOpen(false)
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Open a ticket
      </button>
    )
  }
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <label>
        Subject
        <input name="subject" required maxLength={140} autoFocus />
      </label>
      <label>
        What happened
        <textarea name="body" required maxLength={4000} rows={3} />
      </label>
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>
          Save the ticket
        </button>
        <button type="button" className="quiet" onClick={() => setOpen(false)}>
          Never mind
        </button>
      </div>
    </form>
  )
}
