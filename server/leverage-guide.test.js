import test from 'node:test'
import assert from 'node:assert/strict'
import { guidePlans } from './leverage-guide.js'
import { createMarketReader } from './sessions.js'
import { scanner } from './signals.js'
import { Social } from './social.js'
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }

const now = 1800000000000
function fixture(side = 'Long', name = 'Momentum') {
  const d = side === 'Long' ? 1 : -1
  const market = {
    symbol: 'SOL',
    volume: 100,
    price: 100,
    mark: 100,
    updated: now,
    fetchedAt: now,
    markTime: now,
    stale: false,
    liveEnabled: true,
  }
  const plan = {
    name,
    id: 'SOL-' + name.toLowerCase(),
    side,
    status: 'Triggered',
    signalId: 'signal',
    started: now - 5000,
    expires: now + 120000,
    entry: 100,
    limit: 100 - d * 0.03,
    stop: 100 - d * 0.5,
    target: 100 + d,
    indicators: { ema9: 100 + d * 0.4, ema21: 100, volumeRatio: 1.5, rsi: d > 0 ? 62 : 38, volatility: 0.5 },
  }
  const room = { market, markets: [market], updated: now, stale: false, strategies: [plan] }
  const config = {
    symbol: 'SOL',
    asOf: now,
    baseLotsDecimals: pins.SOL.baseLotsDecimals,
    tiers: [{ maxLeverage: 20, maxSizeBaseLots: 1e6 }],
  }
  const feed = { guideSizing: () => config, room: async () => room }
  const read = () => guidePlans(feed, room, [plan], now)[0].leverageGuide
  return { room, market, plan, indicators: plan.indicators, config, feed, read }
}

test('directional signal strength ranges from 3× to 10× and ignores viewer and backtest data', () => {
  for (const side of ['Long', 'Short']) {
    const { plan, read, indicators } = fixture(side)
    assert.deepEqual(read(), {
      strength: 'Very strong',
      leverage: 10,
      cap: null,
      stopPct: 0.5,
      reason: '1.50× volume · RSI ' + indicators.rsi + ' · Trend aligned',
      expires: now + 60000,
    })
    plan.score = { winRate: 0 }
    plan.conviction = { phoenix: 1000, paper: 12000 }
    assert.equal(read().leverage, 10)
    const long = side === 'Long'
    indicators.ema9 = long ? 99 : 101
    assert.equal(read().leverage, 8)
    indicators.ema9 = long ? 100.175 : 99.825
    assert.equal(read().leverage, 9)
    indicators.ema9 = long ? 100.35 : 99.65
    assert.equal(read().leverage, 10)
    Object.assign(indicators, { ema9: long ? 100.08 : 99.92, rsi: long ? 54 : 46, volumeRatio: 0.9 })
    assert.equal(read().strength, 'Base')
    assert.equal(read().leverage, 3)
    for (const [volumeRatio, leverage] of [
      [1, 4],
      [1.25, 5],
      [1.5, 6],
    ]) {
      indicators.volumeRatio = volumeRatio
      assert.equal(read().leverage, leverage)
    }
    assert.equal(read().strength, 'Moderate')
    indicators.rsi = long ? 55 : 45
    assert.equal(read().leverage, 7)
    assert.equal(read().strength, 'Strong')
    indicators.rsi = long ? 60 : 40
    assert.equal(read().leverage, 8)
    indicators.rsi = long ? 72 : 28
    assert.equal(read().leverage, 7)
    indicators.rsi = long ? 73 : 27
    assert.equal(read().leverage, 6)
    Object.assign(indicators, { volatility: 0.1, ema9: long ? 100.15 : 99.85 })
    assert.equal(read().leverage, 7)
    indicators.volatility = 1
    assert.equal(read().leverage, 6)
  }
})

test('reversals use stretched RSI against the proposed direction without trend points', () => {
  for (const side of ['Long', 'Short']) {
    const { indicators, read } = fixture(side, 'Reversal')
    indicators.volumeRatio = 1.25
    indicators.rsi = side === 'Short' ? 69 : 31
    assert.equal(read().leverage, 6)
    indicators.rsi = side === 'Short' ? 75 : 25
    assert.equal(read().leverage, 7)
    assert.match(read().reason, /Stretched RSI/)
    indicators.ema9 = indicators.ema21
    assert.equal(read().leverage, 7)
    indicators.rsi = 50
    assert.equal(read(), undefined)
  }
})

