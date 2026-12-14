import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readGuide, allowsGuide } from './guide.ts'

const now = 1765000000000
const guide = {
  strength: 'Strong',
  leverage: 6,
  reason: 'Trend aligned',
  cap: 'stop',
  stopPct: 1,
  expires: now + 30_000,
}
const setup = {
  id: 'SOL-breakout',
  name: 'Breakout',
  status: 'Triggered',
  signalId: 'active',
  side: 'Long',
  entry: 100,
  limit: 99.9,
  stop: 99,
  target: 102,
  started: now - 1000,
  expires: now + 90_000,
  leverageGuide: guide,
}

test('only a current guide on the matching signal, symbol and price is visible', () => {
  const read = (changes) => readGuide({ ...setup, ...changes }, 'SOL', 100, now)
  assert.deepEqual(read({}), guide)
  assert.deepEqual(read({ side: 'Short', limit: 100.1, stop: 101, target: 98 }), guide)
  for (const change of [
    { leverageGuide: undefined },
    { signalId: '' },
    { id: 'BTC-breakout' },
    { status: 'Watching' },
    { side: 'None' },
    { entry: 100.1 },
    { stop: 98.5 },
    { limit: 101 },
    { target: 99 },
    { expires: now + 1 },
    { started: now + 6000 },
  ])
    assert.equal(read(change), undefined, JSON.stringify(change))
  assert.equal(readGuide(setup, 'BTC', 100, now), undefined)
  assert.equal(readGuide(setup, 'SOL', 100, guide.expires), undefined)
})

test('guide data is optional and malformed risk, cap, strength or timing fields suppress the suggestion', () => {
  const read = (changes) => readGuide({ ...setup, leverageGuide: { ...guide, ...changes } }, 'SOL', 100, now)
  for (const changes of [
    { leverage: 2 },
    { leverage: 11 },
    { leverage: 3.1 },
    { leverage: '5' },
    { leverage: 7 },
    { leverage: null, cap: null },
    { cap: undefined },
    { cap: 'bad' },
    { strength: 'Base' },
    { strength: 'Moderate' },
    { strength: 'Unsupported' },
    { strength: 'Very strong', cap: null },
    { stopPct: 0 },
    { stopPct: NaN },
    { stopPct: 0.8 },
    { stopPct: 1.02 },
    { reason: '  ' },
    { reason: 'test\u202e' },
    { expires: now },
    { expires: now + 66000 },
    { expires: now + 0.1 },
  ])
    assert.equal(read(changes), undefined, JSON.stringify(changes))
  assert.equal(read({ strength: 'Moderate', cap: null }).leverage, 6)
  assert.equal(read({ leverage: null, cap: 'market' }).leverage, null)
  const tight = {
    ...setup,
    stop: 99.5,
    leverageGuide: { ...guide, strength: 'Very strong', cap: null, leverage: 10, stopPct: 0.5 },
  }
  assert.equal(readGuide(tight, 'SOL', 100, now).leverage, 10)
})

test('the 6% cap tolerates decimal noise but includes unrounded spot distance', () => {
  const exact = { ...setup, entry: 1.1, limit: 1.1, stop: 1.089, target: 1.2 }
  assert.ok((100 * (1.1 - 1.089)) / 1.1 > 1)
  assert.equal(readGuide(exact, 'SOL', 1.1, now)?.leverage, 6)
  const repeating = {
    ...setup,
    entry: 70,
    limit: 70,
    stop: 69.4,
    target: 72,
    leverageGuide: { ...guide, leverage: 7, cap: null, stopPct: 0.857142857143 },
  }
  assert.ok(repeating.leverageGuide.stopPct * 7 > 6)
  assert.equal(readGuide(repeating, 'SOL', 70, now)?.leverage, 7)
  repeating.stop = 69.39999999
  repeating.leverageGuide.stopPct = 0.857142871429
  assert.equal(readGuide(repeating, 'SOL', 70, now), undefined)
  const spot = 100.00004
  assert.equal(Number(spot.toPrecision(7)), setup.entry)
  assert.equal(readGuide(setup, 'SOL', spot, now), undefined)
  const atSpot = { ...guide, stopPct: 1.00003959998 }
  assert.equal(readGuide({ ...setup, leverageGuide: atSpot }, 'SOL', spot, now), undefined)
  assert.equal(
    readGuide({ ...setup, leverageGuide: { ...atSpot, leverage: 5 } }, 'SOL', spot, now)?.leverage,
    5,
  )
})

test('the exact candidate must fit current tiers for the reference and the actual order', () => {
  const config = {
    symbol: 'SOL',
    asOf: now,
    baseLotsDecimals: 2,
    tiers: [{ maxLeverage: 25, maxSizeBaseLots: 100 }],
  }
  const check = (amount, changes = {}, net = 0, live = true) =>
    allowsGuide(setup, { ...config, ...changes }, amount, live, net, now)
  assert.ok(check(10))
  assert.ok(check(10, {}, 0, false))
  assert.ok(check(10, {}, -20))
  assert.ok(!check(10, {}, 80))
  for (const amount of [0, -1, 1.001, 50, Infinity]) assert.ok(!check(amount))
  for (const change of [
    { symbol: 'BTC' },
    { baseLotsDecimals: 1 },
    { asOf: now - 60000 },
    { tiers: [] },
    { tiers: [{ maxLeverage: 5, maxSizeBaseLots: 100 }] },
  ])
    assert.ok(!check(10, change))
})
