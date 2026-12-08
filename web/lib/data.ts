export type Product = {
  id: string
  brand: string
  productName: string
  price: number | null
  category: string
  fairScore: number | null
  recommendationScore: number | null
  consensus: string
  confidence: string
  nPosts: number
  nComments: number
  rawComments: number
  eligibleComments: number
  uniqueEligibleCommenters: number
  independentThreads: number
  volumeLevel: string
  positivePct: number | null
  neutralPct: number | null
  negativePct: number | null
  likes: string[]
  cautions: string[]
  excerpt: string
  reviewProvisional: boolean
  postUrls: string[]
  latestDate: string | null
  // Whole-package calories from the chain's own catalogue; null when unmatched.
  kcal: number | null
  // FamilyMart's full packaging label, per serving as printed; null when absent.
  nutrition: Nutrition | null
  image: ProductImage | null
  // The package's own vegetarian mark as printed, or 素食 from the ingredient list.
  vegetarian: string | null
  // Creators' spoken verdicts from taste-test videos, newest first; [] for most products.
  youtube: YoutubeReview[]
  // Share of shelf views in the last 30 days that opened this card (GA4); null
  // below 30 views. Leads the default 近期推薦 order (cvs_radar/click_rate.py).
  clickRate: number | null
}

export type YoutubeReview = {
  channel: string
  // Our one-line summary of what the creator said, not a quote.
  summary: string
  // As the creator stated it, e.g. "9/10"; null when they gave none.
  score: string | null
  // Opens the video at the second the product comes up.
  url: string
  date: string
}

/** No PTT post covers it; the site only has what YouTube creators said. */
export function isYoutubeOnly(product: Product): boolean {
  return product.nPosts === 0 && product.youtube.length > 0
}

// Card chip: the mark's main word, e.g. 植物五辛素（含奶蛋） → 植物五辛素.
export function vegetarianShort(label: string): string {
  return label.split('（')[0]
}

export type ProductImage = {
  // The original; kept for provenance and served only until our copy exists.
  imageUrl: string
  // Our own copy under web/public, e.g. images/0123456789abcdef.webp.
  localSrc: string | null
  sourcePageUrl: string
  sourceKind: 'official_retailer' | 'official_brand' | 'ptt'
  // Clockwise degrees that turn the photo so its package text reads upright.
  rotate: 0 | 90 | 180 | 270
}

function safeImageHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('https://') || /[\s\u0000-\u001f\u007f\\]/.test(value) || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(value)) return false
  try {
    const url = new URL(value)
    // Check the written authority too: URL normalizes an empty userinfo away.
    const authority = value.slice(8).split(/[/?#]/)[0]
    return !authority.includes('@') && !url.username && !url.password && (!url.port || url.port === '443')
      && /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(url.hostname)
      && !/\.(?:localhost|local|internal)$/i.test(url.hostname)
  } catch {
    return false
  }
}

// Our copy when we have one, so a dead original cannot blank the card.
export function imageSrc(image: ProductImage): string {
  return image.localSrc ? `${process.env.NEXT_PUBLIC_BASE_PATH || ''}/${image.localSrc}` : image.imageUrl
}

export function isProductImage(value: unknown): value is ProductImage | null {
  if (value === null) return true
  if (typeof value !== 'object' || value === null) return false
  const image = value as Record<string, unknown>
  return Object.keys(image).sort().join(',') === 'imageUrl,localSrc,rotate,sourceKind,sourcePageUrl'
    && (image.localSrc === null || (typeof image.localSrc === 'string' && /^images\/[0-9a-f]{16}\.webp$/.test(image.localSrc)))
    && [0, 90, 180, 270].includes(image.rotate as number)
    && ['official_retailer', 'official_brand', 'ptt'].includes(image.sourceKind as string)
    && safeImageHttpsUrl(image.imageUrl) && safeImageHttpsUrl(image.sourcePageUrl)
    && (image.sourceKind !== 'ptt' || /^https:\/\/www\.ptt\.cc\/bbs\/CVS\/M\.\d+\.A\.[0-9A-F]+\.html$/.test(image.sourcePageUrl))
}

// The existing payload comes from the Python whitelist. Validate the new image
// boundary before rendering, including source traceability and absent images.
export function parseDataPayload(source: string): DataPayload {
  const payload = JSON.parse(source) as DataPayload
  if (!payload || !Array.isArray(payload.products) || payload.products.some((product) => !product || !isProductImage(product.image))) {
    throw new Error('Invalid public product image metadata')
  }
  return payload
}

export type Nutrition = {
  // As printed, unit included: "109 公克", "330 毫升".
  servingSize: string | null
  // The label's 本包裝含 N 份; can exceed `servings` for items sold one at a time.
  packageServings: number | null
  // Selling unit the calorie figure uses; the 每包裝 column multiplies by this.
  servings: number
  perServing: Record<'kcal' | 'protein' | 'fat' | 'saturatedFat' | 'transFat' | 'carbohydrate' | 'sugar' | 'sodium', number>
}

export type DataPayload = {
  generatedAt: string
  siteBuiltAt: string
  products: Product[]
}

export type AdvancedFilters = {
  fromDate: string
  toDate: string
}

export type SortKey =
  | 'recentRecommendationDesc'
  | 'discussionHeatDesc'
  | 'comprehensiveDesc'
  | 'comprehensiveAsc'

export const DATA_STALE_DAYS = 14
const millisecondsPerDay = 24 * 60 * 60 * 1000

export const brands = ['7-11', '全家', '萊爾富', 'OK', '美廉社', '其他'] as const
export const categoryGroups = {
  正餐: ['便當', '鹹食', '泡麵'],
  甜點: ['甜點'],
  冰品: ['冰品'],
  飲料: ['飲料', '乳品'],
  麵包: ['麵包'],
  零食: ['零食'],
  其他: ['其他', '周邊'],
} as const
export type CategoryKey = keyof typeof categoryGroups
export const categoryKeys = Object.keys(categoryGroups) as CategoryKey[]

export function normalizeText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('zh-TW')
}

