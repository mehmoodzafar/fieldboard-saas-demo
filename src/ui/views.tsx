'use client'
import { useState, type FormEvent } from 'react'
import { addDays, dateLabel, dateTimeLabel, durationLabel, timeLabel } from '../domain/time.ts'
import type { Billing, Board, Crew, JobCard, TicketRow } from '../domain/types.ts'
import { field, useAction, useApp, useOp } from './client.tsx'
import { JobDialog, NextStep, statusText } from './job-dialog.tsx'
import { NewJobDialog } from './new-job.tsx'

const money = (cents: number) => (cents === 0 ? 'Free' : `$${cents / 100} a month`)

export function MyDayView({ initial, today }: { initial?: Board; today: string }) {
  const { me } = useApp()
  const [date, setDate] = useState(initial?.date ?? today)
  const { data, error } = useOp('board.get', { date }, initial)
  const [open, setOpen] = useState<string | null>(null)
  return (
    <div className="page">
      <div className="bar">
        <h1>
          {dateLabel(date, today)}
          {date === today && <em>Today</em>}
        </h1>
        <div className="steps">
          <button type="button" onClick={() => setDate(addDays(date, -1))}>
            Day before
          </button>
          <button type="button" onClick={() => setDate(addDays(date, 1))}>
            Day after
          </button>
        </div>
      </div>
      {error && <p className="empty">{error}</p>}
      {data?.booked.length === 0 && <p className="empty">Nothing booked for you on this day.</p>}
      <ol className="day">
        {data?.booked.map((job) => (
          <li key={job.id} className={job.status}>
            <p className="day-time">
              {job.startsAt && timeLabel(Date.parse(job.startsAt), me.timezone)}
              <small>{durationLabel(job.durationMinutes)}</small>
            </p>
            <div>
              <h2>{job.title}</h2>
              <p>
                {job.customerName}, {job.address}
              </p>
              <div className="row">
                <NextStep job={job} />
                <button type="button" onClick={() => setOpen(job.id)}>
                  {job.openTickets ? `Details and ${job.openTickets} ticket${job.openTickets > 1 ? 's' : ''}` : 'Details'}
                </button>
                <span className={`state ${job.status}`}>{statusText(job)}</span>
              </div>
            </div>
          </li>
        ))}
      </ol>
      {open && <JobDialog id={open} timezone={me.timezone} crew={data?.crew ?? []} day={date} onClose={() => setOpen(null)} />}
    </div>
  )
}

export function JobsView({ initial, today }: { initial?: JobCard[]; today: string }) {
  const { me } = useApp()
  const [search, setSearch] = useState('')
  const { data } = useOp('job.list', { search }, search === '' ? initial : undefined)
  const { data: crew } = useOp('board.get', { date: today })
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const nameOf = (id: string | null) => crew?.crew.find((c) => c.id === id)?.name ?? ''
  return (
    <div className="page">
      <div className="bar">
        <h1>Jobs</h1>
        <div className="bar-tools">
          <label className="search">
            <span className="sr">Search jobs</span>
            <input type="search" placeholder="Search by job, customer or number" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            New job
          </button>
        </div>
      </div>
      <ul className="list">
        {data?.map((job) => (
          <li key={job.id}>
            <button type="button" className="line" onClick={() => setOpen(job.id)}>
              <b className="num">{job.number}</b>
              <span className="grow">
                {job.title}
                <small>{job.customerName}</small>
              </span>
              <span className="when">
                {job.startsAt ? dateTimeLabel(job.startsAt, me.timezone) : 'Not booked'}
                <small>{nameOf(job.techId)}</small>
              </span>
              <span className={`state ${job.status}`}>{statusText(job)}</span>
            </button>
          </li>
        ))}
      </ul>
      {data?.length === 0 && <p className="empty">No job matches "{search}".</p>}
      {open && <JobDialog id={open} timezone={me.timezone} crew={crew?.crew ?? []} day={today} onClose={() => setOpen(null)} />}
      {adding && <NewJobDialog onClose={() => setAdding(false)} />}
    </div>
  )
}

