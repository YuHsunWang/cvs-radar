import Link from 'next/link'
import { Sparkles, Star } from 'lucide-react'

export type SiteTab = 'shelf' | 'new'

const TABS = [
  { key: 'shelf', href: '/', label: '評價', Icon: Star },
  { key: 'new', href: '/new/', label: '新品', Icon: Sparkles },
] as const

// Rendered twice per page: once in the header (wide screens) and once as the
// bottom tab bar (phones). The header's backdrop-filter traps position: fixed,
// so the bottom bar cannot live inside it.
export default function SiteTabs({ current, placement }: { current: SiteTab; placement: 'top' | 'bottom' }) {
  return (
    <nav className={`sl-tabs sl-tabs-${placement}`} aria-label="切換頁面">
      {TABS.map(({ key, href, label, Icon }) => (
        <Link
          key={key}
          href={href}
          className={`sl-tab${key === current ? ' sl-on' : ''}`}
          aria-current={key === current ? 'page' : undefined}
        >
          <Icon size={22} strokeWidth={key === current ? 2.4 : 1.8} aria-hidden="true" />
          <span>{label}</span>
        </Link>
      ))}
    </nav>
  )
}
