import registry from './rwa-markets.json' with { type: 'json' }
import type { Market } from './model'

export const categories = ['All', 'Crypto', 'Stocks', 'ETFs', 'Commodities'] as const
export type MarketFilter = (typeof categories)[number]

export function referenceAsset(symbol: string) {
  return Object.hasOwn(registry, symbol) ? registry[symbol as keyof typeof registry] : undefined
}

export function categoryOf(market: Pick<Market, 'symbol' | 'category'>) {
  return (referenceAsset(market.symbol)?.category as Market['category']) ?? market.category ?? 'Crypto'
}

export function matches(market: Market, category: MarketFilter, query = '') {
  if (category !== 'All' && category !== categoryOf(market)) return false
  const term = query.trim().toLowerCase()
  return (
    !term ||
    (market.name + ' ' + market.symbol).toLowerCase().includes(term) ||
    referenceAsset(market.symbol)?.ticker === term
  )
}

// Require explicit live support for a tokenized reference. An API response
// cannot enable a contract that the desktop registry marks as paper only.
export function liveRestriction(market: Pick<Market, 'symbol' | 'category' | 'liveEnabled' | 'liveReason'>) {
  const asset = referenceAsset(market.symbol)
  if (asset && !asset.liveEnabled)
    return market.liveReason || 'Phoenix requires isolated margin for this market.'
  if (market.liveEnabled === false || (categoryOf(market) !== 'Crypto' && market.liveEnabled !== true))
    return market.liveReason || 'Live orders are unavailable for this market.'
  return ''
}

export function ownershipLabel(market: Market) {
  return categoryOf(market) === 'Commodities' ? 'No ownership of the metal' : 'No share ownership'
}
