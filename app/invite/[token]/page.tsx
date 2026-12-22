import Link from 'next/link'
import { readInvite } from '../../../src/server/auth.ts'
import { runtime } from '../../../src/server/runtime.ts'
import { AcceptForm } from '../../auth-forms.tsx'
import { Door } from '../../door.tsx'

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const invite = await readInvite((await runtime()).db, token)
  if (!invite) {
    return (
      <Door title="This invite does not work">
        <p>It was used, cancelled or is older than 7 days. Ask the owner for a new link.</p>
        <Link href="/login">Sign in</Link>
      </Door>
    )
  }
  return (
    <Door title={`Join ${invite.company}`}>
      <p>
        You are invited as a {invite.role}, with the email {invite.email}.
      </p>
      <AcceptForm token={token} />
    </Door>
  )
}
