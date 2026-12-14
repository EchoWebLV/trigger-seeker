import assets from '../desktop/rwa-markets.json' with { type: 'json' }
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }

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

// One shared refresh for the market list. An outage disables live entry
// without hiding quotes, pausing exit alerts or blocking practice tickets.
export function createSessionReader({ request = fetch, now = Date.now } = {}) {
  let pending, snapshot
  async function refresh() {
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
      snapshot = { rows: new Map(markets.map((m) => [m.symbol, m])), expires: now() + 30000 }
    } catch {
      snapshot = { rows: new Map(), expires: now() + 10000 }
    }
  }
  return async () => {
    if (!snapshot || now() >= snapshot.expires) {
      pending ??= refresh().finally(() => {
        pending = undefined
      })
      await pending
    }
    const at = now()
    return Object.fromEntries(
      Object.keys(assets).map((symbol) => [symbol, tradingSession(symbol, snapshot.rows.get(symbol), at)]),
    )
  }
}
