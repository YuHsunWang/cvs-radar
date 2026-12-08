import React from 'react'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { Product, sortProducts } from '../lib/data'

// Next preserves JSX for its own compiler. Compile the real components locally
// for these SSR tests, including aliases, without changing the app/test config.
const require = createRequire(import.meta.url)
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const modules = new Map<string, { exports: Record<string, unknown> }>()
// No DOM dependency is installed. For the image's event tests, retain its one
// React state cell and call the actual rendered onError handler between renders.
type ImageState = { key: string; broken: boolean }
let imageHookTest = false
let imageState: ImageState | undefined
const imageReact = {
  ...React,
  useState: (initial: ImageState) => {
    if (!imageHookTest) return React.useState(initial)
    imageState ??= initial
    return [imageState, (next: ImageState) => { imageState = next }] as const
  },
}
function loadSource(filename: string): Record<string, unknown> {
  const cached = modules.get(filename)
  if (cached) return cached.exports
  const module = { exports: {} }
  modules.set(filename, module)
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  }).outputText
  const localRequire = (id: string): unknown => {
    if (id === 'react' && filename.endsWith('/ProductImage.tsx')) return imageReact
    if (!id.startsWith('@/') && !id.startsWith('.')) return require(id)
    const path = id.startsWith('@/') ? resolve(webRoot, id.slice(2)) : resolve(dirname(filename), id)
    return loadSource(`${path}${path.includes('/components/') ? '.tsx' : '.ts'}`)
  }
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports)
  return module.exports
}
const ShelfCard = loadSource(resolve(webRoot, 'components/ShelfCard.tsx')).default as typeof import('./ShelfCard').default
const ShelfExplorer = loadSource(resolve(webRoot, 'components/ShelfExplorer.tsx')).default as typeof import('./ShelfExplorer').default
const SoftServeZone = loadSource(resolve(webRoot, 'components/SoftServeZone.tsx')).default as typeof import('./SoftServeZone').default
const ProductImage = loadSource(resolve(webRoot, 'components/ProductImage.tsx')).default as typeof import('./ProductImage').default

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 'reviewed', brand: '全家', productName: '測試商品', price: 50,
    category: '飲料', fairScore: 70, recommendationScore: 78,
    consensus: '一致好評', confidence: '中', nPosts: 1, nComments: 2,
    rawComments: 2, eligibleComments: 2, uniqueEligibleCommenters: 2,
    independentThreads: 1, volumeLevel: '中等', positivePct: 60,
    neutralPct: 20, negativePct: 20, likes: [], cautions: [], excerpt: '',
    reviewProvisional: false, postUrls: [], latestDate: '2026-06-15', kcal: null, nutrition: null, image: null, vegetarian: null, youtube: [], clickRate: null,
    ...overrides,
  }
}

it('counts one source article even when its summary contains a semicolon', () => {
  const html = card(product({ excerpt: '起司很濃；外皮酥脆', independentThreads: 1 }), true)
  expect(html).toContain('1 篇整理')
})

function card(item: Product, expanded = false) {
  return renderToStaticMarkup(
    React.createElement(ShelfCard, { product: item, isExpanded: expanded, onToggle: () => {} }),
  )
}

