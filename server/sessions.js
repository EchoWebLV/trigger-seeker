import assets from '../desktop/rwa-markets.json' with { type: 'json' }
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }
import { validSizing } from '../desktop/phoenixSizing.js'

const endpoint = 'https://perp-api.phoenix.trade/v1/view/exchange/markets'
const paper = (liveReason) => ({ liveEnabled: false, liveReason })

// Session flags belong to the perpetual venue, independently of CoinGecko's
// tokenized prices. Check the same rules again on the individual market in preview.
export function tradingSession(symbol, market, now = Date.now()) {
  const asset = assets[symbol]
  if (!asset) return { liveEnabled: true }
  if (!asset.liveEnabled || market?.isolatedOnly)
    return paper('Phoenix requires isolated margin here. Practice trades only.')
  if (
    market?.symbol !== symbol ||
    market.isolatedOnly !== false ||
    !Object.entries(pins[symbol]).every(([k, expected]) => market[k] === expected)
  )
    return paper('Phoenix market unavailable. Practice trades only.')
  const session = market.commodityMetadata
  const next = Date.parse(market.metadata?.calendar?.nextMarketTransitionUtc)
  if (
    market.marketStatus !== 'active' ||
    session?.isCommodity !== true ||
    session.status !== 'active' ||
    session.isAfterHours !== false ||
    session.isReopen !== false ||
    !(next > now + 45000)
  )
    return paper('Phoenix session restricted or unconfirmed. Practice trades only.')
  return { liveEnabled: true }
}

// A paper ticket can use the venue's size tiers even on an isolated-only market.
// Live orders still need a separate active session and cross-margin check.
export function marketSizing(symbol, market, asOf, now = Date.now()) {
  const pin = pins[symbol]
  if (
    !pin ||
    market?.symbol !== symbol ||
    market.marketStatus !== 'active' ||
    !Object.entries(pin).every(([key, value]) => value === market[key]) ||
    !Array.isArray(market.leverageTiers)
  )
    return null
  const tiers = market.leverageTiers.map((tier) => ({
    maxLeverage: tier?.maxLeverage,
    maxSizeBaseLots: tier?.maxSizeBaseLots,
  }))
  const config = { symbol, asOf, baseLotsDecimals: pin.baseLotsDecimals, tiers }
  return validSizing(config, symbol, now) ? config : null
}

// Sessions and sizing share a single refresh. An outage never blocks 1x practice.
export function createMarketReader({ request = fetch, now = Date.now } = {}) {
  let pending, snapshot
  async function refresh() {
    const asOf = now()
    try {
      const response = await request(endpoint, {
        signal: AbortSignal.timeout(2500),
        redirect: 'error',
        cache: 'no-store',
      })
      if (!response.ok) throw Error()
      const data = await response.json()
      const markets = data.markets ?? data
      if (!Array.isArray(markets)) throw Error()
      const rows = new Map()
      for (const market of markets) {
        const key = market?.symbol
        if (typeof key === 'string') rows.set(key, rows.has(key) ? null : market)
      }
      snapshot = { rows, asOf, expires: asOf + 30000 }
    } catch {
      snapshot = { rows: new Map(), expires: now() + 10000 }
    }
  }
  async function current() {
    if (!snapshot || now() >= snapshot.expires) {
      pending ??= refresh().finally(() => {
        pending = undefined
      })
      await pending
    }
    return snapshot
  }
  async function sessions() {
    const { rows } = await current()
    const at = now()
    return Object.fromEntries(
      Object.keys(assets).map((symbol) => [symbol, tradingSession(symbol, rows.get(symbol), at)]),
    )
  }
  async function sizing(symbol) {
    const { rows, asOf } = await current()
    return marketSizing(symbol, rows.get(symbol), asOf, now())
  }
  // The room already requested the shared session snapshot. Suggestions
  // never initiate a fetch or wait for another refresh during the scan.
  function guideSizing(symbol) {
    const at = now()
    if (!snapshot || at < snapshot.asOf || at >= snapshot.expires) return null
    const market = snapshot.rows.get(symbol)
    if (market?.isolatedOnly !== false || !tradingSession(symbol, market, at).liveEnabled) return null
    const config = marketSizing(symbol, market, snapshot.asOf, at)
    if (config && assets[symbol])
      config.sessionEnds = Date.parse(market.metadata.calendar.nextMarketTransitionUtc) - 45000
    return config
  }
  return { sessions, sizing, guideSizing }
}
