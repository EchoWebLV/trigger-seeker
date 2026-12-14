import { strategies, backtest } from './analysis.js'
import { freshQuote, freshSnapshot } from './freshness.js'
import { createMarketReader } from './sessions.js'
import { createPhoenixClient } from '@ellipsis-labs/rise'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assets from '../desktop/rwa-markets.json' with { type: 'json' }

const coins = {
  SOL: 'solana',
  BTC: 'bitcoin',
  ETH: 'ethereum',
  HYPE: 'hyperliquid',
  JUP: 'jupiter-exchange-solana',
  SKR: 'seeker',
  PUMP: 'pump-fun',
  RAY: 'raydium',
  JTO: 'jito-governance-token',
  SUI: 'sui',
  DOGE: 'dogecoin',
  XRP: 'ripple',
  LINK: 'chainlink',
  AVAX: 'avalanche-2',
  ZEC: 'zcash',
  FARTCOIN: 'fartcoin',
  TAO: 'bittensor',
  AAVE: 'aave',
  NEAR: 'near',
  ORCA: 'orca',
}
export const coinSymbols = Object.keys(coins)
const assetSymbols = Object.keys(assets)
const assetTypes = { Stocks: 'stock', ETFs: 'etf', Commodities: 'commodity' }
export const universe = {
  ...coins,
  ...Object.fromEntries(assetSymbols.map((symbol) => [symbol, assets[symbol].id])),
}
export const symbols = Object.keys(universe)
export { strategies, replay } from './analysis.js'
const H = 3600000
const positive = (n) => Number.isFinite(n) && n > 0
const timestamp = (t, now) => Number.isSafeInteger(t) && t > 0 && t <= now
const unavailable = () =>
  Object.assign(Error('CoinGecko data is temporarily unavailable. Please retry.'), { status: 503 })
function stale(item, at, now) {
  return !freshSnapshot(at, now) || !freshQuote(item, now)
}

function parseQuotes(family, values) {
  const rows = []
  const now = Date.now()
  for (const symbol of family) {
    const asset = assets[symbol]
    const matches = values.filter((o) => o?.id === universe[symbol])
    const item = matches[0]
    if (matches.length !== 1 || item.symbol !== (asset?.ticker ?? symbol.toLowerCase())) continue
    if (asset && item.asset_type !== assetTypes[asset.category]) continue
    const quote = asset ? item.tokenized_market_data : item
    if (!positive(quote?.current_price)) continue
    const updated = typeof quote.last_updated === 'string' ? Date.parse(quote.last_updated) : NaN
    if (!timestamp(updated, now)) continue
    const spark = quote.sparkline_in_7d?.price
    rows.push({
      symbol,
      name: asset?.name ?? item.name,
      price: quote.current_price,
      change: Number.isFinite(quote.price_change_percentage_24h) ? quote.price_change_percentage_24h : null,
      volume: Number.isFinite(quote.total_volume) && quote.total_volume >= 0 ? quote.total_volume : null,
      high: positive(quote.high_24h) ? quote.high_24h : null,
      low: positive(quote.low_24h) ? quote.low_24h : null,
      updated,
      spark: Array.isArray(spark) ? spark.slice(-48).filter(positive) : [],
    })
  }
  return rows
}

function parseHistory(raw, asset, days) {
  const prices = asset ? raw.tokenized_prices : raw.prices
  const totals = asset ? raw.tokenized_total_volumes : raw.total_volumes
  const volumes = new Map(Array.isArray(totals) ? totals.filter(Array.isArray) : [])
  const now = Date.now()
  const rows = []
  for (const point of prices) {
    if (!Array.isArray(point)) continue
    const [ts, price] = point
    if (!timestamp(ts, now) || ts < now - (days + 1) * 24 * H || !positive(price)) continue
    if (ts <= rows.at(-1)?.[0]) throw Error('Out-of-order history')
    const volume = volumes.get(ts)
    rows.push(days === 30 ? [ts, price, positive(volume) ? volume : null] : [ts, price])
  }
  if (rows.length < 2) throw Error('No price history')
  return rows
}