describe('reviewed static product images (synthetic fixtures)', () => {
  const image = {
    imageUrl: 'https://images.example/test-fixture.png',
    localSrc: null,
    sourcePageUrl: 'https://retailer.example/product/0904302',
    sourceKind: 'official_retailer',
    rotate: 0,
  } as const

  it('turns a sideways package photo inside a fixed box, and leaves upright photos untouched', () => {
    const turned = card(product({ image: { ...image, rotate: 270 } }), true)
    expect(turned).toContain('class="sl-image-box"')
    expect(turned).toContain('class="sl-image-full sl-rot-270"')
    const upright = card(product({ image }), true)
    expect(upright).not.toMatch(/sl-image-box|sl-rot-/)
  })

  it('renders native contained images with alt text and a safe traceable detail source', () => {
    const html = card(product({ image }), true)
    expect(html).toContain('src="https://images.example/test-fixture.png"')
    expect(html).toContain('alt="測試商品的商品圖片"')
    expect(html).toContain('width="320" height="240"')
    expect(html).toContain('loading="lazy"')
    expect(html).toContain('href="https://retailer.example/product/0904302" target="_blank" rel="noopener noreferrer"')
    expect(html).toContain('圖片來源：通路官方')
    expect(html).not.toContain('/_next/image')
    const css = readFileSync(resolve(webRoot, 'app/shelf.css'), 'utf8')
    expect(css).toContain('max-width: 100%; object-fit: contain;')
  })

  it('shows a lazy thumbnail in the existing category slot only while collapsed', () => {
    const html = card(product({ image }), false)
    expect(html).toContain('class="sl-card-thumbnail"')
    expect(html).toContain('src="https://images.example/test-fixture.png"')
    expect(html).toContain('loading="lazy"')
    expect(html).toContain('width="48" height="48"')
    expect(html).not.toContain('sl-product-image')
    const expanded = card(product({ image }), true)
    expect(expanded).not.toContain('sl-card-thumbnail')
    expect(expanded.match(/<img/g)).toHaveLength(1)
    // Use the same first-party mirror as the detail view on the current base.
    const mirrored = card(product({ image: { ...image, localSrc: 'images/0123456789abcdef.webp' } }), false)
    expect(mirrored).toContain('src="/images/0123456789abcdef.webp"')
    expect(mirrored).not.toContain('images.example')
  })

  it('shows the package mark short on the card and in full when opened, and nothing for unmarked products', () => {
    const closed = card(product({ vegetarian: '植物五辛素（含奶蛋）' }), false)
    expect(closed).toContain('sl-veg')
    expect(closed).toContain('>植物五辛素<')
    expect(closed).not.toContain('素食標示')
    expect(card(product({ vegetarian: '植物五辛素（含奶蛋）' }), true)).toContain('素食標示：植物五辛素（含奶蛋）')
    // Unreviewed products must never look vegetarian.
    expect(card(product({ vegetarian: null }), true)).not.toMatch(/sl-veg|素食標示/)
  })

  it('shows a YouTube-only product as a creator verdict, never as an empty PTT record or a score', () => {
    const review = { channel: '那個女生 Kiki', summary: '巧克力味滿滿，脆絲加分', score: '9/10', url: 'https://www.youtube.com/watch?v=lLgH8aKjHys&t=812s', date: '2026-10-16' }
    const only = product({
      nPosts: 0, nComments: 0, rawComments: 0, eligibleComments: 0, uniqueEligibleCommenters: 0, independentThreads: 0,
      fairScore: null, recommendationScore: null, consensus: 'YouTuber 開箱', confidence: '低', positivePct: null,
      neutralPct: null, negativePct: null, youtube: [review],
    })
    const closed = card(only, false)
    expect(closed).toContain('YouTuber 開箱')
    expect(closed).toContain('巧克力味滿滿，脆絲加分')
    expect(closed).not.toContain('0 篇心得')
    // No PTT score means the score slot stays a dash, not a number the creator never gave the site.
    expect(closed).toMatch(/sl-score[^>]*>—</)
    const open = card(only, true)
    expect(open).toContain('YouTuber 怎麼說')
    expect(open).toContain('給 9/10')
    expect(open).toContain('href="https://www.youtube.com/watch?v=lLgH8aKjHys&amp;t=812s"')
    expect(open).not.toMatch(/原文連結暫缺|共識：|留言沒有集中的優缺點/)
    // A PTT product keeps its PTT record and gains the creator block beside it.
    const both = card(product({ youtube: [review], postUrls: ['https://www.ptt.cc/bbs/CVS/M.1.A.1.html'] }), true)
    expect(both).toContain('YouTuber 怎麼說')
    expect(both).toContain('共識：一致好評')
    // The creator block closes the detail, after the PTT sources, so the two
    // sources never read as one.
    expect(both.indexOf('PTT 01')).toBeGreaterThan(-1)
    expect(both.indexOf('YouTuber 怎麼說')).toBeGreaterThan(both.indexOf('PTT 01'))
    // Closed, the card says both: its PTT count and that a YouTuber tried it.
    const closedBoth = card(product({ youtube: [review] }), false)
    expect(closedBoth).toContain('1 篇心得')
    expect(closedBoth).toContain('YouTuber 開箱')
    expect(card(product(), false)).not.toContain('YouTuber 開箱')
  })

  it('makes no image request for absent imagery and keeps the category fallback', () => {
    const html = card(product({ image: null }), true)
    expect(html).not.toContain('<img')
    expect(html).not.toContain('images.example')
    expect(html).not.toContain('暫無商品圖片')
    expect(html).not.toContain('sl-image-missing')
    expect(html).toContain('sl-cat')
  })

  it('also fails closed when a caller supplies unsafe metadata directly', () => {
    const html = card(product({ image: { ...image, imageUrl: 'javascript:alert(1)' } }), true)
    expect(html).not.toContain('<img')
    expect(html).not.toContain('javascript:')
  })

  it('handles an actual onError and retries on item, URL, or source changes', () => {
    imageHookTest = true
    imageState = undefined
    try {
      const item = product({ image })
      const view = (item: Product) => {
        const rendered = ProductImage({ product: item }) as React.ReactElement<{ children: React.ReactElement[] }>
        return (rendered?.type === 'figure' ? rendered.props.children[0] : rendered) as React.ReactElement<{ onError: () => void; ref: (element: unknown) => void }>
      }
      expect(view(item).type).toBe('img')
      // A lazy image still waiting to load must stay; one that failed before hydration must not.
      view(item).props.ref({ complete: false, naturalWidth: 0 })
      view(item).props.ref({ complete: true, naturalWidth: 48 })
      expect(view(item).type).toBe('img')
      view(item).props.ref({ complete: true, naturalWidth: 0 })
      expect(renderToStaticMarkup(view(item))).toContain('圖片暫時無法載入')
      imageState = undefined
      expect(view(item).type).toBe('img')
      view(item).props.onError()
      const failed = renderToStaticMarkup(view(item))
      expect(failed).toContain('圖片暫時無法載入')
      expect(failed).not.toContain('<img')
      // Same URL on a new product must retry; returning to the old item also resets.
      const next = product({ id: 'different-item', image })
      expect(view(next).type).toBe('img')
      view(next).props.onError()
      expect(view(item).type).toBe('img')
      view(item).props.onError()
      const changedUrl = product({ image: { ...image, imageUrl: 'https://images.example/other-fixture.png' } })
      expect(view(changedUrl).type).toBe('img')
      view(changedUrl).props.onError()
      const changedSource = product({ image: { ...changedUrl.image!, sourcePageUrl: 'https://brand.example/fixture', sourceKind: 'official_brand' } })
      expect(view(changedSource).type).toBe('img')
      view(changedSource).props.onError()
      expect(renderToStaticMarkup(view(product({ image: null })))).toBe('')
      expect(view(changedSource).type).toBe('img')
    } finally {
      imageHookTest = false
      imageState = undefined
    }
  })
})

