import type { Market, Side } from './model'

export type CopyItem = {
  id: string
  venue: 'Phoenix' | 'Hyperliquid'
  wallet: string
  symbol: string
  side: Side
  entry: number
  usd: number
  opened: number
  observed: number
  context: string
  change: string
  thesis?: string
  authorId?: string
  authorName?: string
  following: boolean
}

export type CopyFeed = {
  symbol: string
  updated: number
  items: CopyItem[]
  unavailable: CopyItem['venue'][]
}

export function currentSource(item: CopyItem, symbol: string, now = Date.now()) {
  return (
    !!item.id &&
    !!item.wallet &&
    item.symbol === symbol &&
    (item.side === 'Long' || item.side === 'Short') &&
    (item.venue === 'Hyperliquid' || item.venue === 'Phoenix') &&
    Number.isFinite(item.entry) &&
    item.entry > 0 &&
    Number.isFinite(item.usd) &&
    item.usd > 0 &&
    Number.isFinite(item.observed) &&
    item.observed <= now + 5000 &&
    now - item.observed < 120000
  )
}

// Mirror the spot freshness guard for paper fills, including while a tab was suspended.
export function currentSpot(m: Market, now = Date.now()) {
  return (
    !m.stale &&
    Number.isFinite(m.price) &&
    m.price > 0 &&
    Number.isSafeInteger(m.updated) &&
    m.updated <= now + 5000 &&
    now - m.updated < 360000 &&
    (m.fetchedAt === undefined ||
      (Number.isSafeInteger(m.fetchedAt) && m.fetchedAt <= now + 5000 && now - m.fetchedAt <= 150000))
  )
}