export function TicketsView({ initial, today }: { initial?: TicketRow[]; today: string }) {
  const { me } = useApp()
  const { data } = useOp('ticket.list', {}, initial)
  const { data: crew } = useOp('board.get', { date: today })
  const [open, setOpen] = useState<string | null>(null)
  const label = { open: 'Open', waiting: 'Waiting', closed: 'Closed' }
  return (
    <div className="page">
      <div className="bar">
        <h1>Tickets</h1>
        <p>Every ticket belongs to a job. Open one to see the job, its slot and the whole thread together.</p>
      </div>
      <ul className="list">
        {data?.map((t) => (
          <li key={t.id}>
            <button type="button" className="line" onClick={() => setOpen(t.jobId)}>
              <b className="num">{t.jobNumber}</b>
              <span className="grow">
                {t.subject}
                <small>
                  {t.jobTitle}, {t.customerName}
                </small>
              </span>
              <span className="when quote">
                {t.lastMessage}
                <small>{t.messages === 1 ? '1 message' : `${t.messages} messages`}</small>
              </span>
              <span className={`state t-${t.status}`}>{label[t.status]}</span>
            </button>
          </li>
        ))}
      </ul>
      {data?.length === 0 && <p className="empty">No tickets. Open a job to add one.</p>}
      {open && <JobDialog id={open} timezone={me.timezone} crew={crew?.crew ?? []} day={today} onClose={() => setOpen(null)} />}
    </div>
  )
}

export function CrewView({ initial }: { initial?: Crew }) {
  const { me, mode } = useApp()
  const { act, busy } = useAction()
  const { data } = useOp('crew.list', {}, initial)
  const [link, setLink] = useState<{ email: string; path: string } | null>(null)
  const owner = me.role === 'owner'
  const invite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const email = field(fields, 'email')
    const result = await act('crew.invite', { email, role: fields.get('role') as 'dispatcher' | 'technician' })
    if (!result) return
    setLink({ email, path: result.path })
    form.reset()
  }
  return (
    <div className="page">
      <div className="bar">
        <h1>Crew</h1>
        {data?.usage && (
          <p>
            {data.usage.members} of {data.usage.maxMembers} places used on your plan.
          </p>
        )}
      </div>
      <ul className="list">
        {data?.members.map((m) => (
          <li key={m.id} className="line">
            <span className="grow">
              {m.name}
              <small>{m.email}</small>
            </span>
            <span className="when cap">{m.role}</span>
            {owner && m.role !== 'owner' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act('crew.setActive', { userId: m.id, active: !m.active }, m.active ? `${m.name} can no longer sign in.` : `${m.name} is back.`)
                }
              >
                {m.active ? 'Remove access' : 'Give access back'}
              </button>
            ) : (
              <span className="state">{m.active ? 'Active' : 'No access'}</span>
            )}
          </li>
        ))}
        {data?.invites.map((i) => (
          <li key={i.id} className="line">
            <span className="grow">
              {i.email}
              <small>Invited, open until {dateTimeLabel(i.expiresAt, me.timezone)}</small>
            </span>
            <span className="when cap">{i.role}</span>
            <button type="button" disabled={busy} onClick={() => void act('crew.revokeInvite', { id: i.id }, 'The invite is cancelled.')}>
              Cancel invite
            </button>
          </li>
        ))}
      </ul>
      {owner && (
        <section className="narrow">
          <h2>Invite someone</h2>
          <form className="place" onSubmit={(e) => void invite(e)}>
            <label>
              Email
              <input name="email" type="email" required maxLength={254} />
            </label>
            <label>
              Role
              <select name="role" defaultValue="technician">
                <option value="technician">Technician</option>
                <option value="dispatcher">Dispatcher</option>
              </select>
            </label>
            <button type="submit" className="primary" disabled={busy}>
              Make an invite link
            </button>
          </form>
          {link && (
            <p className="notes" role="status">
              Send this link to {link.email}. It works once, for 7 days, and is shown only now. No email is sent.
              {mode === 'browser' && ' In this in-browser demo there is no server to open it on.'}
              <code>{mode === 'browser' ? link.path : new URL(link.path, location.origin).href}</code>
            </p>
          )}
        </section>
      )}
    </div>
  )
}

const EVENT_TEXT: Record<string, string> = {
  'checkout.session.completed': 'Checkout finished',
  'customer.subscription.created': 'Subscription started',
  'customer.subscription.updated': 'Subscription changed',
  'customer.subscription.deleted': 'Subscription ended',
  'invoice.paid': 'Invoice paid',
  'invoice.payment_failed': 'Payment failed',
}

