import type { Metadata } from 'next'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import NewProducts, { type NewCard } from '@/components/NewProducts'
import { comprehensiveScore, parseDataPayload } from '@/lib/data'
import { parseNewPayload } from '@/lib/new-products'
import '../shelf.css'
import '../soft-serve.css'
import '../new.css'

export const metadata: Metadata = {
  title: '超商新品 | CVS Radar',
  description: '7-11 與全家官網最近 30 天新上架的商品:價格、熱量、官網照片,PTT 有人評過的附上評分。',
  alternates: { canonical: './' },
  openGraph: {
    title: '超商新品 | CVS Radar',
    description: '7-11 與全家官網最近新上架的商品,有人評過的附上 PTT 評分。',
    url: './',
  },
}

async function readPublic(name: string): Promise<string> {
  return readFile(join(process.cwd(), 'public', name), 'utf8')
}

export default async function NewPage() {
  const [newSource, dataSource] = await Promise.all([readPublic('new.json'), readPublic('data.json')])
  const payload = parseNewPayload(newSource)
  const products = new Map(parseDataPayload(dataSource).products.map((product) => [product.id, product]))
  const cards: NewCard[] = payload.items.map((item) => {
    const product = item.productId ? products.get(item.productId) : undefined
    return {
      ...item,
      review: product ? { id: product.id, score: comprehensiveScore(product), excerpt: product.excerpt } : null,
    }
  })
  return <NewProducts asOf={payload.asOf} windowDays={payload.windowDays} cards={cards} />
}
