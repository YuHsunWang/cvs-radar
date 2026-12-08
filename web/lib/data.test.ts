import { describe, expect, it, vi } from 'vitest'
import {
  DATA_STALE_DAYS,
  Product,
  applyAdvanced,
  comprehensiveScore,
  consensusTone,
  dataAgeDays,
  dateToOffset,
  displayBrand,
  displayCategory,
  filterByCategory,
  filterBySearch,
  filterShelf,
  filterHasScore,
  filterVegetarian,
  formatDisplayDate,
  isDataStale,
  imageSrc,
  isoMonthsAgo,
  isProductImage,
  parseDataPayload,
  normalizeDateRange,
  offsetToDate,
  recentRecommendationScore,
  sentimentSegments,
  sortProducts,
} from './data'

// Synthetic URLs only; these are never added to the public snapshot.
const fixtureImage = {
  imageUrl: 'https://images.example/test-fixture.png',
  localSrc: null,
  sourcePageUrl: 'https://retailer.example/product/0904302',
  sourceKind: 'official_retailer',
  rotate: 0,
} as const

describe('public image metadata boundary', () => {
  it('accepts missing imagery as null and preserves traceable approved imagery', () => {
    const products = [product({ image: null }), product({ image: fixtureImage })]
    expect(parseDataPayload(JSON.stringify({ generatedAt: '', siteBuiltAt: '', products })).products).toEqual(products)
  })

  it.each([
    undefined, {}, { imageUrl: fixtureImage.imageUrl },
    { ...fixtureImage, sourceKind: 'unknown' },
    { ...fixtureImage, sourceKind: ['official_retailer'] },
    { ...fixtureImage, privatePermissionNote: 'Keep out of public data' },
    { ...fixtureImage, sourceKind: 'ptt' },
    { ...fixtureImage, rotate: 45 },
    { ...fixtureImage, rotate: '90' },
    // Our copy may only live in our own image folder.
    { ...fixtureImage, localSrc: '../data.json' },
    { ...fixtureImage, localSrc: 'https://evil.example/0123456789abcdef.webp' },
  ])('rejects untraceable or unexpected image metadata: %j', (image) => {
    expect(isProductImage(image)).toBe(false)
    expect(() => parseDataPayload(JSON.stringify({ products: [{ image }] }))).toThrow('Invalid public product image metadata')
  })

  it.each([
    'http://images.example/a', 'javascript:alert(1)', 'data:image/png;base64,test',
    '//images.example/a', 'https://user:pass@images.example/a', 'https://@images.example/a',
    'https://images.example\\@evil.example/a', 'https://images.example/\na',
    'https://images.example/%0aX', 'https://images.example/%5cX',
    'https://images.example:bad/a', 'https://images.example:8443/a',
    'https://127.0.0.1/a', 'https://localhost/a', 'https://host.local/a',
  ])('rejects unsafe image and source URLs: %s', (url) => {
    expect(isProductImage({ ...fixtureImage, imageUrl: url })).toBe(false)
    expect(isProductImage({ ...fixtureImage, sourcePageUrl: url })).toBe(false)
  })

  it('serves our saved copy so a dead original cannot blank the card', () => {
    const saved = { ...fixtureImage, localSrc: 'images/0123456789abcdef.webp' }
    expect(isProductImage(saved)).toBe(true)
    expect(imageSrc(saved)).toBe('/images/0123456789abcdef.webp')
    expect(imageSrc(fixtureImage)).toBe(fixtureImage.imageUrl) // not downloaded yet
  })

  it('accepts a reviewed supplementary PTT post source without account metadata', () => {
    expect(isProductImage({ ...fixtureImage, sourceKind: 'ptt', sourcePageUrl: 'https://www.ptt.cc/bbs/CVS/M.1781407692.A.2B4.html' })).toBe(true)
  })
})

