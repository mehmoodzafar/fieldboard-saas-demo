import { load } from '../../../src/server/page.ts'
import { CrewView } from '../../../src/ui/views.tsx'

export default async function Page() {
  return <CrewView initial={await load('crew.list', {})} />
}