test('stop and venue caps preserve raw strength, reject wide stops and check both lot roundings', () => {
  const { plan, config, read, market } = fixture()
  Object.assign(plan, { stop: 99, limit: 99.5 })
  assert.equal(read().leverage, 6)
  assert.equal(read().strength, 'Very strong')
  assert.equal(read().stopPct, 1)
  assert.equal(read().cap, 'stop')
  config.tiers[0].maxLeverage = 5
  assert.equal(read().leverage, 5)
  assert.equal(read().cap, 'both')
  plan.stop = 99.4
  plan.limit = 99.97
  assert.equal(read().cap, 'market')
  config.tiers[0].maxLeverage = 2
  assert.equal(read().leverage, null)
  assert.match(read().reason, /Market/)
  config.tiers[0].maxLeverage = 10
  plan.stop = 97.99
  assert.equal(read().leverage, null)
  assert.match(read().reason, /Stop/)
  plan.stop = 98
  assert.equal(read().leverage, 3)
  // 10× at spot requires 101 lots with paper rounding, only 100 live.
  market.price = plan.entry = 99.999
  plan.stop = 99.5
  config.tiers[0].maxSizeBaseLots = 100
  assert.equal(read().leverage, 9)
  // At this price 10× fits spot, but the live limit takes 1,003 lots.
  market.price = market.mark = plan.entry = 10
  Object.assign(plan, { target: 10.1, limit: 9.97, stop: 9.95 })
  config.tiers[0].maxSizeBaseLots = 1000
  assert.equal(read().leverage, 9)
  assert.equal(read().cap, 'market')
  for (let n = 1; n < 60; n++) {
    plan.stop = 10 - n / 100
    plan.limit = 9.999
    const g = read()
    assert.ok(g.leverage === null || (g.leverage >= 3 && g.leverage <= 10 && g.stopPct * g.leverage <= 6))
  }
})

test('full paper quote can exceed the rounded entry stop distance in either direction', () => {
  for (const [side, price, stop, expected] of [
    ['Long', 100.00004, 99.4, 0.600039759984],
    ['Short', 99.999996, 100.6, 0.600004024],
  ]) {
    const { market, plan, read } = fixture(side)
    plan.stop = stop
    assert.equal(read().leverage, 10)
    market.price = price
    const guide = read()
    assert.equal(guide.stopPct, expected)
    assert.equal(guide.leverage, 9)
    assert.equal(guide.cap, 'stop')
    assert.ok(guide.stopPct * 10 > 6 && guide.stopPct * guide.leverage <= 6)
  }
})

test('3× is available at the exact 6% boundary and withheld just above it', () => {
  for (const side of ['Long', 'Short']) {
    const { market, plan, read } = fixture(side)
    const d = side === 'Long' ? 1 : -1
    market.price = market.mark = plan.entry = 110
    plan.limit = 110 - d * 0.03
    plan.target = 110 + d * 4.4
    plan.stop = 110 - d * 2.2
    assert.equal(read().stopPct, 2)
    assert.equal(read().leverage, 3)
    plan.stop = 110 - d * 2.2001
    assert.ok(read().stopPct > 2)
    assert.equal(read().leverage, null)
  }
})

for (const [score, width, ratio] of [
  [7, 0.9, 0.9],
  [9, 0.7, 1.25],
]) {
  test(`${score}× survives a repeating decimal exactly at 6% and drops just beyond it`, () => {
    for (const side of ['Long', 'Short']) {
      const { market, plan, indicators, read } = fixture(side)
      const d = side === 'Long' ? 1 : -1
      indicators.volumeRatio = ratio
      market.price = market.mark = plan.entry = 105
      plan.limit = 105 - d * 0.03
      plan.target = 105 + d * 2 * width
      plan.stop = 105 - d * width
      const exact = read()
      assert.equal(exact.stopPct, Number((6 / score).toPrecision(12)))
      assert.equal(exact.leverage, score)
      assert.equal(exact.cap, null)
      market.price += d * 2e-11
      const over = read()
      assert.ok(over.stopPct * score > 6 + 1e-10)
      assert.equal(over.leverage, score - 1)
      assert.equal(over.cap, 'stop')
    }
  })
}

