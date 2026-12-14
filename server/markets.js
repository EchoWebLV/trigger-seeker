import { strategies, backtest } from './analysis.js'
import { createPhoenixClient } from '@ellipsis-labs/rise'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'

export const universe = {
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
export const symbols = Object.keys(universe)
export { strategies, replay } from './analysis.js'
const H = 3600000
const reports = new WeakMap()
export function report(symbol, record) {
  if (!reports.has(record)) reports.set(record, backtest(symbol, record.data))
  return reports.get(record)
}

export function createFeed({ key, dir = 'data/cache', rpc, onSpot } = {}) {
  mkdirSync(dir, { recursive: true })
  const client = createPhoenixClient({
    rpcUrl: rpc || 'https://api.mainnet-beta.solana.com',
    exchangeMetadata: { stream: true },
  })
  const stats = new Map(),
    memory = new Map(),
    pending = new Map(),
    failed = new Map()
  let running = true
  async function stream() {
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
  async function cache(name, ttl, path, parse) {
    const file = dir + '/' + name + '.json'
    if (!memory.has(name))
      try {
        memory.set(name, JSON.parse(readFileSync(file, 'utf8')))
      } catch {}
    const prev = memory.get(name)
    const now = Date.now()
    const hourly = name.includes('_hourly_v2_')
    if (prev && now - prev.at < ttl && (!hourly || Math.floor(prev.at / H) === Math.floor(now / H)))
      return prev
    if (pending.has(name)) return pending.get(name)
    if (Date.now() - (failed.get(name) || 0) < 20e3) {
      if (prev) return prev
      throw Error('Market data unavailable')
    }
    const promise = (async () => {
      try {
        const demo = process.env.CG_DEMO === '1' || !key
        const url = 'https://' + (demo ? 'api' : 'pro-api') + '.coingecko.com/api/v3/' + path
        const res = await fetch(url, {
          headers: key ? { [demo ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key']: key } : {},
          redirect: 'error',
          signal: AbortSignal.timeout(8500),
        })
        if (!res.ok) throw Error('Request failed')
        const data = parse(await res.json())
        if (!data.length) throw Error('No data')
        const record = { at: Date.now(), data }
        memory.set(name, record)
        writeFileSync(file, JSON.stringify(record))
        return record
      } catch {
        failed.set(name, Date.now())
        if (prev) return prev
        throw Object.assign(Error('CoinGecko data is temporarily unavailable. Please retry.'), {
          status: 503,
        })
      } finally {
        pending.delete(name)
      }
    })()
    pending.set(name, promise)
    return promise
  }
  async function spotSnapshot() {
    const snapshot = await cache(
      'universe',
      55000,
      'coins/markets?vs_currency=usd&sparkline=true&precision=full&ids=' + Object.values(universe).join(','),
      (values) =>
        symbols
          .map((symbol) => {
            const item = values.find((o) => o.id === universe[symbol])
            if (!item?.current_price) return null
            return {
              symbol,
              name: item.name,
              price: item.current_price,
              change: item.price_change_percentage_24h || 0,
              volume: item.total_volume || 0,
              high: item.high_24h,
              low: item.low_24h,
              updated: Date.parse(item.last_updated) || 0,
              spark: item.sparkline_in_7d?.price?.slice(-48) || [],
            }
          })
          .filter(Boolean),
    )
    if (Date.now() - snapshot.at <= 150000) onSpot?.(snapshot.data, snapshot.at)
    return snapshot
  }
  function currentMarkets(snapshot) {
    const markets = snapshot.data.map((item) => {
      const s = stats.get(item.symbol),
        fresh = s && Math.abs(Date.now() - Number(s.timestamp)) < 20000
      return {
        ...item,
        mark: fresh ? s.markPrice : 0,
        funding: fresh ? s.currentFundingRate : 0,
        openInterest: fresh ? s.openInterest * s.markPrice : 0,
        markTime: fresh ? Number(s.timestamp) : 0,
      }
    })
    const stale = Date.now() - snapshot.at > 150000
    return { markets, updated: snapshot.at, stale }
  }
  async function list() {
    return currentMarkets(await spotSnapshot())
  }
  async function series(symbol, days) {
    if (!symbols.includes(symbol)) throw Object.assign(Error('Unknown market'), { status: 404 })
    return cache(
      symbol + (days === 30 ? '_hourly_v2_' : '') + days,
      days === 1 ? 150000 : 900000,
      'coins/' + universe[symbol] + '/market_chart?vs_currency=usd&days=' + days + '&precision=full',
      (raw) => {
        const volumes = new Map(raw.total_volumes || [])
        const rows = raw.prices.filter(([ts, p]) => Number.isFinite(ts) && Number.isFinite(p) && p > 0)
        return days === 30 ? rows.map(([t, x]) => [t, x, volumes.get(t) ?? null]) : rows
      },
    )
  }
  async function room(symbol, range) {
    const [snapshot, base, extra] = await Promise.all([
      spotSnapshot(),
      series(symbol, 30),
      range === '1D' ? series(symbol, 1) : null,
    ])
    // Chart requests can outlive a Phoenix mark. Read the stream after all requests finish.
    const all = currentMarkets(snapshot)
    const market = all.markets.find((m) => m.symbol === symbol)
    if (!market) throw Object.assign(Error('This market has no available quote'), { status: 503 })
    const cutoff = Date.now() - { '1D': 24, '1W': 168, '1M': 720 }[range] * H
    const history = (extra || base).data
    const visible = history.filter(([ts]) => ts >= cutoff)
    const chart = (
      visible.length >= 2
        ? visible
        : history.filter(([ts]) => ts >= cutoff - (Date.now() - (extra || base).at))
    ).map((point) => point.slice(0, 2))
    if (market.updated > chart.at(-1)?.[0]) chart.push([market.updated, market.price])
    return {
      market,
      chart,
      updated: all.updated,
      stale:
        all.stale ||
        Date.now() - market.updated > 6 * 60000 ||
        Date.now() - base.at > H ||
        Date.now() - (extra || base).at > H,
      strategies: strategies(symbol, base.data, market.price, Date.now(), market.mark, market.volume).map(
        (s) => ({ ...s, score: report(symbol, base)[s.id].score }),
      ),
      markets: all.markets,
    }
  }
  return {
    list,
    room,
    series,
    client,
    dispose() {
      running = false
      client.dispose()
    },
  }
}
