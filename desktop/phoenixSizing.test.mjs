import test from 'node:test'
import assert from 'node:assert/strict'
import { validSizing, leverageAtLots, isAllowedSizing, maxSizingLeverage } from './phoenixSizing.js'
const now = Date.now()
const market = {
  symbol: 'SOL',
  asOf: now,
  baseLotsDecimals: 2,
  tiers: [
    { maxLeverage: 25, maxSizeBaseLots: 1000 },
    { maxLeverage: 10, maxSizeBaseLots: 2000 },
    { maxLeverage: 1, maxSizeBaseLots: 2001 },
  ],
}

test('rejects expired, mismatched and malformed limits including increasing or duplicate tiers', () => {
  assert.ok(validSizing(market, 'SOL', now + 59999))
  assert.ok(!validSizing(market, 'SOL', now + 60000))
  assert.ok(!validSizing(market, 'BTC', now))
  assert.ok(!validSizing(market, 'SOL', now - 5001))
  for (const tiers of [
    [],
    [null],
    [market.tiers[0], market.tiers[0]],
    [{ maxLeverage: 1.5, maxSizeBaseLots: 20 }],
    [{ maxLeverage: 1, maxSizeBaseLots: 1 }, market.tiers[0]],
  ]) {
    assert.ok(!validSizing({ ...market, tiers }, 'SOL', now))
  }
})

test('interpolates Phoenix integer leverage at lot boundaries and handles micro-priced contracts', () => {
  assert.deepEqual(
    [0, 1000, 1001, 1500, 2000, 2001, 3000].map((size) => leverageAtLots(market, size)),
    [25, 25, 24, 17, 10, 1, 1],
  )
  const tiny = { ...market, baseLotsDecimals: -2 }
  assert.equal(maxSizingLeverage(tiny, 1, 0.001, 'Long', false), 25)
  assert.equal(maxSizingLeverage(tiny, 10, 0.001, 'Long', false), 16)
  assert.equal(maxSizingLeverage(market, 25, 100, 'Long', true), 25)
  assert.equal(maxSizingLeverage(market, 100, 100, 'Long', false), 16)
  assert.ok(!isAllowedSizing(market, 100, 17, 100, 'Long', false))
})

test('netting can make a larger multiplier eligible while a smaller one is outside the tier', () => {
  const edge = { ...market, tiers: [market.tiers[0], { maxLeverage: 1, maxSizeBaseLots: 1001 }] }
  assert.equal(maxSizingLeverage(edge, 100, 100, 'Long', true, 1050), 1)
  assert.equal(maxSizingLeverage(edge, 100, 100, 'Short', true, 1050), 20)
  assert.equal(maxSizingLeverage(edge, 100, 100, 'Long', true, -1050), 20)
  assert.equal(maxSizingLeverage(edge, 100, 100, 'Short', false, 1050), 10)
  assert.equal(isAllowedSizing(edge, 100, 2, 100, 'Short', true, 2000), false)
  assert.equal(isAllowedSizing(edge, 100, 11, 100, 'Short', true, 2000), true)
})

test('uses cents, contract minimums and existing notional ceilings, never a fixed multiplier cap', () => {
  const tier = { ...market, tiers: [{ maxLeverage: 40, maxSizeBaseLots: 1000000000 }] }
  assert.equal(maxSizingLeverage(tier, 10.01, 100, 'Long', false), 40)
  assert.equal(maxSizingLeverage(tier, 5000, 100, 'Long', true), 20)
  assert.equal(maxSizingLeverage(tier, 5000, 100, 'Long', false), 40)
  assert.equal(maxSizingLeverage(tier, 50000, 100, 'Short', false), 20)
  for (const amount of [0, 0.99, -1, Infinity, NaN, 1.001])
    assert.equal(maxSizingLeverage(tier, amount, 100, 'Short', true), 1)
  assert.ok(!isAllowedSizing(tier, 50, 5, 0, 'Long', true))
  assert.ok(!isAllowedSizing(tier, 50, 1.1, 100, 'Long', true))
  assert.ok(!isAllowedSizing(tier, 1, 2, 10000000, 'Long', true))
})

test('market sizing uses exact lots at a tick boundary for both eligibility and Max', () => {
  const edge = {
    ...market,
    symbol: 'BTC',
    baseLotsDecimals: 4,
    tiers: [
      { maxSizeBaseLots: 1, maxLeverage: 3 },
      { maxSizeBaseLots: 2, maxLeverage: 1 },
    ],
  }
  const allowed = (lots) => isAllowedSizing(edge, 2, 3, 60000.5, 'Long', true, 0, lots)
  assert.equal(allowed(1), true)
  for (const invalid of [0, -1, 0.5, 2, NaN, null, Infinity]) assert.equal(allowed(invalid), false)
  const exact = (x) => Math.floor((x * 2) / 6)
  assert.equal(maxSizingLeverage(edge, 2, 60000.5, 'Long', true, 0, exact), 3)
  assert.equal(maxSizingLeverage(edge, 2, 60000.5, 'Long', true, 1, exact), 1)
  assert.equal(isAllowedSizing(edge, 2, 3, 60000.5, 'Long', false, 0, 0), true)
})