function product(overrides: Partial<Product>): Product {
  return {
    id: '7-11::測試商品',
    brand: '7-11',
    productName: '測試商品',
    price: 50,
    category: '飲料',
    fairScore: 70,
    recommendationScore: 78,
    consensus: '一致好評',
    confidence: '中',
    nPosts: 1,
    nComments: 2,
    rawComments: 2,
    eligibleComments: 2,
    uniqueEligibleCommenters: 2,
    independentThreads: 1,
    volumeLevel: '中等',
    positivePct: 60,
    neutralPct: 20,
    negativePct: 20,
    likes: [],
    cautions: [],
    excerpt: '',
    reviewProvisional: false,
    postUrls: [],
    latestDate: '2026-06-15',
    kcal: null,
    nutrition: null, image: null, vegetarian: null, youtube: [], clickRate: null,
    ...overrides,
  }
}

describe('displayBrand', () => {
  it('keeps the canonical 美廉社 convenience-store brand', () => {
    expect(displayBrand('美廉社')).toBe('美廉社')
  })
})

describe('applyAdvanced', () => {
  it('treats both date boundaries as inclusive and drops undated products', () => {
    const products = [
      product({ id: 'start', latestDate: '2026-06-01' }),
      product({ id: 'middle', latestDate: '2026-06-15' }),
      product({ id: 'end', latestDate: '2026-06-30' }),
      product({ id: 'outside', latestDate: '2026-07-01' }),
      product({ id: 'undated', latestDate: null }),
    ]

    expect(
      applyAdvanced(products, { fromDate: '2026-06-01', toDate: '2026-06-30' }).map(
        ({ id }) => id,
      ),
    ).toEqual(['start', 'middle', 'end'])
  })
})

describe('filterByCategory', () => {
  it('keeps products identifiable as other when category data is absent', () => {
    expect(displayCategory(null)).toBe('其他')
    expect(displayCategory(undefined)).toBe('其他')
  })
  const products = [
    product({ id: 'meal', category: '便當' }),
    product({ id: 'savory', category: '鹹食' }),
    product({ id: 'noodles', category: '泡麵' }),
    product({ id: 'dessert', category: '甜點' }),
    product({ id: 'milk', category: '乳品' }),
    product({ id: 'merch', category: '周邊' }),
    product({ id: 'unknown', category: '' }),
  ]

  it('groups meal categories around the user eating intent', () => {
    expect(filterByCategory(products, '正餐').map(({ id }) => id)).toEqual(['meal', 'savory', 'noodles'])
  })

  it('groups dairy with drinks and merchandise with other', () => {
    expect(filterByCategory(products, '飲料').map(({ id }) => id)).toEqual(['milk'])
    expect(filterByCategory(products, '其他').map(({ id }) => id)).toEqual(['merch', 'unknown'])
  })

  it('finds upstream categories shown as other under the other filter', () => {
    expect(filterByCategory([product({ id: 'new', category: '新品類' })], '其他').map(({ id }) => id)).toEqual(['new'])
  })

  it('leaves merchandise out of the unfiltered list but keeps everything else', () => {
    // A charm scoring 97 must not sit above food in 「全部」; it is still under 其他.
    expect(filterByCategory(products, null).map(({ id }) => id)).toEqual(
      ['meal', 'savory', 'noodles', 'dessert', 'milk', 'unknown'],
    )
  })
})

describe('filterHasScore', () => {
  it('hides products without a reliable comprehensive score when the quick filter is enabled', () => {
    const products = [
      product({ id: 'scored', fairScore: 65, recommendationScore: 78 }),
      product({ id: 'unscored', fairScore: 65, recommendationScore: null }),
    ]

    expect(filterHasScore(products, true).map(({ id }) => id)).toEqual(['scored'])
    expect(filterHasScore(products, false)).toEqual(products)
  })
})

