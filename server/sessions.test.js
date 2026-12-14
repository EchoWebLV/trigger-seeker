import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionReader, tradingSession } from './sessions.js'
import { buildOrder, preview } from './phoenix.js'
import { freshQuote } from './freshness.js'
import { Social } from './social.js'
import { marketContext } from './copy.js'
import { createCopySources } from './copy-sources.js'
import assets from '../desktop/rwa-markets.json' with { type: 'json' }
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }

function equity(time) {
  return {
    ...pins.NVDA,
    symbol: 'NVDA',
    marketStatus: 'active',
    isolatedOnly: false,
    commodityMetadata: { isCommodity: true, status: 'active', isAfterHours: false, isReopen: false },
    metadata: { calendar: { nextMarketTransitionUtc: new Date(time + 120000).toISOString() } },
  }
}
test('only an exact active Phoenix session can enable live trades, including on transition boundaries', () => {
  const now = Date.now()
  const main = equity(now)
  assert.equal(tradingSession('NVDA', main, now).liveEnabled, true)
  assert.equal(tradingSession('NVDA', main, now + 75000).liveEnabled, false)
  for (const partial of [
    { marketStatus: 'halted' },
    { symbol: 'TSLA' },
    { ...pins.TSLA },
    { metadata: {} },
    { isolatedOnly: true },
    { commodityMetadata: null },
    ...[{ status: 'closed' }, { isAfterHours: true }, { isReopen: true }, { isCommodity: false }].map(
      (change) => ({ commodityMetadata: { ...main.commodityMetadata, ...change } }),
    ),
  ])
    assert.equal(tradingSession('NVDA', { ...main, ...partial }, now).liveEnabled, false)
  for (const symbol of ['SILVER', 'GOLD']) {
    assert.match(tradingSession(symbol, { ...main, symbol, ...pins[symbol] }, now).liveReason, /isolated/)
  }
})
test('concurrent readers share one session request and fail closed on missing markets and refresh failures', async () => {
  let at = Date.now(),
    calls = 0
  const get = createSessionReader({
    now: () => at,
    request: async () => {
      if (++calls === 1) return Response.json([equity(at)])
      throw Error('unavailable')
    },
  })
  const [a, b] = await Promise.all([get(), get()])
  assert.equal(calls, 1)
  assert.deepEqual(a, b)
  assert.equal(a.NVDA.liveEnabled, true)
  assert.equal(a.TSLA.liveEnabled, false)
  at += 30001
  assert.equal((await get()).NVDA.liveEnabled, false)
  assert.equal((await get()).NVDA.liveEnabled, false)
  assert.equal(calls, 2)
})
test('live preview checks fresh per-market session and quote before requesting an unsigned order', async () => {
  const now = Date.now()
  const client = {
    api: { markets: () => ({ getMarket: async () => ({ ...equity(now), commodityMetadata: null }) }) },
  }
  await assert.rejects(buildOrder(client, 'unused', { symbol: 'NVDA' }, 100), /session/)
  await assert.rejects(buildOrder(client, 'unused', { symbol: 'GOLD' }, 100), /isolated/)
  const market = {
    symbol: 'NVDA',
    liveEnabled: true,
    stale: true,
    mark: 100,
    markTime: now,
    price: 100,
    updated: now,
  }
  const feed = { list: async () => ({ markets: [market] }) }
  await assert.rejects(preview(feed, { address: 'unused' }, { symbol: 'NVDA' }), /fresh CoinGecko/)
  market.liveEnabled = false
  market.stale = false
  await assert.rejects(preview(feed, { address: 'unused' }, { symbol: 'NVDA' }), /session/)
})
test('a fresh crypto quote cannot authorize a stale equity fill or exit, and a valid equity position supports a thesis', (t) => {
  const store = new Social(':memory:')
  t.after(() => store.db.close())
  const me = store.issue().user
  const order = { symbol: 'NVDA', side: 'Long', usd: 500 }
  const fresh = { symbol: 'NVDA', price: 125, updated: Date.now() }
  const stale = [
    { ...fresh, symbol: 'SOL' },
    { ...fresh, stale: true },
  ]
  assert.equal(freshQuote({ ...fresh, updated: fresh.updated + 10000 }, fresh.updated), false)
  assert.throws(() => store.write('paper', me, order, stale), /Fresh price/)
  const { id } = store.write('paper', me, order, [fresh])
  assert.equal(store.positions('symbol', 'NVDA', stale)[0].unpriced, true)
  const { id: post } = store.write('post', me, { ...order, text: 'Watching the range', positionId: id })
  assert.ok(post)
  assert.throws(() => store.write('close', me, { id }, stale), /Fresh price/)
  store.write('close', me, { id }, [{ ...fresh, price: 130 }])
  assert.equal(store.positions('symbol', 'NVDA', [fresh])[0].pnl, 20)
})
test('HIP-3 discovery and rechecks use the same named dex, and a wrong dex cannot imply an exit', async () => {
  const wallet = '0x' + 'b'.repeat(40)
  const calls = []
  let positions = [{ position: { coin: 'xyz:NVDA', szi: '-5', entryPx: '150', positionValue: '730' } }]
  const sources = createCopySources(
    {},
    {
      request: async (url, options) => {
        if (url.includes('phoenix.trade')) return Response.json({ data: [] })
        const body = JSON.parse(options.body)
        calls.push(body)
        return Response.json(
          body.type === 'recentTrades'
            ? [
                { coin: 'NVDA', sz: '1000', px: '2', users: ['0x' + 'a'.repeat(40)] },
                { coin: 'xyz:NVDA', sz: '5', px: '146', users: [wallet] },
              ]
            : { time: Date.now(), assetPositions: positions },
        )
      },
    },
  )
  const list = await sources.scan('NVDA')
  assert.deepEqual(list.unavailable, [])
  assert.equal(list.items.length, 1)
  const item = list.items[0]
  assert.equal(item.symbol, 'NVDA')
  assert.equal(item.side, 'Short')
  assert.equal((await sources.lookup(item)).wallet, wallet)
  assert.deepEqual(calls, [
    { type: 'recentTrades', coin: 'xyz:NVDA' },
    ...Array(2).fill({ type: 'clearinghouseState', user: wallet, dex: 'xyz' }),
  ])
  positions[0].position.coin = 'NVDA'
  await assert.rejects(sources.lookup(item), /confirm/)
  positions = []
  assert.equal(await sources.lookup(item), null)
  for (const symbol of ['QQQ', 'SPY']) {
    assert.equal(assets[symbol].hyper, null)
    assert.deepEqual(await sources.scan(symbol), { items: [], unavailable: ['Hyperliquid'] })
  }
  assert.equal(calls.length, 5)
})
test('equity context differentiates tokenized reference from a venue mark and labels missing entry times', () => {
  const market = { symbol: 'AAPL', change: -1.5 }
  assert.match(marketContext(0, [], market), /tokenized price is down 1.50%/)
  const prices = Array.from({ length: 25 }, (_, i) => [(i + 1) * 3600000, 100 + i, 1000])
  assert.match(marketContext(25 * 3600000, prices, undefined, 'AAPL'), /Before entry, the tokenized price/)
})
