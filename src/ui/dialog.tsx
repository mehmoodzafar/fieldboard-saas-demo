'use client'
import { useEffect, useRef, type ReactNode } from 'react'

/** The browser's own <dialog>: focus stays inside, Escape closes, focus goes back afterwards. */
export function Dialog({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = ref.current
    if (element && !element.open) element.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-label={title}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
    >
      <div className="sheet-body">
        <button type="button" className="quiet close" onClick={() => ref.current?.close()}>
          Close
        </button>
        {children}
      </div>
    </dialog>
  )
}
