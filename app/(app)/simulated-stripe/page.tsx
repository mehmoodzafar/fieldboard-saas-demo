import { notFound } from 'next/navigation'
import { load } from '../../../src/server/page.ts'
import { SimulatedStripeView } from '../../../src/ui/views.tsx'

export default async function SimulatedStripePage({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  const { gateway } = await load('billing.get', {})
  if (gateway !== 'simulated') notFound()
  return <SimulatedStripeView checkout={(await searchParams).checkout ?? null} />
}