export function BillingView({ initial }: { initial?: Billing }) {
  const { me, open } = useApp()
  const { act, busy } = useAction()
  const { data, error } = useOp('billing.get', {}, initial)
  if (!data) return <p className="empty">{error ?? 'Loading billing'}</p>
  const { subscription: sub, usage, plans } = data
  const plan = plans.find((p) => p.id === usage.planId)
  const running = sub.hasSubscription && !['canceled', 'incomplete_expired', 'none'].includes(sub.status)
  const change = async (planId: string) => {
    const result = await act('billing.change', { planId })
    if (result?.url) open(result.url)
  }
  const portal = async () => {
    const result = await act('billing.portal', {})
    if (result) open(result.url)
  }
  return (
    <div className="page">
      {data.gateway === 'simulated' && (
        <p className="sim-note">
          No real Stripe account is connected. Checkout is a stand-in page on this site, and its events are signed and checked
          with the official stripe package.
        </p>
      )}
      <h1 className="statement">
        You are on {plan?.name}.{' '}
        {sub.status === 'past_due' && <span className="bad">The last payment failed.</span>}
        {sub.status === 'canceled' && 'Your paid plan has ended.'}
        {sub.status === 'active' && sub.currentPeriodEnd && `It renews ${dateTimeLabel(sub.currentPeriodEnd, me.timezone).split(', ')[0]}.`}
      </h1>
      <div className="meters">
        <Meter label="People, with open invites" used={usage.members} max={usage.maxMembers} />
        <Meter label="New jobs this month" used={usage.jobs} max={usage.maxJobs} />
      </div>
      <table className="plans">
        <caption className="sr">Plans</caption>
        <thead>
          <tr>
            <th scope="col">Plan</th>
            <th scope="col">Price</th>
            <th scope="col">People</th>
            <th scope="col">Jobs a month</th>
            <th scope="col">
              <span className="sr">Choose</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {plans.map((p) => (
            <tr key={p.id} data-current={p.id === usage.planId}>
              <th scope="row">{p.name}</th>
              <td>{money(p.priceCents)}</td>
              <td>{p.maxMembers}</td>
              <td>{p.maxJobsPerMonth}</td>
              <td>
                {p.id === usage.planId ? (
                  'Your plan'
                ) : p.priceCents > 0 ? (
                  <button type="button" className="primary" disabled={busy} onClick={() => void change(p.id)}>
                    {running ? `Switch to ${p.name}` : `Choose ${p.name}`}
                  </button>
                ) : (
                  'After you cancel'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {running && (
        <button type="button" disabled={busy} onClick={() => void portal()}>
          Payment details, or cancel
        </button>
      )}
      <h2>What Stripe told us</h2>
      {data.events.length === 0 && <p>No events yet. Change the plan and they appear here.</p>}
      <ul className="events">
        {data.events.map((e) => (
          <li key={e.id}>
            <time dateTime={e.receivedAt}>{dateTimeLabel(e.receivedAt, me.timezone)}</time>
            <span>{EVENT_TEXT[e.type] ?? e.type}</span>
            <code>{e.type}</code>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Meter({ label, used, max }: { label: string; used: number; max: number }) {
  return (
    <div>
      <span>{label}</span>
      <b>
        {used} of {max}
      </b>
      <meter min={0} max={max} value={Math.min(used, max)} high={max * 0.9} optimum={0} aria-label={label} />
    </div>
  )
}

export function SimulatedStripeView({ checkout }: { checkout: string | null }) {
  const { open } = useApp()
  const { act, busy } = useAction()
  return (
    <div className="page narrow sim">
      <p className="sim-note">This page stands in for Stripe. No card is asked for and no money moves.</p>
      {checkout ? <Checkout id={checkout} /> : (
        <>
          <h1>Billing portal, simulated</h1>
          <p>Each button changes the subscription in the stand-in account and sends the signed events Stripe would send.</p>
          <div className="stack">
            <button
              type="button"
              disabled={busy}
              onClick={() => void act('sim.portal', { action: 'fail_payment' }, 'The payment failed.').then((ok) => ok && open('/billing'))}
            >
              Make the next payment fail
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act('sim.portal', { action: 'pay' }, 'The invoice is paid.').then((ok) => ok && open('/billing'))}
            >
              Pay the open invoice
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act('sim.portal', { action: 'cancel' }, 'The subscription is cancelled.').then((ok) => ok && open('/billing'))}
            >
              Cancel the subscription now
            </button>
            <button type="button" className="quiet" onClick={() => open('/billing')}>
              Back to billing
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function Checkout({ id }: { id: string }) {
  const { open } = useApp()
  const { act, busy } = useAction()
  const { data, error } = useOp('sim.checkout', { id })
  if (data === undefined) return <p>{error ?? 'Loading'}</p>
  if (data === null) {
    return (
      <>
        <h1>This checkout is finished</h1>
        <button type="button" onClick={() => open('/billing')}>
          Back to billing
        </button>
      </>
    )
  }
  return (
    <>
      <h1>{data.plan} plan</h1>
      <p className="price">{money(data.priceCents)}</p>
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void act('sim.pay', { id }, `You are on the ${data.plan} plan.`).then((ok) => ok && open('/billing'))}
        >
          Pay with pretend money
        </button>
        <button type="button" className="quiet" onClick={() => open('/billing')}>
          Go back without paying
        </button>
      </div>
    </>
  )
}