describe('filterBySearch', () => {
  it('finds curry under either spelling', () => {
    // GA4 after the PTT launch: 咖喱 was the top zero-result search while the data says 咖哩.
    const products = [product({ id: 'curry', productName: '咖哩豬排飯' }), product({ id: 'rice', productName: '白飯' })]
    expect(filterBySearch(products, '咖喱').map(({ id }) => id)).toEqual(['curry'])
    expect(filterBySearch(products, '咖哩').map(({ id }) => id)).toEqual(['curry'])
  })

  // The rest are zero-result searches from GA4, 2026-10-29 to 11-06.
  it('finds 起司 when searched as 起士', () => {
    const products = [product({ id: 'cheese', productName: '起司馬鈴薯' }), product({ id: 'bus', productName: '巴士造型餅乾' })]
    expect(filterBySearch(products, '起士').map(({ id }) => id)).toEqual(['cheese'])
    // Only the 起士 pair folds; a lone 士 still has to match itself.
    expect(filterBySearch(products, '巴士').map(({ id }) => id)).toEqual(['bus'])
  })

  // GA4 zero-result searches, 2026-11-01 to 11-20: the data spells these 土司 and 波蘿/菠蘿.
  it('folds 吐司/土司 and 波蘿/菠蘿', () => {
    const products = [
      product({ id: 'toast', productName: '匠生土司' }),
      product({ id: 'bolo', productName: '醇黑可可波蘿奶酥' }),
      product({ id: 'spit', productName: '吐納草本茶' }),
    ]
    expect(filterBySearch(products, '吐司').map(({ id }) => id)).toEqual(['toast'])
    expect(filterBySearch(products, '菠蘿奶酥').map(({ id }) => id)).toEqual(['bolo'])
    // Only the pair folds; a lone 吐 still has to match itself.
    expect(filterBySearch(products, '吐納').map(({ id }) => id)).toEqual(['spit'])
  })

  it('ignores spaces, punctuation, emoji and accents', () => {
    const products = [product({ id: 'lets', productName: 'LetsCafé香蕉風味咖啡拿鐵' }), product({ id: 'tea', productName: '綠茶' })]
    expect(filterBySearch(products, "let's cafe").map(({ id }) => id)).toEqual(['lets'])
    expect(filterBySearch(products, '☕️拿鐵').map(({ id }) => id)).toEqual(['lets'])
    // A query of only symbols filters nothing rather than hiding everything.
    expect(filterBySearch(products, ' / ')).toEqual(products)
  })

  it('finds products with a vegetarian mark when searched as 素食', () => {
    const products = [
      product({ id: 'veg', productName: '麻油菇菇拌飯', vegetarian: '植物五辛素' }),
      product({ id: 'meat', productName: '雞腿便當', vegetarian: null }),
    ]
    expect(filterBySearch(products, '素食').map(({ id }) => id)).toEqual(['veg'])
    expect(filterBySearch(products, '五辛素').map(({ id }) => id)).toEqual(['veg'])
  })
})

describe('filterVegetarian', () => {
  it('keeps only products with a checked vegetarian label', () => {
    // Unchecked products (null) must not be shown as vegetarian.
    const products = [product({ id: 'veg', vegetarian: '全素' }), product({ id: 'unknown', vegetarian: null })]
    expect(filterVegetarian(products, true).map(({ id }) => id)).toEqual(['veg'])
    expect(filterVegetarian(products, false)).toEqual(products)
  })
})

describe('comprehensiveScore', () => {
  it('uses the calibrated recommendation score as the canonical public score', () => {
    expect(comprehensiveScore(product({ fairScore: 20, recommendationScore: 91 }))).toBe(91)
  })

  it('preserves a null recommendation score even when a Bayesian score exists', () => {
    expect(comprehensiveScore(product({ fairScore: 75, recommendationScore: null }))).toBeNull()
  })
})

describe('date slider offsets', () => {
  it('round-trips UTC calendar days, including the minimum and maximum bounds', () => {
    const minDate = '2026-02-27'
    const maxDate = '2026-03-03'

    expect(dateToOffset(minDate, minDate)).toBe(0)
    expect(dateToOffset(maxDate, minDate)).toBe(4)
    expect(offsetToDate(0, minDate)).toBe(minDate)
    expect(offsetToDate(dateToOffset(maxDate, minDate), minDate)).toBe(maxDate)
  })

  it('normalizes the full range to no date filter so undated products stay eligible', () => {
    const fullRange = normalizeDateRange('2026-02-27', '2026-03-03', '2026-02-27', '2026-03-03')
    expect(fullRange).toEqual({
      fromDate: '',
      toDate: '',
    })
    expect(applyAdvanced([product({ latestDate: null })], { ...fullRange })).toHaveLength(1)
    expect(normalizeDateRange('2026-02-28', '2026-03-03', '2026-02-27', '2026-03-03')).toEqual({
      fromDate: '2026-02-28',
      toDate: '2026-03-03',
    })
  })
})

