import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  currentMark,
  marketEstimate,
  marketLotsFor,
  marketPrices,
  requireFreshMark,
  validMarketLevels,
} from './risk.ts'
import { requirePreviewSizing, reviewChange, sizingIssue } from './leverage.ts'
import { maxSizingLeverage } from './phoenixSizing.js'
import { allowsGuide } from './guide.ts'
import examples from '../seeker/app/src/test/resources/market-wire.json' with { type: 'json' }

test('whole lot estimates show a $6 BTC position for $5 at 2x and no position at 1x', () => {
  const lots = marketLotsFor('BTC', 'Long', 60000, 5)
  const estimate = (n) => marketEstimate('BTC', 60000, lots(n), 58800.4, 62400.5)
  assert.equal(estimate(1), null)
  assert.deepEqual(estimate(2), { size: 0.0001, usd: 6, entry: 60000, stop: 58800, target: 62401 })
})

test('a BTC long at the one-lot threshold uses the rounded reference for market eligibility', () => {
  const now = 1765000000000
  const config = {
    symbol: 'BTC',
    asOf: now,
    baseLotsDecimals: 4,
    tiers: [{ maxSizeBaseLots: 10, maxLeverage: 10 }],
  }
  const exposure = { symbol: 'BTC', asOf: now, netBaseLots: 0, grossUsd: 0, netUsd: 0, collateralUsd: 10 }
  const request = { symbol: 'BTC', side: 'Long', execution: 'market', entry: 60000.5, usd: 6 }
  const check = (patch) => sizingIssue({ ...request, ...patch }, config, true, exposure, now)
  assert.equal(check({}), '')
  assert.equal(check({ leverage: 3, sizingUsd: 2 }), '')
  assert.ok(check({ usd: 5.99 }))
  assert.ok(check({ side: 'Short' }))
  const quote = { ...request, exposure, baseLots: '1', entry: 60000, size: 0.0001 }
  assert.doesNotThrow(() => requirePreviewSizing(request, quote, config, now))
  assert.throws(() => requirePreviewSizing(request, { ...quote, baseLots: '2' }, config, now))
  const plan = {
    side: 'Long',
    name: 'Breakout',
    id: 'BTC-breakout',
    entry: 60000.5,
    limit: 60000.5,
    leverageGuide: { leverage: 3 },
  }
  assert.equal(allowsGuide(plan, config, 2, true, 0, now, plan.entry, request.entry), true)
  assert.equal(allowsGuide(plan, config, 2, true, 0, now, plan.entry), false)
  const lots = marketLotsFor('BTC', 'Long', request.entry, 2)
  assert.equal(lots(3), 1)
  assert.equal(lots(2), 0)
  const narrow = { ...config, tiers: [{ maxSizeBaseLots: 10, maxLeverage: 3 }] }
  assert.equal(maxSizingLeverage(narrow, 2, request.entry, 'Long', true, 0, lots), 3)
})

test('a rounded reference can push leverage over a tier even when the unsnapped mark would fit', () => {
  const now = 1765000000000
  const config = {
    symbol: 'BTC',
    asOf: now,
    baseLotsDecimals: 4,
    tiers: [
      { maxSizeBaseLots: 2, maxLeverage: 3 },
      { maxSizeBaseLots: 3, maxLeverage: 1 },
    ],
  }
  const exposure = { symbol: 'BTC', asOf: now, netBaseLots: 0, grossUsd: 0, netUsd: 0, collateralUsd: 10 }
  const request = {
    symbol: 'BTC',
    side: 'Long',
    execution: 'market',
    entry: 60000.5,
    usd: 18,
    sizingUsd: 6,
    leverage: 3,
  }
  const lots = marketLotsFor('BTC', 'Long', request.entry, 6)
  assert.equal(lots(3), 3)
  assert.equal(maxSizingLeverage(config, 6, request.entry, 'Long', true, 0, lots), 2)
  assert.match(sizingIssue(request, config, true, exposure, now), /multiplier is unavailable/)
  assert.equal(sizingIssue({ ...request, leverage: 2, usd: 12 }, config, true, exposure, now), '')
})

