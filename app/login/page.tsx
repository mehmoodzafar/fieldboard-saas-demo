import Link from 'next/link'
import { LoginForm } from '../auth-forms.tsx'
import { Door } from '../door.tsx'

export const dynamic = 'force-dynamic'

export default function LoginPage() {
  return (
    <Door title="Sign in">
      <LoginForm />
      <p>
        No account? <Link href="/signup">Create a company</Link> or <Link href="/">try the demo</Link>.
      </p>
    </Door>
  )
}
