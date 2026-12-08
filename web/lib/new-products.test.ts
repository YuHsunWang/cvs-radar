import { describe, expect, it } from 'vitest'
import { groupByWeek, newImageSrc, parseNewPayload, shortDate, weekHeading, weekLabel } from './new-products'

describe('weekLabel', () => {
  it('runs Monday to Sunday, so a Sunday joins the week before it', () => {
    // 2026-12-07 is a Monday; 12-06 a Sunday.
    expect(weekLabel('2026-12-07')).toBe('12/7–12/13')
    expect(weekLabel('2026-12-13')).toBe('12/7–12/13')
    expect(weekLabel('2026-12-06')).toBe('11/30–12/6')
  })
})

describe('groupByWeek', () => {
  it('keeps the newest-first order and starts a group at each week change', () => {
    const items = [
      { id: 'a', firstSeen: '2026-12-08' },
      { id: 'b', firstSeen: '2026-12-07' },
      { id: 'c', firstSeen: '2026-12-02' },
    ]
    expect(groupByWeek(items).map((group) => [group.label, group.items.map((item) => item.id)])).toEqual([
      ['12/7–12/13', ['a', 'b']],
      ['11/30–12/6', ['c']],
    ])
  })
})

describe('parseNewPayload', () => {
  it('rejects an item without a first-seen date, since grouping depends on it', () => {
    const bad = JSON.stringify({ asOf: '2026-12-08', windowDays: 30, items: [{ name: 'x', firstSeen: '' }] })
    expect(() => parseNewPayload(bad)).toThrow()
  })
})

it('shortDate drops the year and leading zeros', () => {
  expect(shortDate('2026-12-08')).toBe('12/8')
})

describe('weekHeading', () => {
  // Relative to the data date, not the visitor's clock: the page is static and
  // a stale build must not call a two-week-old batch "本週".
  it('names this week and last week from the data date', () => {
    expect(weekHeading(weekLabel('2026-12-08'), '2026-12-08')).toBe('本週 12/7–12/13')
    expect(weekHeading(weekLabel('2026-12-01'), '2026-12-08')).toBe('上週 11/30–12/6')
  })

  it('leaves older weeks and a missing data date as the bare range', () => {
    expect(weekHeading(weekLabel('2026-11-24'), '2026-12-08')).toBe('11/23–11/29')
    expect(weekHeading('12/7–12/13', null)).toBe('12/7–12/13')
  })
})

describe('newImageSrc', () => {
  it('serves our saved copy from this site and leaves the chain URL alone', () => {
    expect(newImageSrc('images/new/abc.webp')).toBe('/images/new/abc.webp')
    expect(newImageSrc('https://www.7-11.com.tw/x.png')).toBe('https://www.7-11.com.tw/x.png')
  })
})
