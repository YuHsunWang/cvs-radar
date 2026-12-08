// The new-products page: products first seen in a chain's own catalogue in the
// last few weeks (web/build_data.py writes public/new.json). "First seen" is
// the only date the catalogues give; it is not the launch date.

export type NewItem = {
  brand: string
  name: string
  price: number | null
  kcal: number | null
  image: string | null
  firstSeen: string
  // The reviewed product of the same name, when exactly one exists.
  productId: string | null
}

export type NewPayload = {
  asOf: string | null
  windowDays: number
  items: NewItem[]
}

export type WeekGroup<T> = { label: string; items: T[] }

export function parseNewPayload(source: string): NewPayload {
  const payload = JSON.parse(source) as NewPayload
  if (!payload || !Array.isArray(payload.items) || payload.items.some((item) => !item || !/^\d{4}-\d{2}-\d{2}$/.test(item.firstSeen))) {
    throw new Error('Invalid new-products payload')
  }
  return payload
}

function utcDay(date: string): Date {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

/** Monday-to-Sunday week holding the date, e.g. "12/1–12/7". */
export function weekLabel(date: string): string {
  const day = utcDay(date)
  const monday = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000)
  const sunday = new Date(monday.getTime() + 6 * 86_400_000)
  const short = (d: Date) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`
  return `${short(monday)}–${short(sunday)}`
}

/** Consecutive runs of the same week, in the order given (newest first). */
export function groupByWeek<T extends { firstSeen: string }>(items: T[]): WeekGroup<T>[] {
  const groups: WeekGroup<T>[] = []
  for (const item of items) {
    const label = weekLabel(item.firstSeen)
    const last = groups[groups.length - 1]
    if (last && last.label === label) last.items.push(item)
    else groups.push({ label, items: [item] })
  }
  return groups
}

/** "12/8" from "2026-12-08". */
export function shortDate(date: string): string {
  const day = utcDay(date)
  return `${day.getUTCMonth() + 1}/${day.getUTCDate()}`
}

/** "本週 12/7–12/13" or "上週 …" relative to the data date; older weeks keep the bare range. */
export function weekHeading(label: string, asOf: string | null): string {
  if (!asOf) return label
  if (label === weekLabel(asOf)) return `本週 ${label}`
  const lastWeek = new Date(utcDay(asOf).getTime() - 7 * 86_400_000).toISOString().slice(0, 10)
  if (label === weekLabel(lastWeek)) return `上週 ${label}`
  return label
}

/** Our saved copy ("images/new/…") is served from this site; anything else is the chain's URL. */
export function newImageSrc(image: string): string {
  return image.startsWith('images/') ? `${process.env.NEXT_PUBLIC_BASE_PATH || ''}/${image}` : image
}
