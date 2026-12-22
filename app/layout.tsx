import '@fontsource/barlow/400.css'
import '@fontsource/barlow/600.css'
import '@fontsource/barlow-condensed/600.css'
import '../src/ui/ui.css'
import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'

export const metadata: Metadata = {
  title: 'Fieldboard',
  description: 'Jobs, the schedule and support tickets in one place. A self-made portfolio project with invented data.',
  robots: { index: false },
}
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#16232b' }

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