test('Phoenix caps round inward on whole ticks for both directions and small decimal markets', () => {
  assert.deepEqual(marketPrices('SOL', 'Long', 53.214), { entry: 53.21, limit: 53.36 })
  assert.deepEqual(marketPrices('SOL', 'Short', 53.214), { entry: 53.22, limit: 53.07 })
  assert.deepEqual(marketPrices('SOL', 'Long', 100), { entry: 100, limit: 100.3 })
  assert.deepEqual(marketPrices('SOL', 'Short', 100), { entry: 100, limit: 99.7 })
  assert.deepEqual(marketPrices('PUMP', 'Long', 0.00012349), { entry: 0.0001234, limit: 0.0001237 })
  assert.deepEqual(marketPrices('PUMP', 'Short', 0.00012349), { entry: 0.0001235, limit: 0.0001232 })
  for (const mark of [0, -1, NaN, 1e-12, Infinity, 1e26])
    assert.equal(marketPrices('SOL', 'Long', mark), null)
  assert.equal(marketPrices('Unknown', 'Long', 100), null)
})

test('exits must remain distinct from the mark, rounded reference and cap before and after rounding', () => {
  assert.ok(validMarketLevels('SOL', 'Long', 53.214, 51, 57))
  assert.ok(validMarketLevels('SOL', 'Short', 53.214, 57, 51))
  assert.ok(!validMarketLevels('SOL', 'Long', 53.214, 53.209, 57))
  assert.ok(!validMarketLevels('SOL', 'Long', 53.214, 51, 53.364))
  assert.ok(!validMarketLevels('SOL', 'Short', 53.214, 53.221, 51))
  assert.ok(!validMarketLevels('SOL', 'Short', 53.214, 57, 53.069))
})

for (const { request, preview } of examples.filter((row) => row.preview.createsAccount)) {
  const { symbol, side, entry } = request
  const now = preview.expires - 10_000
  const config = {
    symbol,
    asOf: now,
    baseLotsDecimals: 2,
    tiers: [{ maxSizeBaseLots: 500, maxLeverage: 10 }],
  }
  const exposure = { symbol, asOf: now, grossUsd: 0, netUsd: 0, netBaseLots: 0, collateralUsd: 250 }
  test(side + ' checks raw movement in both directions as well as the exact adverse tick', () => {
    const check = (mark, ms = 0) =>
      requireFreshMark(preview, { symbol, mark, markTime: now - ms }, now, entry)
    check(entry)
    check(preview.limit)
    const d = side === 'Long' ? 1 : -1
    assert.throws(() => check(preview.limit + d * 0.0001))
    check(entry * (1 - 0.003 * d))
    assert.throws(() => check(entry * (1 - 0.00301 * d)))
    assert.throws(() => check(entry, 20_000))
    assert.throws(() => check(entry, -5001))
    assert.equal(currentMark({ mark: entry, markTime: now - 1.5 }, now), false)
  })
  test(
    side + ' market at 1× requires current exposure, a valid tier, whole cents and no opposing lots',
    () => {
      const update = (patch) => ({ ...request, ...patch })
      const issue = (order, tiers = config, position = exposure) =>
        sizingIssue(order, tiers, true, position, now)
      assert.equal(issue(request), '')
      assert.ok(issue(update({ usd: 200.001 })))
      assert.ok(issue(update({ riskUsd: 1 })))
      assert.ok(issue(request, { ...config, baseLotsDecimals: 1 }))
      assert.ok(issue(request, { ...config, asOf: now - 60_000 }))
      assert.ok(issue(request, config, { ...exposure, asOf: now - 20_000 }))
      assert.ok(issue(request, config, { ...exposure, collateralUsd: 199 }))
      const d = side === 'Long' ? -1 : 1
      assert.match(
        issue(request, config, { ...exposure, netBaseLots: d, netUsd: d, grossUsd: 1 }),
        /opposite/,
      )
      const quote = { ...preview, exposure }
      assert.doesNotThrow(() => requirePreviewSizing(request, quote, config, now))
      assert.throws(() => requirePreviewSizing(request, { ...quote, exposure: undefined }, config, now))
      assert.throws(() => requirePreviewSizing(request, { ...quote, execution: undefined }, config, now))
      assert.throws(() => requirePreviewSizing(request, quote, undefined, now))
      assert.match(reviewChange(quote, { ...exposure, grossUsd: 25 }), /leverage increased/)
      assert.match(
        reviewChange(quote, { ...exposure, netBaseLots: -d, netUsd: -d, grossUsd: 1 }),
        /position changed/,
      )
    },
  )
}