describe('truthful shelf results', () => {
  it('never awards the lowest scores for occupying the first three ascending-sort positions', () => {
    const sorted = sortProducts([
      product({ id: 'high', recommendationScore: 91 }),
      product({ id: 'unknown', recommendationScore: null, confidence: '低' }),
      product({ id: 'low', recommendationScore: 12 }),
      product({ id: 'middle', recommendationScore: 45 }),
    ], 'comprehensiveAsc')

    expect(sorted.map((item) => item.id)).toEqual(['low', 'middle', 'high', 'unknown'])
    sorted.forEach((item) => {
      const html = card(item)
      expect(html).not.toMatch(/sl-(?:medal|gold|silver|bronze|top|slot)\b/)
    })
  })

  it('shows the calibrated score in static HTML before any scroll observer or effect can run', () => {
    const html = card(product({ fairScore: 20, recommendationScore: 78 }))
    expect(html).toContain('<span class="sl-score sl-good">78</span>')
    expect(html).not.toContain('>0<')
  })

  it('uses the approved 85/70/50 score bands and a dash when the sample cannot support a score', () => {
    // 85+ is solid so the standouts separate from a wall of merely-good scores.
    for (const [score, tone] of [[85, 'great'], [84, 'good'], [70, 'good'], [69, 'mid'], [50, 'mid'], [49, 'low']] as const) {
      expect(card(product({ recommendationScore: score }))).toContain(`<span class="sl-score sl-${tone}">${score}</span>`)
    }
    const html = card(product({ fairScore: 70, recommendationScore: null, confidence: '低' }))
    expect(html).toContain('<span class="sl-score sl-na">—</span>')
    expect(html).not.toContain('>70<')
    const css = readFileSync(resolve(webRoot, 'app/shelf.css'), 'utf8')
    for (const [tone, background, color] of [
      ['great', '#176b3a', '#ffffff'],
      ['good', '#e2f2e7', '#176b3a'],
      ['mid', '#fbefd6', '#7a5500'],
      ['low', '#fbe3df', '#a52a20'],
      ['na', '#eeedea', '#6e685e'],
    ]) {
      expect(css).toContain(`.sl-score.sl-${tone} { background: ${background}; color: ${color}; }`)
    }
  })

  it('places each channel colour only on its dot, including the unknown fallback', () => {
    const css = readFileSync(resolve(webRoot, 'app/shelf.css'), 'utf8')
    for (const [brand, color] of [
      ['7-11', '#f26522'], ['全家', '#00a651'], ['萊爾富', '#1f4fa8'],
      ['OK', '#f5a623'], ['美廉社', '#6c3dbf'],
    ]) {
      expect(card(product({ brand }))).toContain(`<span class="sl-channel-dot" data-brand="${brand}" aria-hidden="true"></span>${brand}`)
      expect(css).toContain(`.sl-channel-dot[data-brand="${brand}"] { background: ${color}; }`)
    }
    expect(card(product({ brand: '不明通路' }))).toContain('<span class="sl-channel-dot" data-brand="其他" aria-hidden="true"></span>其他')
    expect(css).toContain('border-radius: 50%; background: #9ca3af;')
    expect(css).not.toContain('--sl-brand')
  })

  it('shows price as its own figure and post dates in expanded detail', () => {
    const html = card(product())
    expect(html).toContain('<span class="sl-price">$50</span>')
    expect(html).not.toContain('最新心得 2026/06/15')
    expect(card(product(), true)).toContain('最新心得 2026/06/15')
    expect(html).not.toContain('上架')
    const missing = card(product({ latestDate: null, price: null }))
    expect(missing).toContain('1 篇心得')
    expect(missing).not.toContain('sl-price')
    expect(missing).not.toContain('$0')
    expect(card(product({ latestDate: null }), true)).toContain('心得日期不明')
  })

  it('shows official calories only when a catalogue value exists', () => {
    // An unmatched product must show nothing: a placeholder like 0 大卡 would
    // read as a real (and very wrong) figure.
    expect(card(product({ kcal: 318 }))).not.toContain('318 大卡')
    expect(card(product({ kcal: 318 }), true)).toContain('<details class="sl-nutri-fold"><summary>看營養標示</summary>')
    expect(card(product({ kcal: 318 }), true)).toContain('<caption>營養標示</caption>')
    expect(card(product({ kcal: 318 }), true)).toContain('<td>318 大卡</td>')
    const missing = card(product({ kcal: null }), true)
    expect(missing).not.toContain('大卡')
  })

  it('shows the full packaging label when the chain publishes one', () => {
    const perServing = { kcal: 193, protein: 5.1, fat: 4.5, saturatedFat: 0.9, transFat: 0, carbohydrate: 32.9, sugar: 0.9, sodium: 201 }
    const single = card(product({ kcal: 193, nutrition: { servingSize: '330 毫升', packageServings: 6, servings: 1, perServing } }), true)
    expect(single).toContain('每一份量 330 毫升')
    // Sold one at a time: the label's own count stays, but no package column multiplies it.
    expect(single).toContain('本包裝含 6 份')
    expect(single).toContain('<td>201 毫克</td>')
    expect(single).not.toContain('每包裝')
    // Several servings: the package column is the per-serving value multiplied out.
    const multi = card(product({ kcal: 386, nutrition: { servingSize: '109 公克', packageServings: 2, servings: 2, perServing } }), true)
    expect(multi).toContain('<td>32.9 公克</td><td>65.8 公克</td>')
  })

  it('names the product exactly once and names missing identity honestly', () => {
    // The expanded panel used to repeat the name so a clamped one stayed
    // readable. It no longer does, so the heading on the collapsed card is the
    // only place identity lives — and it must carry the full name, not a
    // truncated copy, or expanding would lose information.
    const name = '非常長的商品名稱'.repeat(12)
    const expanded = card(product({ productName: name }), true)
    expect(expanded).toContain(`<h2 class="sl-pname">${name}</h2>`)
    expect(expanded.split(name).length - 1).toBe(1)

    const missing = card(product({ productName: '  ', category: '' }), true)
    expect(missing).toContain('<h2 class="sl-pname">商品名稱待確認</h2>')
    expect(missing.split('商品名稱待確認').length - 1).toBe(1)
  })

  it('reserves the card face for channel, name, meta and score while keeping context in detail', () => {
    const item = product({ consensus: '褒貶不一', likes: ['香氣足'], cautions: ['偏甜'], kcal: 318 })
    const collapsed = card(item)
    expect(collapsed).toContain('<span class="sl-channel"><span class="sl-channel-dot" data-brand="全家" aria-hidden="true"></span>全家</span>')
    expect(collapsed).not.toMatch(/sl-rail|聲量|褒貶不一|香氣足|318 大卡/)
    const expanded = card(item, true)
    expect(expanded).not.toMatch(/目前列表第|位網友留言/)
    expect(collapsed).toContain('<span class="sr-only">分類：飲料</span>')
    expect(expanded).toContain('共識：褒貶不一')
    expect(expanded).toContain('討論量：3')
    expect(expanded).toContain('香氣足')
    expect(expanded).toContain('偏甜')
  })

  it('keeps sort and filter controls available even when there are no results', () => {
    const html = renderToStaticMarkup(React.createElement(ShelfExplorer, { initialPayload: {
      products: [], generatedAt: '', siteBuiltAt: '2026-09-08T00:00:00Z',
    } }))
    // The sort chips stay reachable; the 排序/全部商品/篩選 0 summary row and 分數滿分 100 were removed by the user.
    expect(html).toContain('近期推薦')
    expect(html).not.toContain('全部商品')
    expect(html).not.toContain('分數滿分')
    // Product counts were dropped from the page on purpose; they add nothing to picking a product.
    expect(html).not.toContain('本區')
    expect(html).not.toContain('項商品')
    expect(html).not.toContain('篩選 0')
    expect(html).toContain('沒有符合條件的商品')
    expect(html).toContain('<span class="sl-update-date">評分來自 PTT 討論</span>')
    expect(html).not.toContain('更新時間不明')
    expect(html).not.toContain('2026/09/08')
    expect(html).not.toContain('上架更新')
  })

  it('does not show a product count on the soft-serve page either', () => {
    // Counts were dropped site-wide; the soft-serve aisle bar must not bring one back.
    const html = renderToStaticMarkup(React.createElement(SoftServeZone, { initialPayload: {
      products: [product({ productName: '香草霜淇淋', category: '冰品' })], generatedAt: '', siteBuiltAt: '',
    } }))
    expect(html).toContain('分數＝綜合評分／滿分 100')
    expect(html).not.toContain('本區')
  })

  it('puts sort behind the same floating button as filters on phones', () => {
    // Sort and filter change the same list, so they live together in one sheet.
    const html = renderToStaticMarkup(React.createElement(ShelfExplorer, { initialPayload: {
      products: [product()], generatedAt: '', siteBuiltAt: '',
    } }))
    expect(html).toContain('排序・篩選')
    expect(html).not.toContain('sl-mobile-sort')
  })

  it('tells screen readers which filter chip is selected, not only by colour', () => {
    // The selected chip is marked by the sl-on colour alone; without aria-pressed a
    // screen reader hears every chip the same and cannot tell what is filtered.
    for (const html of [
      renderToStaticMarkup(React.createElement(ShelfExplorer, { initialPayload: {
        products: [product()], generatedAt: '', siteBuiltAt: '',
      } })),
      renderToStaticMarkup(React.createElement(SoftServeZone, { initialPayload: {
        products: [product({ productName: '香草霜淇淋', category: '冰品' })], generatedAt: '', siteBuiltAt: '',
      } })),
    ]) {
      const chips = html.match(/<button[^>]*class="sl-(chip-btn|datebtn)[^"]*"[^>]*>/g) ?? []
      expect(chips.length).toBeGreaterThan(0)
      for (const chip of chips) {
        expect(chip).toMatch(/aria-pressed="(true|false)"/)
        // Colour and state must agree: the highlighted chip is the pressed one.
        expect(chip.includes(' sl-on')).toBe(chip.includes('aria-pressed="true"'))
      }
    }
  })

  it('gives each card a category tile so neighbouring cards differ', () => {
    // The tile follows the category group, and unknown categories fall back to 其他.
    for (const [raw, group] of [['便當', '正餐'], ['乳品', '飲料'], ['冰品', '冰品'], ['新品類', '其他']] as const) {
      expect(card(product({ category: raw }))).toContain(`<span class="sl-cat" data-cat="${group}" aria-hidden="true"><svg`)
    }
    const css = readFileSync(resolve(webRoot, 'app/shelf.css'), 'utf8')
    expect(css).toContain('.sl-cat[data-cat="冰品"] { background: #e0f2fe; color: #0369a1; }')
  })

  it('keeps the detail region in place so opening and closing can animate', () => {
    // aria-controls must point at a real element, and a closed panel must be unreachable.
    const closed = card(product())
    expect(closed).toMatch(/<div id="[^"]+" class="sl-detail" inert="">/)
    expect(closed).not.toContain('最新心得')
    const open = card(product(), true)
    expect(open).toMatch(/<div id="[^"]+" class="sl-detail sl-open">/)
    expect(open).toContain('最新心得 2026/06/15')
  })

  it('shows the first reviewer takeaway as a one-line summary on the card', () => {
    // The excerpt joins one rewrite per post with 「；」; the card shows only the first.
    const html = card(product({ excerpt: '蝦仁彈牙韭菜香；偏鹹' }))
    expect(html).toContain('<p class="sl-summary">蝦仁彈牙韭菜香</p>')
    expect(html).not.toContain('<p class="sl-summary">蝦仁彈牙韭菜香；偏鹹</p>')
    expect(card(product({ excerpt: '' }))).not.toContain('sl-summary')
  })

  it('drops the summary once the card is open', () => {
    // The user ruled the open card repeated its first takeaway; the list already shows it.
    expect(card(product({ excerpt: '蝦仁彈牙韭菜香；偏鹹' }), true)).not.toContain('sl-summary')
  })
})
