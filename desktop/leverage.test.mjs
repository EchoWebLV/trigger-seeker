import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  accountLeverage,
  currentExposure,
  orderSizing,
  requirePaperSizing,
  requirePreviewSizing,
  reviewChange,
  sizingIssue,
} from './leverage.ts'
import { checkedOrder } from './order.ts'
import quote from '../server/fixtures/unsigned-sol.json' with { type: 'json' }

const now = quote.expires - 30_000
const config = {
  symbol: 'SOL',
  asOf: now,
  baseLotsDecimals: 2,
  tiers: [
    { maxLeverage: 25, maxSizeBaseLots: 500 },
    { maxLeverage: 4, maxSizeBaseLots: 1000 },
  ],
}
const exposure = {
  symbol: 'SOL',
  asOf: now,
  grossUsd: 300,
  collateralUsd: 200,
  netUsd: -100,
  netBaseLots: -190,
}
const request = {
  symbol: 'SOL',
  address: quote.address,
  side: 'Long',
  entry: quote.entry,
  stop: quote.stop,
  target: quote.target,
  usd: 200,
  leverage: 10,
  sizingUsd: 20,
}
const preview = { ...quote, leverage: 10, sizingUsd: 20, exposure }

test('sizes exact cents at market leverage and leaves 1x and risk payloads alone', () => {
  assert.deepEqual(orderSizing(25, 1), { usd: 25 })
  assert.deepEqual(orderSizing(1.13, 25), { usd: 28.25, leverage: 25, sizingUsd: 1.13 })
  assert.deepEqual(orderSizing(25, 3), { usd: 75, leverage: 3, sizingUsd: 25 })
  for (const n of [0.99, 1.005, -1, NaN, Infinity]) assert.equal(orderSizing(n, 2).usd, 0)
  for (const n of [0, -1, 2.5, Infinity]) assert.equal(orderSizing(25, n).usd, 0)
  const { leverage, sizingUsd, ...legacy } = request
  for (const payload of [legacy, { ...legacy, riskUsd: 10 }]) {
    assert.equal(sizingIssue(payload, undefined, true, undefined, now), '')
    assert.doesNotThrow(() => requirePreviewSizing(payload, quote, undefined, now))
  }
})

test('cross leverage estimates net same-market fills before adding other positions', () => {
  assert.deepEqual(accountLeverage(exposure, 'Short', 200), { current: 1.5, projected: 2.5 })
  assert.deepEqual(accountLeverage(exposure, 'Long', 100), { current: 1.5, projected: 1 })
  assert.deepEqual(accountLeverage(exposure, 'Long', 150), { current: 1.5, projected: 1.25 })
})

test('compare both unrounded ratios with the approved quote and ignore sub-0.10x fluctuations', () => {
  const reason = (change) => reviewChange(preview, { ...exposure, ...change })
  assert.equal(reason({ grossUsd: 319.99 }), '')
  assert.equal(reason({ grossUsd: 220 }), '')
  assert.match(reason({ netBaseLots: -189 }), /open position/)
  // Current increases by exactly 0.10x, projected is unchanged.
  assert.match(reason({ grossUsd: 320, netUsd: -110 }), /leverage increased/)
  // Current is unchanged, projected increases by exactly 0.10x.
  assert.match(reason({ netUsd: -90 }), /leverage increased/)
  assert.equal(reason({ netUsd: -90.01 }), '')
  assert.match(reason({ collateralUsd: 150 }), /leverage increased/)
})

test('check both the original quote and the account displayed when approval was checked', () => {
  const lower = { ...exposure, grossUsd: 240 }
  assert.equal(reviewChange(preview, { ...lower, grossUsd: 259.99 }, lower), '')
  assert.match(reviewChange(preview, { ...lower, grossUsd: 260 }, lower), /leverage increased/)
  assert.match(reviewChange(preview, { ...lower, netUsd: -90 }, lower), /leverage increased/)
  const higher = { ...exposure, grossUsd: 319.99 }
  assert.match(reviewChange(preview, { ...exposure, grossUsd: 320 }, higher), /leverage increased/)
})