test('missing or malformed plans, prices, sizing and stale or future inputs retain the original card', () => {
  for (const mutate of [
    (f) => (f.plan.status = 'Watching'),
    (f) => (f.plan.signalId = ''),
    (f) => (f.plan.id = 'BTC-momentum'),
    (f) => (f.plan.side = 'Other'),
    (f) => (f.plan.started = now + 1),
    (f) => (f.plan.expires = now),
    (f) => (f.plan.limit = 101),
    (f) => (f.plan.limit = 99.5),
    (f) => (f.plan.target = 99),
    (f) => (f.plan.stop = NaN),
    (f) => (f.plan.entry = 123),
    (f) => (f.room.stale = true),
    (f) => (f.market.updated = now + 1),
    (f) => (f.market.updated = now - 360000),
    (f) => (f.market.fetchedAt = f.room.updated = now - 150001),
    (f) => (f.market.fetchedAt = f.room.updated = now + 1),
    (f) => (f.market.markTime = now - 20000),
    (f) => (f.market.markTime = now + 1),
    (f) => (f.market.mark = null),
    (f) => (f.market.liveEnabled = false),
    (f) => (f.market.volume = 0),
    (f) => (f.indicators.rsi = 101),
    (f) => (f.indicators.volumeRatio = 0),
    (f) => (f.indicators.volumeRatio = null),
    (f) => (f.indicators.ema9 = NaN),
    (f) => (f.indicators.volatility = Infinity),
    (f) => (f.indicators.volatility = 0),
    (f) => delete f.plan.indicators,
    (f) => (f.config.asOf = now - 60000),
    (f) => (f.config.asOf = now + 1),
    (f) => (f.config.symbol = 'ETH'),
    (f) => f.config.baseLotsDecimals++,
    (f) => (f.config.tiers = []),
    (f) => delete f.feed.guideSizing,
    (f) => (f.feed.guideSizing = () => null),
    (f) => {
      f.market.symbol = f.config.symbol = 'GOLD'
      f.config.baseLotsDecimals = pins.GOLD.baseLotsDecimals
      f.plan.id = 'GOLD-momentum'
    },
  ]) {
    const f = fixture()
    mutate(f)
    assert.equal(f.read(), undefined, String(mutate))
    assert.ok(!('leverageGuide' in f.plan))
  }
})

test('expiry is bounded by the current signal, quote and live sizing lifetime', () => {
  const { read, config, market, plan } = fixture()
  config.asOf = now - 28000
  assert.equal(read().expires, now + 32000)
  market.updated = now - 350000
  assert.equal(read().expires, now + 10000)
  plan.expires = now + 1000
  assert.equal(read().expires, now + 1000)
  config.sessionEnds = now + 500
  assert.equal(read().expires, now + 500)
})

test('a room and concurrent scans share the same active suggestion without fetching per setup or storing it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const db = new Social(':memory:')
  t.after(() => db.db.close())
  const { room, config, plan } = fixture()
  const raw = {
    symbol: 'SOL',
    ...pins.SOL,
    marketStatus: 'active',
    isolatedOnly: false,
    leverageTiers: config.tiers,
  }
  let calls = 0
  const reader = createMarketReader({
    request: async () => {
      calls++
      if (calls > 1) throw Error('offline')
      return Response.json([raw])
    },
  })
  const feed = { room: async () => room, guideSizing: reader.guideSizing }
  assert.equal(feed.guideSizing('SOL'), null)
  assert.equal(calls, 0)
  await reader.sessions()
  room.strategies.push({ ...plan, id: 'SOL-breakout', name: 'Breakout' })
  const scan = scanner(feed, db, ['SOL'])
  const [a, b] = await Promise.all([scan(), scan()])
  const response = db.room(room)
  const guides = guidePlans(feed, response, response.strategies)
  assert.equal(a.items.length, 2)
  assert.deepEqual(a, b)
  for (const { setup } of a.items) {
    const roomPlan = guides.find((p) => p.id === setup.id)
    assert.equal(roomPlan.signalId, setup.signalId)
    assert.deepEqual(setup.leverageGuide, roomPlan.leverageGuide)
    assert.equal(setup.leverageGuide.leverage, 10)
  }
  assert.equal(calls, 1)
  assert.ok(db.evaluate(room).every((p) => !('leverageGuide' in p)))
  assert.ok(response.history.every((p) => !('leverageGuide' in p)))
  t.mock.timers.tick(30001)
  room.market.markTime = Date.now()
  await reader.sessions()
  const partial = await scan()
  assert.equal(partial.items.length, 2)
  assert.ok(partial.items.every((i) => !i.setup.leverageGuide))
  assert.equal(calls, 2)
})

test('venue caps from isolated-only markets, broken pins or closed sessions stay unavailable', async () => {
  for (const symbol of ['SOL', 'NVDA']) {
    for (const delta of [
      { isolatedOnly: true },
      { marketStatus: 'halted' },
      { tickSize: 99999 },
      ...(symbol === 'NVDA' ? [{}] : []),
    ]) {
      const row = {
        ...pins[symbol],
        symbol,
        marketStatus: 'active',
        isolatedOnly: false,
        leverageTiers: fixture().config.tiers,
        ...delta,
      }
      const reader = createMarketReader({ request: async () => Response.json([row]) })
      await reader.sessions()
      assert.equal(reader.guideSizing(symbol), null)
    }
  }
})
