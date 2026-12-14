import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coinSymbols, createFeed, symbols, universe } from './markets.js'
import { homeScanner } from './home.js'
import { scanner } from './signals.js'
import { freshQuote } from './freshness.js'
import { copyService } from './copy.js'
import { Social } from './social.js'
import assets from '../desktop/rwa-markets.json' with { type: 'json' }
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }
import logos from '../public/icons/sources.json' with { type: 'json' }

const H = 3600000
const start = Date.parse('2026-12-14T14:30:00Z')
const iso = (ms = Date.now()) => new Date(ms).toISOString()
const coin = () => ({ id: 'solana', symbol: 'sol', name: 'Solana', current_price: 90, last_updated: iso() })
function reference(symbol, metrics = {}) {
  const { id, ticker, category } = assets[symbol]
  return {
    id,
    symbol: ticker,
    asset_type: { Stocks: 'stock', ETFs: 'etf', Commodities: 'commodity' }[category],
    current_price: 999,
    tokenized_market_data: { current_price: 129, total_volume: 100, last_updated: iso(), ...metrics },
  }
}
function history(days) {
  const step = days === 1 ? H / 12 : H
  const end = Math.floor(Date.now() / step) * step - step
  const rows = Array.from({ length: (days * 24 * H) / step }, (_, i) => [
    end - i * step,
    128 - i / 100,
  ]).reverse()
  return {
    tokenized_prices: rows,
    tokenized_total_volumes: rows.map(([time]) => [time, 50]),
    prices: rows.map(([time]) => [time, 999]),
    total_volumes: rows.map(([time]) => [time, 999]),
  }
}
function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const dir = mkdtempSync(join(tmpdir(), 'trigger-markets-'))
  const settled = [],
    requests = []
  const sources = {
    coins: () => [coin()],
    rwas: () => [reference('NVDA')],
    chart: history,
    sessions: () => [],
  }
  async function request(url, options) {
    const parsed = new URL(url)
    requests.push({ parsed, options })
    if (parsed.hostname === 'perp-api.phoenix.trade') return Response.json(sources.sessions())
    const [, , , family, endpoint] = parsed.pathname.split('/')
    return Response.json(
      endpoint === 'markets' ? sources[family]() : sources.chart(Number(parsed.searchParams.get('days'))),
    )
  }
  const client = {
    streams: {
      async *marketStatsV2() {
        yield {
          stats: [
            {
              symbol: 'NVDA',
              stats: { timestamp: start, markPrice: 130, currentFundingRate: 0.01, openInterest: 5 },
            },
          ],
        }
      },
    },
    dispose() {},
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function open() {
    const feed = createFeed({
      key: 'test-key',
      client,
      dir,
      request,
      onSpot: (rows, at) => settled.push({ symbols: rows.map((m) => m.symbol), at }),
    })
    t.after(() => feed.dispose())
    return feed
  }
  return { feed: open(), open, sources, settled, requests }
}

test('Home reads only crypto quotes and shares the next full market request', async (t) => {
  const { feed, requests } = setup(t)
  const crypto = await feed.crypto()
  assert.equal(crypto.markets.length, 1)
  assert.equal(crypto.markets[0].symbol, 'SOL')
  assert.equal(crypto.markets[0].category, 'Crypto')
  assert.deepEqual(
    requests.map((r) => r.parsed.pathname),
    ['/api/v3/coins/markets'],
  )
  const full = await feed.list()
  assert.deepEqual(full.markets[0], crypto.markets[0])
  assert.equal(requests.length, 3)
})

test('Home setup coverage uses only the 20 crypto charts and does not wait on stock quotes or sessions', async (t) => {
  const { feed, sources, requests } = setup(t)
  sources.coins = () => coinSymbols.map((s) => ({ ...coin(), id: universe[s], symbol: s.toLowerCase() }))
  sources.rwas = () => {
    throw Error('unavailable tokenized prices')
  }
  sources.chart = () => history(2)
  const db = new Social(':memory:')
  t.after(() => db.db.close())
  const home = await homeScanner(feed, db)()
  assert.equal(home.total, 20)
  assert.equal(home.scanned, 20)
  assert.equal(requests.length, 21)
  assert.ok(requests.every(({ parsed }) => parsed.pathname.startsWith('/api/v3/coins/')))
  const full = await scanner(feed, db, symbols)()
  assert.equal(full.total, 42)
  assert.equal(full.scanned, 20)
  assert.ok(requests.some(({ parsed }) => parsed.pathname.startsWith('/api/v3/rwas/')))
})

