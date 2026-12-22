import { load } from '../../../src/server/page.ts'
import { BillingView } from '../../../src/ui/views.tsx'

export default async function Page() {
  return <BillingView initial={await load('billing.get', {})} />
}