describe('displayCategory', () => {
  it('uses the same vocabulary as the category chips without changing filter groups', () => {
    expect(displayCategory('便當')).toBe('正餐')
    expect(displayCategory('乳品')).toBe('飲料')
    expect(displayCategory('')).toBe('其他')
  })
})

describe('consensusTone', () => {
  it('renders the dominant mixed-consensus enum as mixed', () => {
    expect(consensusTone('褒貶不一')).toBe('mixed')
  })
})

describe('formatDisplayDate', () => {
  it('admits an unknown snapshot timestamp instead of promising a pending update', () => {
    for (const value of ['', 'invalid', null, undefined]) {
      expect(formatDisplayDate(value)).toBe('更新時間不明')
    }
  })
  it('converts UTC timestamps to the Taiwan calendar date', () => {
    expect(formatDisplayDate('2026-07-10T23:55:11+00:00')).toBe('2026/07/11')
  })

  it('keeps date-only values readable', () => {
    expect(formatDisplayDate('2026-07-05')).toBe('2026/07/05')
  })
})

describe('data freshness', () => {
  const now = Date.parse('2026-07-23T12:00:00+08:00')

  it('treats a recent data timestamp as fresh', () => {
    const recent = new Date(now - (DATA_STALE_DAYS - 1) * 24 * 60 * 60 * 1000).toISOString()

    expect(dataAgeDays(recent, now)).toBe(DATA_STALE_DAYS - 1)
    expect(isDataStale(recent, now)).toBe(false)
  })

  it('treats data older than the threshold as stale', () => {
    const stale = new Date(now - (DATA_STALE_DAYS + 1) * 24 * 60 * 60 * 1000).toISOString()

    expect(dataAgeDays(stale, now)).toBe(DATA_STALE_DAYS + 1)
    expect(isDataStale(stale, now)).toBe(true)
  })

  it.each(['not-a-date', ''])('treats %j as unknown without throwing', (value) => {
    expect(dataAgeDays(value, now)).toBeNull()
    expect(isDataStale(value, now)).toBe(false)
  })
})

describe('sentimentSegments', () => {
  it('normalizes non-low-confidence sentiment percentages for the compact card bar', () => {
    expect(sentimentSegments(product({ positivePct: 2, neutralPct: 1, negativePct: 1 }))).toEqual([
      { label: '正評', value: 50, className: 'bg-[#5A9F28]' },
      { label: '中立', value: 25, className: 'bg-[#9B9A92]' },
      { label: '負評', value: 25, className: 'bg-[#E84D4D]' },
    ])
  })

  it('hides sentiment bars when confidence is low or no percentages exist', () => {
    expect(sentimentSegments(product({ confidence: '低' }))).toEqual([])
    expect(
      sentimentSegments(product({ positivePct: null, neutralPct: null, negativePct: null })),
    ).toEqual([])
  })
})

