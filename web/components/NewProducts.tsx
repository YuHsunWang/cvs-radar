'use client'

import { ShoppingBag } from 'lucide-react'
import { useMemo, useState } from 'react'
import ShelfCard from '@/components/ShelfCard'
import SiteTabs from '@/components/SiteTabs'
import ThemeToggle from '@/components/ThemeToggle'
import type { Product } from '@/lib/data'
import { groupByWeek, newImageSrc, shortDate, weekHeading, type NewItem } from '@/lib/new-products'

// A linked item carries its reviewed product, so the card can be the homepage's
// own card and open the same detail (YouTube-only products included).
export type NewCard = NewItem & { product: Product | null }

type NewProductsProps = {
  asOf: string | null
  cards: NewCard[]
}

// Same shape and classes as ShelfCard, minus the button: nothing to open yet.
function UnreviewedCard({ card }: { card: NewCard }) {
  const [broken, setBroken] = useState(false)
  const line = [`${shortDate(card.firstSeen)} 上架`, card.kcal !== null ? `${card.kcal} 大卡` : null]
    .filter(Boolean)
    .join('・')
  return (
    <article className="sl-label">
      <div className="sl-row">
        <span className="sl-cat" aria-hidden="true">
          {card.image && !broken ? (
            // Our saved copy, or the chain's URL until the photo is saved.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={newImageSrc(card.image)}
              alt=""
              width={48}
              height={48}
              className="sl-card-thumbnail"
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setBroken(true)}
            />
          ) : <ShoppingBag size={24} strokeWidth={1.8} />}
        </span>
        <div className="sl-card-main">
          <div className="sl-card-top">
            <span className="sl-channel"><span className="sl-channel-dot" data-brand={card.brand} aria-hidden="true" />{card.brand}</span>
            {card.price !== null ? <span className="sl-price">${card.price}</span> : null}
          </div>
          <h2 className="sl-pname">{card.name}</h2>
          <p className="sl-summary">{line}</p>
        </div>
        <span className="sl-score sl-na np-unrated">未評</span>
      </div>
    </article>
  )
}

export default function NewProducts({ asOf, cards }: NewProductsProps) {
  const [brand, setBrand] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const brands = useMemo(() => Array.from(new Set(cards.map((card) => card.brand))), [cards])
  const groups = useMemo(() => groupByWeek(cards.filter((card) => !brand || card.brand === brand)), [cards, brand])

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className="sl-page np-page">
      <header className="sl-sign">
        <div className="sl-sign-main">
          <h1 className="sl-sign-title">
            <span className="sl-logo" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                <path d="M12 12l6-6" />
                <path d="M20 12a8 8 0 1 1-8-8" />
                <path d="M16 12a4 4 0 1 1-4-4" />
              </svg>
            </span>
            超商雷達
          </h1>
        </div>
        <SiteTabs current="new" placement="top" />
        <ThemeToggle />
      </header>

      <nav className="sl-chips np-brands" aria-label="店家">
        <button
          type="button"
          className={`sl-chip-btn${brand === null ? ' sl-on' : ''}`}
          aria-pressed={brand === null}
          onClick={() => setBrand(null)}
        >
          全部
        </button>
        {brands.map((name) => (
          <button
            key={name}
            type="button"
            className={`sl-chip-btn${brand === name ? ' sl-on' : ''}`}
            aria-pressed={brand === name}
            onClick={() => setBrand(brand === name ? null : name)}
          >
            {name}
          </button>
        ))}
      </nav>

      <main>
        {groups.length === 0 ? (
          <div className="sl-empty">
            <p>最近沒有新品</p>
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.label} className="np-week">
              <h2 className="np-week-title">{weekHeading(group.label, asOf)}</h2>
              <div className="sl-shelf">
                {group.items.map((card) =>
                  card.product ? (
                    <ShelfCard
                      key={`${card.brand}:${card.name}`}
                      product={card.product}
                      isExpanded={expanded.has(card.product.id)}
                      onToggle={() => toggle(card.product!.id)}
                    />
                  ) : (
                    <UnreviewedCard key={`${card.brand}:${card.name}`} card={card} />
                  ),
                )}
              </div>
            </section>
          ))
        )}
      </main>

      <SiteTabs current="new" placement="bottom" />
    </div>
  )
}