function staleHistory(record, now, intraday = false) {
  const latest = record.data.at(-1)[0]
  const cutoff = intraday ? now : Math.floor(now / H) * H
  return !timestamp(record.at, now) || now - record.at > H || !timestamp(latest, now) || latest < cutoff - H
}

const reports = new WeakMap()
export function report(symbol, record) {
  if (!reports.has(record)) reports.set(record, backtest(symbol, record.data))
  return reports.get(record)
}

export function createFeed({
  key,
  dir = 'data/cache',
  rpc,
  onSpot,
  request = fetch,
  client = createPhoenixClient({
    rpcUrl: rpc || 'https://api.mainnet-beta.solana.com',
    exchangeMetadata: { stream: true },
  }),
} = {}) {
  mkdirSync(dir, { recursive: true })
  const { sessions: session, sizing, guideSizing } = createMarketReader({ request })
  const stats = new Map(),
    memory = new Map(),
    pending = new Map(),
    failed = new Map()
  let running = true
  async function stream() {
    if (!running) return
    try {
      for await (const batch of client.streams.marketStatsV2(symbols)) {
        for (const { symbol, stats: datum } of batch.stats) stats.set(symbol, datum)
      }
    } catch {
      if (running) console.warn('Phoenix stream unavailable. Retrying.')
    }
    if (running) setTimeout(stream, 5000).unref()
  }
  stream()
  async function cache(name, ttl, path, parse, validRow) {
    const file = dir + '/' + name + '.json'
    const now = Date.now()
    if (!memory.has(name))
      try {
        const record = JSON.parse(readFileSync(file, 'utf8'))
        if (
          timestamp(record.at, now) &&
          Array.isArray(record.data) &&
          record.data.length &&
          record.data.every(validRow)
        )
          memory.set(name, record)
      } catch {}
    const prev = memory.get(name)
    const hourly = name.includes('_hourly_v2_')
    if (prev && now - prev.at < ttl && (!hourly || Math.floor(prev.at / H) === Math.floor(now / H)))
      return prev
    if (pending.has(name)) return pending.get(name)
    if (Date.now() - (failed.get(name) || 0) < 20e3) {
      if (prev) return prev
      throw unavailable()
    }
    const promise = (async () => {
      try {
        const demo = process.env.CG_DEMO === '1' || !key
        const url = 'https://' + (demo ? 'api' : 'pro-api') + '.coingecko.com/api/v3/' + path
        const res = await request(url, {
          headers: key ? { [demo ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key']: key } : {},
          redirect: 'error',
          signal: AbortSignal.timeout(8500),
        })
        if (!res.ok) throw Error('Request failed')
        const data = parse(await res.json())
        if (!data.length) throw Error('No data')
        const record = { at: Date.now(), data }
        memory.set(name, record)
        // A full or read-only cache must not invalidate an otherwise fresh response.
        try {
          writeFileSync(file, JSON.stringify(record))
        } catch {}
        return record
      } catch {
        failed.set(name, Date.now())
        if (prev) return prev
        throw unavailable()
      }
    })()
    pending.set(name, promise)
    try {
      return await promise
    } finally {
      pending.delete(name)
    }
  }
  // Settle each family with its own observation time, even if the other feed is down.
  async function quotes(name, family, path) {
    const snapshot = await cache(
      name,
      55000,
      path,
      (values) => parseQuotes(family, values),
      (row) =>
        family.includes(row?.symbol) &&
        positive(row.price) &&
        timestamp(row.updated, Date.now()) &&
        Array.isArray(row.spark),
    ).catch(() => null)
    if (!snapshot) return null
    const now = Date.now()
    const fresh = snapshot.data.filter((item) => !stale(item, snapshot.at, now))
    if (fresh.length) onSpot?.(fresh, snapshot.at)
    return snapshot
  }
  function cryptoQuotes() {
    return quotes(
      'universe',
      coinSymbols,
      'coins/markets?vs_currency=usd&sparkline=true&precision=full&ids=' + Object.values(coins).join(','),
    )
  }
  async function spotSnapshot() {
    const [crypto, rwa, sessions] = await Promise.all([
      cryptoQuotes(),
      quotes(
        'rwa_universe',
        assetSymbols,
        'rwas/markets?ids=' + assetSymbols.map((symbol) => universe[symbol]).join(',') + '&sparkline=true',
      ),
      session(),
    ])
    if (!crypto && !rwa) throw unavailable()
    return { crypto, rwa, sessions }
  }
  function currentMarkets({ crypto, rwa, sessions }) {
    const now = Date.now()
    const markets = [crypto, rwa].filter(Boolean).flatMap(({ data, at }) =>
      data.map((item) => {
        const asset = assets[item.symbol]
        const s = stats.get(item.symbol),
          fresh = s && positive(s.markPrice) && Math.abs(now - Number(s.timestamp)) < 20000
        return {
          ...item,
          fetchedAt: at,
          category: asset?.category ?? 'Crypto',
          ...(asset ? sessions[item.symbol] : { liveEnabled: true }),
          stale: stale(item, at, now),
          mark: fresh ? s.markPrice : 0,
          funding: fresh ? s.currentFundingRate : 0,
          openInterest: fresh ? s.openInterest * s.markPrice : 0,
          markTime: fresh ? Number(s.timestamp) : 0,
        }
      }),
    )
    const updated = Math.max(crypto?.at ?? 0, rwa?.at ?? 0)
    return { markets, updated, stale: markets.every((market) => market.stale) }
  }
  async function list() {
    return currentMarkets(await spotSnapshot())
  }
  async function series(symbol, days) {
    if (!symbols.includes(symbol)) throw Object.assign(Error('Unknown market'), { status: 404 })
    if (!Number.isSafeInteger(days) || days < 1)
      throw Object.assign(Error('Unknown time range'), { status: 400 })
    const asset = assets[symbol]
    return cache(
      (asset ? 'rwa_' : '') + symbol + (days === 30 ? '_hourly_v2_' : '') + days,
      days === 1 ? 150000 : 900000,
      asset
        ? 'rwas/' + asset.id + '/market_chart?days=' + days
        : 'coins/' + universe[symbol] + '/market_chart?vs_currency=usd&days=' + days + '&precision=full',
      (raw) => parseHistory(raw, asset, days),
      (row, i, rows) =>
        Array.isArray(row) &&
        timestamp(row[0], Date.now()) &&
        positive(row[1]) &&
        (i === 0 || row[0] > rows[i - 1][0]),
    )
  }
  async function room(symbol, range, { cryptoOnly = false } = {}) {
    const [snapshot, base, extra] = await Promise.all([
      cryptoOnly ? cryptoQuotes().then((crypto) => ({ crypto })) : spotSnapshot(),
      series(symbol, 30),
      range === '1D' ? series(symbol, 1) : null,
    ])
    // Chart requests can outlive a Phoenix mark. Read the stream after all requests finish.
    const all = currentMarkets(snapshot)
    const market = all.markets.find((m) => m.symbol === symbol)
    if (!market) throw Object.assign(Error('This market has no available quote'), { status: 503 })
    const now = Date.now()
    const cutoff = now - { '1D': 24, '1W': 168, '1M': 720 }[range] * H
    const history = (extra || base).data
    const visible = history.filter(([ts]) => ts >= cutoff)
    const chart = (
      visible.length >= 2 ? visible : history.filter(([ts]) => ts >= cutoff - (now - (extra || base).at))
    ).map((point) => point.slice(0, 2))
    if (market.updated > chart.at(-1)?.[0]) chart.push([market.updated, market.price])
    return {
      market,
      chart,
      updated: (assets[symbol] ? snapshot.rwa : snapshot.crypto).at,
      stale: market.stale || staleHistory(base, now) || (!!extra && staleHistory(extra, now, true)),
      strategies: strategies(symbol, base.data, market.price, now, market.mark, market.volume).map((s) => ({
        ...s,
        score: report(symbol, base)[s.id].score,
      })),
      markets: all.markets,
    }
  }
  return {
    list,
    // Home shares the regular spot cache without waiting for stocks or market sessions.
    crypto: async () => currentMarkets({ crypto: await cryptoQuotes() }),
    sizing,
    guideSizing,
    room,
    series,
    client,
    dispose() {
      running = false
      client.dispose()
    },
  }
}
