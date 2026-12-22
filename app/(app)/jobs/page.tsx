import { today } from '../../../src/domain/time.ts'
import { load, loadMe } from '../../../src/server/page.ts'
import { JobsView } from '../../../src/ui/views.tsx'

export default async function Page() {
  const [me, initial] = await Promise.all([loadMe(), load('job.list', {})])
  return <JobsView initial={initial} today={today(me.timezone)} />
}
