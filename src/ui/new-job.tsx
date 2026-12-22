'use client'
import { useState, type FormEvent } from 'react'
import { durationLabel } from '../domain/time.ts'
import { field, useAction, useOp } from './client.tsx'
import { Dialog } from './dialog.tsx'
import { LENGTHS } from './job-dialog.tsx'

export function NewJobDialog({ onClose }: { onClose(): void }) {
  const { act, busy } = useAction()
  const { data: customers } = useOp('customer.list', {})
  const [customerId, setCustomerId] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: string) => field(form, name)
    const saved = await act('job.create', {
      title: value('title'),
      notes: value('notes'),
      durationMinutes: Number(value('length')),
      urgent: form.has('urgent'),
      ...(customerId === 'new'
        ? { customer: { name: value('customer'), phone: value('phone'), address: value('address') } }
        : { customerId }),
    }, 'The job is waiting for a slot.')
    if (saved) onClose()
  }
  return (
    <Dialog title="New job" onClose={onClose}>
      <h2>New job</h2>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        <label>
          What needs doing
          <input name="title" required maxLength={120} autoFocus />
        </label>
        <label>
          Customer
          <select required value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
            <option value="" disabled>
              Choose
            </option>
            {customers?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value="new">Add a new customer</option>
          </select>
        </label>
        {customerId === 'new' && (
          <fieldset>
            <legend>New customer</legend>
            <label>
              Name
              <input name="customer" required maxLength={80} />
            </label>
            <label>
              Phone
              <input name="phone" maxLength={40} type="tel" />
            </label>
            <label>
              Address
              <input name="address" maxLength={200} />
            </label>
          </fieldset>
        )}
        <label>
          How long
          <select name="length" defaultValue={60}>
            {LENGTHS.map((m) => (
              <option key={m} value={m}>
                {durationLabel(m)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Notes for the crew
          <textarea name="notes" rows={3} maxLength={2000} />
        </label>
        <label className="check">
          <input type="checkbox" name="urgent" /> Urgent
        </label>
        <button type="submit" className="primary" disabled={busy}>
          Add the job
        </button>
      </form>
    </Dialog>
  )
}
