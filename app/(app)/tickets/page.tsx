import { today } from '../../../src/domain/time.ts'
import { load, loadMe } from '../../../src/server/page.ts'
import { TicketsView } from '../../../src/ui/views.tsx'

export default async function Page() {
  const [me, initial] = await Promise.all([loadMe(), load('ticket.list', {})])
  return <TicketsView initial={initial} today={today(me.timezone)} />
}
