import { notFound } from 'next/navigation'
import { requireSession } from '../../../src/server/page.ts'
import { runtime } from '../../../src/server/runtime.ts'
import { ProofView } from '../../../src/ui/proof-view.tsx'

export default async function ProofPage() {
  await requireSession()
  if (!(await runtime()).demo) notFound()
  return <ProofView />
}
