import { Noto_Sans_JP } from 'next/font/google'
import type { ReactNode } from 'react'

const notoSansJP = Noto_Sans_JP({
  weight: ['400', '600', '700'],
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-noto-jp',
})

export default function AdminShiftsLayout({ children }: { children: ReactNode }) {
  return <div className={notoSansJP.variable}>{children}</div>
}
