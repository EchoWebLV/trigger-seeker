import { symbols } from './markets.js'
import references from '../desktop/rwa-markets.json' with { type: 'json' }

// An optional, display-only sample from the approved Pump developer API.
// No wallet lookups, tracking, copied orders, LLM inputs or persistent records.
const url = 'https://api.pump.fun/v1/home-feed/new?assetClasses=perp&pageSize=50&updatesLimit=1'
const supported = new Map()
for (const symbol of symbols) {
  const key = references[symbol] ? references[symbol].hyper : symbol
  if (key) supported.set(key, symbol)
}
export const pumpMarket = (mint) => supported.get(mint) ?? null
const clean = (value, n) =>
  typeof value === 'string'
    ? value
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, n)
    : ''
const recent = (at, now) => Number.isFinite(at) && at <= now + 5000 && now - at < 86400000
function extract(rows, now) {
  const result = new Map()
  for (const row of rows.slice(0, 50)) {
    const symbol = pumpMarket(row?.coinMint)
    const post = row?.position?.callout
    const perp = post?.perp
    if (
      !symbol ||
      row.chain_id !== 'hlcore:mainnet' ||
      post?.chain !== row.chain_id ||
      post.assetClass !== 'ASSET_CLASS_PERPETUAL' ||
      !perp ||
      !['long', 'short'].includes(perp.side) ||
      perp.closedAt !== null ||
      perp.closePx !== null
    )
      continue
    const at = typeof post.calloutTimestamp === 'string' ? Date.parse(post.calloutTimestamp) : NaN
    if (
      !recent(at, now) ||
      typeof post.calloutId !== 'string' ||
      !/^[a-zA-Z0-9:_-]{1,128}$/.test(post.calloutId)
    )
      continue
    const id = 'pump-' + post.calloutId
    const author = clean(row.position.userName, 48)
    if (!author || result.has(id)) continue
    result.set(id, {
      id,
      symbol,
      side: perp.side === 'long' ? 'Long' : 'Short',
      entry: Number.isFinite(perp.entryPx) && perp.entryPx > 0 ? perp.entryPx : null,
      author,
      at,
      text: clean(post.thesis, 280),
      url: 'https://pump.fun/',
    })
  }
  return [...result.values()].sort((a, b) => b.at - a.at)
}

export function createCallouts({ key, request = fetch, now = Date.now } = {}) {
  let snapshot, pending
  async function load() {
    let retry = 60000
    try {
      const response = await request(url, {
        headers: { Authorization: 'Bearer ' + key },
        signal: AbortSignal.timeout(3500),
        redirect: 'error',
        cache: 'no-store',
      })
      if (response.status === 429) {
        const seconds = Number(response.headers.get('Retry-After'))
        if (Number.isFinite(seconds)) retry = Math.min(3600000, Math.max(retry, seconds * 1000))
      }
      if (!response.ok) throw Error()
      const data = await response.json()
      if (!Array.isArray(data?.coins)) throw Error()
      const at = now()
      snapshot = { at, ttl: 60000, calls: extract(data.coins, at), pumpStatus: 'ready' }
    } catch {
      snapshot = { at: now(), ttl: retry, calls: [], pumpStatus: 'unavailable' }
    }
  }
  return async (symbol) => {
    if (!key) return { calls: [], pumpStatus: 'unconfigured' }
    const at = now()
    if (!snapshot || at < snapshot.at || at - snapshot.at >= snapshot.ttl) {
      pending ??= load().finally(() => {
        pending = undefined
      })
      await pending
    }
    const checked = now()
    return {
      pumpStatus: snapshot.pumpStatus,
      calls: snapshot.calls
        .filter((row) => (!symbol || row.symbol === symbol) && recent(row.at, checked))
        .slice(0, 12),
    }
  }
}
