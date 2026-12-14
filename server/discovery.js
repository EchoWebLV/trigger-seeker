import bs58 from 'bs58'
import { check } from './social.js'

function isKey(value) {
  return (
    typeof value === 'string' &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) &&
    bs58.decode(value).length === 32
  )
}
function numeric(value, signed = false) {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) && (signed || n >= 0) ? n : null
}
const label = (v, max) =>
  typeof v === 'string'
    ? v
        .replace(/[\p{Cc}\p{Cf}]/gu, '')
        .trim()
        .slice(0, max)
    : ''

// A mint can be the quote token in its largest pool. h24 price change describes
// the pool's base, and buys/sells in the quote asset point the other way.
export function poolsFor(doc, mint) {
  const tokens = new Map(
    (doc.included || []).filter((t) => t?.type === 'token').map((t) => [t.id, t.attributes]),
  )
  const items = []
  const seen = new Set()
  for (const pool of doc.data) {
    const p = pool?.attributes
    if (pool?.type !== 'pool' || !isKey(p?.address)) continue
    const baseId = pool.relationships?.base_token?.data?.id
    const quoteId = pool.relationships?.quote_token?.data?.id
    const isQuote = !!mint && quoteId === 'solana_' + mint && baseId !== 'solana_' + mint
    const id = isQuote ? quoteId : baseId
    const info = tokens.get(id)
    if (
      !isKey(info?.address) ||
      id !== 'solana_' + info.address ||
      (mint && mint !== info.address) ||
      seen.has(info.address)
    )
      continue
    const price = numeric(isQuote ? p.quote_token_price_usd : p.base_token_price_usd)
    if (!(price > 0)) continue
    const tx = p.transactions?.h24
    seen.add(info.address)
    items.push({
      mint: info.address,
      symbol: label(info.symbol, 20) || 'Unknown',
      name: label(info.name, 70) || 'Unnamed token',
      pool: p.address,
      price,
      change: isQuote ? null : numeric(p.price_change_percentage?.h24, true),
      volume: numeric(p.volume_usd?.h24),
      liquidity: numeric(p.reserve_in_usd),
      buys: numeric(isQuote ? tx?.sells : tx?.buys),
      sells: numeric(isQuote ? tx?.buys : tx?.sells),
    })
  }
  return items
}

export function discovery({ key, request = fetch }) {
  const cache = new Map(),
    pending = new Map()
  // Bound distinct mint queries even if search is spammed from multiple clients.
  let minute = 0,
    count = 0
  return async function lookup(mint = '') {
    if (mint) check(isKey(mint), 'Use the full Solana token mint address.')
    const last = cache.get(mint),
      now = Date.now()
    if (last && now - last.updated < 90000) return last
    if (pending.has(mint)) return pending.get(mint)
    if (minute !== Math.floor(now / 60000)) {
      minute = Math.floor(now / 60000)
      count = 0
    }
    if (mint) check(++count <= 20 && pending.size < 8, 'Mint lookup is busy. Try again shortly.', 429)
    const path = mint ? 'tokens/' + mint + '/pools' : 'trending_pools'
    const demo = process.env.CG_DEMO === '1' || !key
    const url =
      'https://' +
      (demo ? 'api' : 'pro-api') +
      '.coingecko.com/api/v3/onchain/networks/solana/' +
      path +
      '?include=base_token,quote_token'
    const task = (async () => {
      try {
        const res = await request(url, {
          headers: key ? { [demo ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key']: key } : {},
          redirect: 'error',
          signal: AbortSignal.timeout(7000),
        })
        if (!res.ok && !(mint && res.status === 404)) throw Error('provider unavailable')
        const items = res.ok ? poolsFor(await res.json(), mint) : []
        const record = { items, updated: Date.now(), stale: false }
        cache.delete(mint)
        if (cache.size >= 350) cache.delete(cache.keys().next().value)
        cache.set(mint, record)
        return record
      } catch {
        if (last && Date.now() - last.updated < 15 * 60000) return { ...last, stale: true }
        check(false, 'CoinGecko pool data is temporarily unavailable.', 503)
      }
    })()
    pending.set(mint, task)
    try {
      return await task
    } finally {
      pending.delete(mint)
    }
  }
}
