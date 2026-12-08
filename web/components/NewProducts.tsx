'use client'

import Link from 'next/link'
import { useMemo, useState } from 'react'
import ThemeToggle from '@/components/ThemeToggle'
import { groupByWeek, shortDate, type NewItem } from '@/lib/new-products'

export type NewCard = NewItem & {
  review: { id: string; score: number | null; excerpt: string } | null
}

type NewProductsProps = {
  asOf: string | null
  windowDays: number
  cards: NewCard[]
}

// Same 70/50 bands as ShelfCard and the soft-serve zone.
function scoreTone(score: number | null): string {
  if (score === null) return 'np-t-na'
  if (score >= 70) return 'np-t-good'
  if (score >= 50) return 'np-t-mid'
  return 'np-t-low'
}

function NewProductCard({ card }: { card: NewCard }) {
  const meta = [card.price !== null ? `$${card.price}` : null, card.kcal !== null ? `${card.kcal} 大卡` : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <article className="np-card">
      {/* No photo, no box: an empty square per card buried the text. */}
      {card.image ? (
        <div className="np-photo">
          {/* Hotlinked from the chain's own site; no copy of ours yet. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={card.image} alt={card.name} loading="lazy" referrerPolicy="no-referrer" />
        </div>
      ) : null}
      <div className="np-body">
        <p className="np-meta">
          <span className="np-brand">{card.brand}</span>
          <span>{shortDate(card.firstSeen)} 上架</span>
        </p>
        <h3 className="np-name">{card.name}</h3>
        {meta ? <p className="np-price">{meta}</p> : null}
        {card.review ? (
          <Link href={`/?p=${encodeURIComponent(card.review.id)}`} className="np-review">
            <span className={`np-score ${scoreTone(card.review.score)}`}>
              {card.review.score === null ? '評價不足' : card.review.score}
            </span>
            <span className="np-excerpt">{card.review.excerpt || '看 PTT 評價'}</span>
          </Link>
        ) : (
          <p className="np-noreview">還沒有評價</p>
        )}
      </div>
    </article>
  )
}

export default function NewProducts({ asOf, windowDays, cards }: NewProductsProps) {
  const [brand, setBrand] = useState<string | null>(null)
  const brands = useMemo(() => Array.from(new Set(cards.map((card) => card.brand))), [cards])
  const groups = useMemo(() => groupByWeek(cards.filter((card) => !brand || card.brand === brand)), [cards, brand])
  const reviewed = cards.filter((card) => card.review).length

  return (
    <div className="sl-page ss-page np-page">
      <header className="sl-sign">
        <div className="sl-sign-main">
          <div className="sl-sign-mark" aria-hidden="true" />
          <div>
            <p className="sl-sign-kicker">7-11・全家官網</p>
            <h1 className="sl-sign-title">
              超商新品 <span>NEW</span>
            </h1>
          </div>
        </div>
        <div className="ss-sign-actions">
          <ThemeToggle />
          <Link href="/" className="ss-back">
            ← 回貨架
          </Link>
        </div>
      </header>

      <div className="sl-aislebar">
        <span>官網最近 {windowDays} 天第一次出現的商品{asOf ? `,更新到 ${shortDate(asOf)}` : ''}</span>
        <span className="sl-ab-sep">·</span>
        <span>
          共 {cards.length} 個,{reviewed} 個有 PTT 評價
        </span>
      </div>

      <div className="ss-controls">
        <div className="sl-filterrow">
          <span className="sl-eyebrow">品牌</span>
          <nav className="sl-chips" aria-label="品牌">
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
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="sl-empty">
          <p>最近沒有新品</p>
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.label} className="ss-section" aria-label={`${group.label} 新品`}>
            <h2 className="ss-h2">{group.label}</h2>
            <div className="np-grid">
              {group.items.map((card) => (
                <NewProductCard key={`${card.brand}:${card.name}`} card={card} />
              ))}
            </div>
          </section>
        ))
      )}

      <p className="np-note">「上架」是我們第一次在官網看到它的日期,不一定是真正的上市日。萊爾富、OK 的官網沒有可用的商品清單。</p>
    </div>
  )
}
