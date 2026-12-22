import Link from 'next/link'
import { redirect } from 'next/navigation'
import { currentSession } from '../src/server/http.ts'
import { runtime } from '../src/server/runtime.ts'
import { DemoButtons } from './auth-forms.tsx'
import { Door } from './door.tsx'
import { FrontBoard } from './front-board.tsx'

export default async function HomePage() {
  if (await currentSession()) redirect('/board')
  const { demo } = await runtime()
  return (
    <Door title="The job, its slot and its tickets, on one board." aside={<FrontBoard />}>
      <p>
        For repair, cleaning and heating companies with a crew on the road. Drag a job to a person and an hour. Nobody can be
        booked twice, even when two dispatchers save at the same moment.
      </p>
      {demo && <DemoButtons />}
      <p>
        <Link href="/login">Sign in</Link> or <Link href="/signup">create your own company</Link>.
      </p>
    </Door>
  )
}