describe('sortProducts', () => {
  const products = [
    product({ id: 'a', fairScore: 80, recommendationScore: 93, nComments: 3, latestDate: '2026-06-01' }),
    product({ id: 'b', fairScore: 60, recommendationScore: 72, nComments: 8, latestDate: '2026-06-20' }),
    product({ id: 'c', fairScore: 70, recommendationScore: 84, nComments: 5, latestDate: '2026-06-10' }),
  ]

  it.each([
    ['recentRecommendationDesc', ['b', 'c', 'a']],
    ['discussionHeatDesc', ['b', 'c', 'a']],
    ['comprehensiveDesc', ['a', 'c', 'b']],
    ['comprehensiveAsc', ['b', 'c', 'a']],
  ] as const)('sorts %s in the requested direction', (sortKey, expected) => {
    expect(sortProducts(products, sortKey).map(({ id }) => id)).toEqual(expected)
  })

  it('puts what shoppers open most first, then the rest by score', () => {
    // The owner replaced 近期推薦's order with click rate on 2026-12-08; a
    // product without enough views must not jump a ranked one on score alone.
    const shelf = [
      product({ id: 'top-score', recommendationScore: 95, clickRate: null }),
      product({ id: 'opened-less', recommendationScore: 60, clickRate: 0.1 }),
      product({ id: 'opened-most', recommendationScore: 50, clickRate: 0.4 }),
      product({ id: 'low-score', recommendationScore: 40, clickRate: null }),
    ]
    expect(sortProducts(shelf, 'recentRecommendationDesc').map(({ id }) => id)).toEqual([
      'opened-most', 'opened-less', 'top-score', 'low-score',
    ])
  })

  it('boosts more-discussed products when score and recency are equal', () => {
    const equallyScoredAndRecent = [
      product({ id: 'low-volume', productName: '甲', nPosts: 1, nComments: 0, latestDate: '2026-06-15' }),
      product({ id: 'high-volume', productName: '乙', nPosts: 6, nComments: 12, latestDate: '2026-06-15' }),
    ]

    expect(sortProducts(equallyScoredAndRecent, 'recentRecommendationDesc').map(({ id }) => id)).toEqual([
      'high-volume',
      'low-volume',
    ])
  })

  it('returns no recent recommendation score when the recommendation score is unavailable', () => {
    expect(recentRecommendationScore(product({ fairScore: 75, recommendationScore: null }))).toBeNull()
  })

  it('uses volume and then recency to produce useful score tie-breaks', () => {
    const tied = [
      product({ id: 'old-low-volume', fairScore: 70, recommendationScore: 84, nComments: 2, latestDate: '2026-05-01' }),
      product({ id: 'new-high-volume', fairScore: 70, recommendationScore: 84, nComments: 8, latestDate: '2026-06-01' }),
      product({ id: 'old-high-volume', fairScore: 70, recommendationScore: 84, nComments: 8, latestDate: '2026-05-01' }),
    ]

    expect(sortProducts(tied, 'comprehensiveDesc').map(({ id }) => id)).toEqual([
      'new-high-volume',
      'old-high-volume',
      'old-low-volume',
    ])
  })

  it('sorts score modes by recommendation score rather than Bayesian fair score', () => {
    const opposedScores = [
      product({ id: 'higher-fair', fairScore: 90, recommendationScore: 60 }),
      product({ id: 'higher-recommendation', fairScore: 40, recommendationScore: 80 }),
    ]

    expect(sortProducts(opposedScores, 'comprehensiveDesc').map(({ id }) => id)).toEqual([
      'higher-recommendation',
      'higher-fair',
    ])
    expect(sortProducts(opposedScores, 'comprehensiveAsc').map(({ id }) => id)).toEqual([
      'higher-fair',
      'higher-recommendation',
    ])
  })
})

it('keeps the last February day in the one-month window on March 31', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date(2026, 2, 31, 12))
    expect(isoMonthsAgo(1)).toBe('2026-02-28')
    vi.setSystemTime(new Date(2024, 2, 31, 12))
    expect(isoMonthsAgo(1)).toBe('2024-02-29')
  } finally {
    vi.useRealTimers()
  }
})

describe('filterShelf', () => {
  // GA4 2026-11: shared links like ?q=菠蘿奶酥麵包&p=全家::聖多諾黑塔 and ?date=1w&p=… opened on an
  // empty shelf, because the sharer's search word or time window hid the very product linked.
  // ShelfExplorer drops a link's filters when filterShelf would hide its product, so this
  // function must apply every narrowing the shelf does.
  const tart = product({ id: '全家::聖多諾黑塔', brand: '全家', productName: '聖多諾黑塔', category: '甜點', latestDate: '2026-10-01' })
  const none = { query: '', brand: null, category: null, hideNoScore: false, vegOnly: false, filters: { fromDate: '', toDate: '' } }

  it('hides the linked product under a search word or an expired window', () => {
    expect(filterShelf([tart], { ...none, query: '菠蘿奶酥麵包' })).toEqual([])
    expect(filterShelf([tart], { ...none, filters: { fromDate: '2026-11-20', toDate: '' } })).toEqual([])
    expect(filterShelf([tart], { ...none, brand: '7-11' })).toEqual([])
    expect(filterShelf([tart], { ...none, category: '冰品' })).toEqual([])
    expect(filterShelf([tart], { ...none, vegOnly: true })).toEqual([])
  })

  it('keeps it once the link filters are dropped', () => {
    expect(filterShelf([tart], none)).toEqual([tart])
  })
})
