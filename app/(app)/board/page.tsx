import { today } from '../../../src/domain/time.ts'
import { load, loadMe } from '../../../src/server/page.ts'
import { BoardView } from '../../../src/ui/board.tsx'
import { MyDayView } from '../../../src/ui/views.tsx'

export default async function BoardPage() {
  const me = await loadMe()
  const date = today(me.timezone)
  const board = await load('board.get', { date })
  return me.role === 'technician' ? <MyDayView initial={board} today={date} /> : <BoardView initial={board} today={date} />
}
