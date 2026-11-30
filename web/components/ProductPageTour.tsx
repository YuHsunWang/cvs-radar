'use client'

import { driver } from 'driver.js'
import { useEffect } from 'react'

// Separate from the shelf's key: this one only explains the single page, so
// the shelf's own tour should still run when the visitor goes there.
const PRODUCT_TOUR_DONE_KEY = 'cvs-radar-product-tour-done'

/**
 * One step on a first visit from search: the way back to the full shelf. Only
 * 2 of 23 search visitors (11/22–11/30) ever reached the home page; the old
 * second step pointed at a link far down the page, so it now points at the
 * back link in the header, which is on screen when the page opens.
 */
export default function ProductPageTour() {
  useEffect(() => {
    try {
      if (localStorage.getItem(PRODUCT_TOUR_DONE_KEY) !== null) return
    } catch {
      // Storage blocked: showing it on every visit would be worse than never.
      return
    }
    const tour = driver({
      steps: [
        { element: '.ss-back', popover: { title: '還有更多商品', description: '點這裡回首頁，看所有超商商品的評分排行。' } },
      ],
      showButtons: ['next', 'close'], // one step: no "previous"
      doneBtnText: '知道了',
      popoverClass: 'sl-tour',
      onDestroyed: () => {
        try {
          localStorage.setItem(PRODUCT_TOUR_DONE_KEY, '1')
        } catch {}
      },
    })
    tour.drive()
    return () => tour.destroy()
  }, [])
  return null
}