test('registry and logo provenance cover the same 42 markets', () => {
  assert.equal(symbols.length, 42)
  assert.deepEqual(Object.keys(logos).sort(), [...symbols].sort())
  for (const symbol of symbols) {
    const { id, file, source, sha256 } = logos[symbol]
    assert.equal(universe[symbol], id)
    if (assets[symbol]) assert.equal(file, symbol + '.png')
    assert.equal(new URL(source).origin, 'https://coin-images.coingecko.com')
    const bytes = readFileSync(new URL('../public/icons/' + file, import.meta.url))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256)
  }
})

test('separate ID lists, CoinGecko-only credentials and distinct Phoenix marks and sessions', async (t) => {
  const { feed, sources, requests } = setup(t)
  sources.rwas = () => [
    reference('GOLD'),
    reference('SPY'),
    reference('NVDA', { sparkline_in_7d: { price: [125, 0, null, 127] } }),
  ]
  sources.sessions = () => [
    {
      ...pins.NVDA,
      symbol: 'NVDA',
      marketStatus: 'active',
      isolatedOnly: false,
      commodityMetadata: { isCommodity: true, status: 'active', isAfterHours: false, isReopen: false },
      metadata: { calendar: { nextMarketTransitionUtc: iso(start + H) } },
    },
  ]
  const [{ markets }] = await Promise.all([feed.list(), feed.list()])
  assert.deepEqual(
    markets.map((m) => [m.symbol, m.category, m.liveEnabled]),
    [
      ['SOL', 'Crypto', true],
      ['NVDA', 'Stocks', true],
      ['SPY', 'ETFs', false],
      ['GOLD', 'Commodities', false],
    ],
  )
  const [, nvidia, spy, gold] = markets
  assert.equal(nvidia.price, 129)
  assert.equal(nvidia.name, 'NVIDIA')
  assert.equal(nvidia.mark, 130)
  assert.equal(nvidia.change, null)
  assert.deepEqual(nvidia.spark, [125, 127])
  assert.deepEqual(spy.spark, [])
  assert.match(gold.liveReason, /isolated/)
  assert.equal(requests.length, 3)
  for (const { parsed, options } of requests) {
    assert.equal(options.redirect, 'error')
    assert(!parsed.href.includes('test-key'))
    if (parsed.hostname === 'perp-api.phoenix.trade') {
      assert.equal(options.headers, undefined)
      continue
    }
    const demo = process.env.CG_DEMO === '1'
    assert.equal(parsed.hostname, demo ? 'api.coingecko.com' : 'pro-api.coingecko.com')
    assert.deepEqual(options.headers, { [demo ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key']: 'test-key' })
    const rwa = parsed.pathname.includes('/rwas/')
    assert.deepEqual(
      parsed.searchParams.get('ids').split(','),
      symbols.filter((s) => !!assets[s] === rwa).map((s) => universe[s]),
    )
    assert.equal(parsed.searchParams.get('sparkline'), 'true')
  }
})

test('malformed or ambiguous identities, prices and timestamps cannot trigger exits', async (t) => {
  const { feed, sources, settled } = setup(t)
  sources.coins = () => []
  sources.rwas = () => [
    reference('NVDA'),
    { ...reference('TSLA'), symbol: 'nvda' },
    { ...reference('META'), asset_type: 'etf' },
    { ...reference('GOLD'), tokenized_market_data: null },
    reference('AMD', { current_price: 0 }),
    reference('AAPL', { current_price: '123' }),
    reference('QQQ', { last_updated: iso(start + H) }),
    reference('SPY', { last_updated: null }),
    reference('TSM'),
    reference('TSM'),
    reference('SILVER', { last_updated: iso(start - 360000) }),
  ]
  const { markets, stale } = await feed.list()
  assert.equal(stale, false)
  assert.deepEqual(
    markets.map(({ symbol, stale }) => [symbol, stale]),
    [
      ['NVDA', false],
      ['SILVER', true],
    ],
  )
  assert.deepEqual(settled, [{ symbols: ['NVDA'], at: start }])
})

test('cache times and settlement remain independent after a restart during an outage', async (t) => {
  const { feed, open, sources, settled } = setup(t)
  await feed.list()
  t.mock.timers.tick(150001)
  sources.rwas = () => {
    throw Error('offline')
  }
  settled.length = 0
  const restarted = open()
  const { market, markets, updated, stale } = await restarted.room('NVDA', '1M')
  assert.equal(market.stale, true)
  assert.equal(market.fetchedAt, start)
  assert.equal(markets[0].fetchedAt, Date.now())
  assert.equal(market.mark, 0)
  assert.equal(updated, start)
  assert.equal(stale, true)
  assert.equal(markets[0].stale, false)
  assert.deepEqual(settled, [{ symbols: ['SOL'], at: Date.now() }])
  t.mock.timers.tick(150001)
  sources.coins = sources.rwas
  assert.equal((await restarted.list()).stale, true)
  assert.equal(settled.length, 1)
})

test('freshness rechecks each cache timestamp, provider time and tolerated clock skew', () => {
  const quote = { price: 129, updated: start }
  assert.equal(freshQuote(quote, start), true)
  for (const fetchedAt of [start - 150000, start + 5000])
    assert.equal(freshQuote({ ...quote, fetchedAt }, start), true)
  for (const fetchedAt of [start - 150001, start + 5001, null, NaN, String(start)])
    assert.equal(freshQuote({ ...quote, fetchedAt }, start), false)
  for (const updated of [start - 360000, start + 5001])
    assert.equal(freshQuote({ ...quote, fetchedAt: start, updated }, start), false)
})

test('a slow copy lookup cannot fill an expired NVDA quote alongside fresh SOL', async (t) => {
  const { feed, sources } = setup(t)
  await feed.list()
  t.mock.timers.tick(149000)
  sources.rwas = () => {
    throw Error('offline')
  }
  const snapshot = await feed.list()
  assert.equal(snapshot.stale, false)
  assert.equal(snapshot.markets.find((m) => m.symbol === 'NVDA').stale, false)
  const store = new Social(':memory:')
  t.after(() => store.db.close())
  const user = store.issue().user
  const source = {
    venue: 'Phoenix',
    symbol: 'NVDA',
    wallet: 'A'.repeat(44),
    origin: 'owned-source',
    side: 'Long',
    size: 10,
    entry: 128,
    usd: 1290,
    opened: start,
    observed: Date.now(),
  }
  const positions = {
    scan: async () => ({ items: [source], unavailable: [] }),
    lookup: async () => source,
  }
  const service = copyService(store, { ...feed, list: async () => snapshot }, positions)
  const [item] = (await service.list('NVDA', user)).items
  const order = { symbol: 'NVDA', side: 'Long', copyId: item.id, usd: 50 }
  const verified = await service.verify(order)
  const delayed = Promise.withResolvers()
  positions.lookup = () => delayed.promise
  const confirmation = service.verify(order)
  t.mock.timers.tick(2500)
  delayed.resolve({ ...source, observed: Date.now() })
  await assert.rejects(confirmation, { status: 503, message: 'Fresh reference price unavailable.' })
  assert.throws(() => service.paper(user, order, verified), { status: 503 })
  assert.equal(store.all('SELECT * FROM position').length, 0)
})

test('an unavailable family does not prevent independent quotes and settlements', async (t) => {
  const { feed, sources, settled } = setup(t)
  sources.rwas = () => {
    throw Error('offline')
  }
  const { markets } = await feed.list()
  assert.deepEqual(
    markets.map((m) => m.symbol),
    ['SOL'],
  )
  assert.deepEqual(settled, [{ symbols: ['SOL'], at: start }])
  await assert.rejects(feed.room('NVDA', '1M'), { status: 503 })
})

test('1D, 1W and 1M use real tokenized points, matching volume and one shared monthly history', async (t) => {
  const { feed, requests } = setup(t)
  const rooms = await Promise.all(['1D', '1W', '1M'].map((range) => feed.room('NVDA', range)))
  assert.deepEqual(
    rooms.map((r) => r.chart.length),
    [289, 168, 720],
  )
  for (const room of rooms) {
    assert.equal(room.stale, false)
    assert.equal(room.strategies.length, 4)
    assert.equal(room.strategies[0].indicators.volumeRatio, 2)
    assert.deepEqual(room.chart.at(-1), [start, 129])
    assert(room.chart.every(([, price]) => price <= 129))
  }
  assert.deepEqual(
    requests
      .filter(({ parsed }) => parsed.pathname.endsWith('/market_chart'))
      .map(({ parsed }) => parsed.pathname + parsed.search)
      .sort(),
    ['/api/v3/rwas/nvidia/market_chart?days=1', '/api/v3/rwas/nvidia/market_chart?days=30'],
  )
  const crypto = await feed.room('SOL', '1M')
  assert.equal(crypto.chart[0][1], 999)
})

test('missing history never falls back to another price type, and old samples block trading', async (t) => {
  const { feed, sources } = setup(t)
  sources.chart = () => ({ prices: history(30).prices })
  await assert.rejects(feed.series('NVDA', 30), { status: 503 })
  t.mock.timers.tick(20001)
  sources.chart = () => ({ tokenized_prices: history(30).tokenized_prices.slice(0, -3) })
  const room = await feed.room('NVDA', '1M')
  assert.equal(room.stale, true)
  assert.equal(room.market.stale, false)
  assert.deepEqual(room.strategies, [])
})