export function formatDisplayDate(value: string | null | undefined): string {
  if (!value) return '更新時間不明'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '更新時間不明'
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

export function dataAgeDays(generatedAt: string, now = Date.now()): number | null {
  const generatedAtMs = Date.parse(generatedAt)
  if (!generatedAt || !Number.isFinite(generatedAtMs)) return null
  return (now - generatedAtMs) / millisecondsPerDay
}

export function isDataStale(generatedAt: string, now = Date.now()): boolean {
  const ageDays = dataAgeDays(generatedAt, now)
  return ageDays !== null && ageDays > DATA_STALE_DAYS
}

// Spelling pairs both in use (咖喱 / 咖哩, 起士 / 起司, 吐司 / 土司,
// 波蘿 / 菠蘿) are folded into one.
// Spaces, punctuation, symbols and accents are dropped, so "let's cafe" finds
// LetsCafé and an emoji doesn't sink a query.
function searchText(value: string): string {
  return normalizeText(value)
    .normalize('NFD')
    .replace(/[\s\p{P}\p{S}\p{M}]/gu, '')
    .replaceAll('喱', '哩')
    .replaceAll('起士', '起司')
    .replaceAll('吐司', '土司')
    .replaceAll('波蘿', '菠蘿')
}

export function filterBySearch(products: Product[], query: string): Product[] {
  const needle = searchText(query)
  if (!needle) return products
  return products.filter((product) =>
    // A vegetarian mark is searchable as 素食, since people type it instead of using the toggle.
    searchText(`${product.productName} ${product.brand} ${product.vegetarian ? `素食${product.vegetarian}` : ''}`).includes(needle),
  )
}

export function filterVegetarian(products: Product[], vegOnly: boolean): Product[] {
  if (!vegOnly) return products
  return products.filter((product) => product.vegetarian !== null)
}

export function filterByBrand(products: Product[], brand: string | null): Product[] {
  if (!brand) return products
  return products.filter((product) => displayBrand(product.brand) === brand)
}

// Merchandise (charms, bags, coasters) is not food. It stays reachable under
// 其他 but is left out of the unfiltered list, where it would outrank snacks.
const MERCH_CATEGORY = '周邊'

export function filterByCategory(products: Product[], category: CategoryKey | null): Product[] {
  if (!category) return products.filter((product) => product.category !== MERCH_CATEGORY)
  return products.filter((product) => displayCategory(product.category) === category)
}

export function filterHasScore(products: Product[], hideNoScore: boolean): Product[] {
  if (!hideNoScore) return products
  return products.filter((product) => comprehensiveScore(product) !== null)
}

export function comprehensiveScore(product: Product): number | null {
  return product.recommendationScore
}

const DEFAULT_HALF_LIFE_DAYS = 24
const RECOMMENDATION_HEAT_WEIGHT = 0.15

function toUtcCalendarDay(value: string): number {
  const [year, month, day] = value.split('-').map(Number)
  return Date.UTC(year, month - 1, day)
}

export function isoMonthsAgo(months: number): string {
  const d = new Date()
  const day = d.getDate()
  d.setMonth(d.getMonth() - months + 1, 0)
  d.setDate(Math.min(day, d.getDate()))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function dateToOffset(date: string, minDate: string): number {
  return Math.round((toUtcCalendarDay(date) - toUtcCalendarDay(minDate)) / millisecondsPerDay)
}

export function offsetToDate(offset: number, minDate: string): string {
  return new Date(toUtcCalendarDay(minDate) + offset * millisecondsPerDay).toISOString().slice(0, 10)
}

export function normalizeDateRange(
  fromDate: string,
  toDate: string,
  minDate: string,
  maxDate: string,
): Pick<AdvancedFilters, 'fromDate' | 'toDate'> {
  if (fromDate === minDate && toDate === maxDate) return { fromDate: '', toDate: '' }
  return { fromDate, toDate }
}

export function applyAdvanced(products: Product[], filters: AdvancedFilters): Product[] {
  return products.filter((product) => {
    if (!filters.fromDate && !filters.toDate) return true
    if (!product.latestDate) return false
    if (filters.fromDate && product.latestDate < filters.fromDate) return false
    if (filters.toDate && product.latestDate > filters.toDate) return false
    return true
  })
}

export type ShelfFilters = {
  query: string
  brand: string | null
  category: CategoryKey | null
  hideNoScore: boolean
  vegOnly: boolean
  filters: AdvancedFilters
}

/** Every narrowing the shelf applies, in one place so a shared link can test it before restoring. */
export function filterShelf(products: Product[], f: ShelfFilters): Product[] {
  return applyAdvanced(
    filterVegetarian(
      filterHasScore(filterByCategory(filterByBrand(filterBySearch(products, f.query), f.brand), f.category), f.hideNoScore),
      f.vegOnly,
    ),
    f.filters,
  )
}

export function sortProducts(products: Product[], sortKey: SortKey): Product[] {
  return [...products].sort((a, b) => {
    let difference = 0

    if (sortKey === 'recentRecommendationDesc') {
      // What shoppers open most goes first; products without enough views
      // follow in the score order this sort used before.
      difference = compareNullableNumbers(a.clickRate, b.clickRate, true)
        || compareNullableNumbers(recentRecommendationScore(a), recentRecommendationScore(b), true)
    } else if (sortKey === 'discussionHeatDesc') {
      difference = compareNullableNumbers(discussionHeat(a), discussionHeat(b), true)
    } else {
      difference = compareNullableNumbers(
        comprehensiveScore(a),
        comprehensiveScore(b),
        sortKey === 'comprehensiveDesc',
      )
    }

    if (difference !== 0) return difference

    const scoreDiff = (comprehensiveScore(b) ?? -1) - (comprehensiveScore(a) ?? -1)
    const volumeDiff = b.nPosts + b.nComments - (a.nPosts + a.nComments)
    const dateDiff = compareNullableStrings(a.latestDate, b.latestDate, true)

    if (sortKey === 'recentRecommendationDesc' || sortKey === 'discussionHeatDesc') {
      if (scoreDiff !== 0 && sortKey === 'recentRecommendationDesc') return scoreDiff
      if (volumeDiff !== 0 && sortKey === 'discussionHeatDesc') return volumeDiff
      if (dateDiff !== 0) return dateDiff
    } else {
      if (volumeDiff !== 0) return volumeDiff
      if (dateDiff !== 0) return dateDiff
    }

    const brandDiff = brandRank(a.brand) - brandRank(b.brand)
    if (brandDiff !== 0) return brandDiff
    return normalizeText(a.productName).localeCompare(normalizeText(b.productName), 'zh-TW')
  })
}

function compareNullableNumbers(a: number | null, b: number | null, descending: boolean): number {
  if (a === null) return b === null ? 0 : 1
  if (b === null) return -1
  return descending ? b - a : a - b
}

function compareNullableStrings(a: string | null, b: string | null, descending: boolean): number {
  if (a === null) return b === null ? 0 : 1
  if (b === null) return -1
  return descending ? b.localeCompare(a) : a.localeCompare(b)
}

export function sortLabel(sortKey: SortKey): string {
  const labels: Record<SortKey, string> = {
    recentRecommendationDesc: '近期推薦',
    discussionHeatDesc: '討論熱度',
    comprehensiveDesc: '綜合評分：高到低',
    comprehensiveAsc: '綜合評分：低到高',
  }
  return labels[sortKey]
}

function ageDecay(product: Product, halfLifeDays = DEFAULT_HALF_LIFE_DAYS): number {
  if (!product.latestDate) return 0
  const ageDays = Math.max(0, (Date.now() - Date.parse(`${product.latestDate}T00:00:00+08:00`)) / millisecondsPerDay)
  return Math.pow(0.5, ageDays / halfLifeDays)
}

export function recentRecommendationScore(product: Product): number | null {
  const score = comprehensiveScore(product)
  return score === null
    ? null
    : score * ageDecay(product) * (1 + RECOMMENDATION_HEAT_WEIGHT * Math.log1p(product.nPosts + product.nComments))
}

export function discussionHeat(product: Product): number {
  return ageDecay(product) * Math.log1p(product.nPosts + product.nComments)
}

export function brandRank(brand: string): number {
  const index = brands.indexOf(displayBrand(brand) as (typeof brands)[number])
  return index === -1 ? brands.length : index
}

export function displayBrand(brand: string): string {
  return brands.includes(brand as (typeof brands)[number]) ? brand : '其他'
}

export function displayCategory(category: string | null | undefined): string {
  const rawCategory = category?.trim() || '其他'
  return categoryKeys.find((key) => {
    const groupedCategories: readonly string[] = categoryGroups[key]
    return groupedCategories.includes(rawCategory)
  }) ?? '其他'
}

export function consensusTone(consensus: string): 'good' | 'mixed' | 'low' {
  if (consensus === '一致好評') return 'good'
  if (consensus === '評價兩極' || consensus === '褒貶不一') return 'mixed'
  return 'low'
}

export type SentimentSegment = {
  label: '正評' | '中立' | '負評'
  value: number
  className: string
}

export function sentimentSegments(product: Product): SentimentSegment[] {
  if (product.confidence === '低') return []

  const rawSegments: SentimentSegment[] = [
    { label: '正評', value: product.positivePct ?? 0, className: 'bg-[#5A9F28]' },
    { label: '中立', value: product.neutralPct ?? 0, className: 'bg-[#9B9A92]' },
    { label: '負評', value: product.negativePct ?? 0, className: 'bg-[#E84D4D]' },
  ]
  const total = rawSegments.reduce((sum, segment) => sum + segment.value, 0)

  if (total <= 0) return []

  return rawSegments.map((segment) => ({
    ...segment,
    value: Math.max(0, Math.round((segment.value / total) * 100)),
  }))
}

export function scoreToneClass(score: number | null): string {
  if (score === null) return 'text-slate-500'
  if (score >= 70) return 'text-green-700'
  if (score >= 50) return 'text-amber-700'
  return 'text-red-700'
}

export function volumePercent(level: string): number {
  if (level === '充足') return 78
  if (level === '中等') return 52
  return 28
}
