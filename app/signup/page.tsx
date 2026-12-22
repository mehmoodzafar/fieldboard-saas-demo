import Link from 'next/link'
import { SignupForm } from '../auth-forms.tsx'
import { Door } from '../door.tsx'

export const dynamic = 'force-dynamic'

export default function SignupPage() {
  return (
    <Door title="Create a company">
      <SignupForm zones={Intl.supportedValuesOf('timeZone')} />
      <p>
        Have an account? <Link href="/login">Sign in</Link>.
      </p>
    </Door>
  )
}