test('exposure requires a recent, complete and internally consistent account snapshot', () => {
  assert.ok(currentExposure(exposure, 'SOL', now))
  for (const change of [
    { symbol: 'BTC' },
    { asOf: now - 20_000 },
    { asOf: now + 5001 },
    { asOf: 1.1 },
    { collateralUsd: 0 },
    { collateralUsd: '200' },
    { collateralUsd: NaN },
    { grossUsd: Infinity },
    { grossUsd: -300 },
    { netUsd: -301 },
    { netUsd: NaN },
    { netBaseLots: undefined },
    { netBaseLots: 190 },
    { netBaseLots: -0.5 },
    { netBaseLots: -1e20 },
  ])
    assert.equal(currentExposure({ ...exposure, ...change }, 'SOL', now), false)
})

test('enforces fresh market limits for paper and adds collateral and net position checks for live', () => {
  assert.equal(sizingIssue(request, config, false, undefined, now), '')
  assert.ok(sizingIssue(request, undefined, false, undefined, now))
  assert.ok(sizingIssue(request, config, false, undefined, now + 61_000))
  assert.ok(sizingIssue(request, config, true, undefined, now))
  assert.ok(sizingIssue(request, config, true, { ...exposure, collateralUsd: 19 }, now))
  assert.ok(sizingIssue(request, config, true, { ...exposure, netBaseLots: 610, netUsd: 300 }, now))
  assert.ok(sizingIssue({ ...request, riskUsd: 20 }, config, true, exposure, now))
  assert.ok(sizingIssue({ ...request, usd: 201 }, config, true, exposure, now))
  assert.equal(sizingIssue(request, config, true, exposure, now), '')
})

test('leveraged paper response must confirm the submitted size', () => {
  const receipt = { id: 'a', leverage: 10, sizingUsd: 20 }
  assert.doesNotThrow(() => requirePaperSizing(request, receipt))
  for (const changed of [{ leverage: 1 }, { sizingUsd: undefined }, { id: '' }])
    assert.throws(() => requirePaperSizing(request, { ...receipt, ...changed }))
})

test('accepts a verified rounded quote only with matching sizing, net lots and current exposure', () => {
  assert.ok(checkedOrder(preview, request, now))
  assert.doesNotThrow(() => requirePreviewSizing(request, preview, config, now))
  assert.throws(() => requirePreviewSizing(request, preview, config, now + 20_000))
  for (const change of [
    { exposure: undefined },
    { leverage: undefined },
    { leverage: 11 },
    { sizingUsd: 21 },
    { usd: 201 },
    { usd: 100 },
    { baseLots: '0' },
    { exposure: { ...exposure, grossUsd: -1 } },
    { exposure: { ...exposure, collateralUsd: 19 } },
    { exposure: { ...exposure, netUsd: 300, netBaseLots: 610 } },
  ])
    assert.throws(() => requirePreviewSizing(request, { ...preview, ...change }, config, now))
})

test('the rounded entry can move an otherwise valid size across a leverage tier', () => {
  const limits = {
    ...config,
    tiers: [
      { maxLeverage: 2, maxSizeBaseLots: 374 },
      { maxLeverage: 1, maxSizeBaseLots: 375 },
    ],
  }
  const account = { ...exposure, netBaseLots: 0, netUsd: 0 }
  const requested = { ...request, entry: 53.219, usd: 199.54, leverage: 2, sizingUsd: 99.77 }
  const rounded = { ...quote, leverage: 2, sizingUsd: 99.77, exposure: account }
  assert.equal(sizingIssue(requested, limits, true, account, now), '')
  assert.ok(checkedOrder(rounded, requested, now))
  assert.throws(() => requirePreviewSizing(requested, rounded, limits, now), /rounded order/)
})
