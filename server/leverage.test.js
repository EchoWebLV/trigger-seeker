import test from 'node:test'
import assert from 'node:assert/strict'
import { Social } from './social.js'
import { normalizeOrder } from './phoenix.js'
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }

const ticket = { symbol: 'SOL', side: 'Long', usd: 100, leverage: 20, sizingUsd: 5 }
const quote = (price = 100, symbol = 'SOL') => [{ price, symbol, updated: Date.now() }]
const limits = () => ({
  asOf: Date.now(),
  symbol: 'SOL',
  baseLotsDecimals: 2,
  tiers: [
    { maxSizeBaseLots: 100, maxLeverage: 20 },
    { maxSizeBaseLots: 300, maxLeverage: 10 },
  ],
})
function ledger(t) {
  const store = new Social(':memory:')
  const me = store.issue().user
  t.after(() => store.db.close())
  const open = (fields = {}, sizing = limits()) =>
    store.write('paper', me, { ...ticket, ...fields }, quote(), [], { sizing })
  return { store, me, open }
}

test('paper uses the full position exactly once for quantity, public PnL and manual closure', (t) => {
  const { store, me, open } = ledger(t)
  const opened = open({ exposure: { collateralUsd: 90 }, collateralUsd: 90 })
  assert.deepEqual(opened, { id: opened.id, leverage: 20, sizingUsd: 5 })
  const [p] = store.profile(me.id, null, quote(98)).positions
  assert.equal(p.size, 1)
  assert.equal(p.pnl, -2)
  assert.equal(p.leverage, 20)
  assert.equal(p.sizingUsd, 5)
  assert.equal(p.exposure, undefined)
  assert.equal(p.collateralUsd, undefined)
  assert.match(p.events.at(-1).text, /Simulated sizing.*5\.00.*20.*100\.00.*No liquidation or funding/)
  store.write('close', me, { id: p.id }, quote(106))
  const [closed] = store.profile(me.id, null, quote(200)).positions
  assert.equal(closed.pnl, 6)
  assert.equal(closed.leverage, 20)
  const legacy = store.write('paper', me, { symbol: 'SOL', side: 'Short', usd: 12.34 }, quote())
  assert.deepEqual(legacy, { id: legacy.id })
  assert.equal(store.profile(me.id, null, quote()).positions[0].leverage, undefined)
})

test('sizing requires exact cents and rejects mixed risk, partial fields and excess totals on both paths', (t) => {
  const { open, store } = ledger(t)
  const normalize = (patch) =>
    normalizeOrder(
      { ...ticket, entry: 100, stop: 95, target: 110, ...patch },
      { ...pins.SOL, takerFee: 0.001 },
      101,
    )
  for (const patch of [
    ...[undefined, null, 0, -2, 1, 2.5, '20', [20], true, Infinity, NaN].map((leverage) => ({ leverage })),
    ...[undefined, null, 0.99, -1, '5', [5], false, NaN, Infinity].map((sizingUsd) => ({ sizingUsd })),
    ...[null, '100', 99.99, 100.001, 100.01, 2000, Infinity].map((usd) => ({ usd })),
    { sizingUsd: 5.005, usd: 100.1 },
    { sizingUsd: 50001, usd: 1000020 },
    { riskUsd: 10 },
    { riskUsd: null },
    { newsScope: '' },
    { newsStoryId: 'stale' },
  ]) {
    assert.throws(() => open(patch), { status: 400 })
    assert.throws(() => normalize(patch), { status: 400 })
  }
  assert.throws(() => normalize({ sizingUsd: 5001, usd: 100020 }), /100,000/)
  assert.deepEqual(store.all('SELECT id FROM position'), [])
  const decimal = { sizingUsd: 1.15, leverage: 3, usd: 3.45 }
  assert.equal(open(decimal).sizingUsd, 1.15)
  assert.equal(normalize(decimal).leverage, 3)
})

test('paper uses the tier at rounded-up lots, even with negative decimals, and requires fresh matching tiers', (t) => {
  const { open, store, me } = ledger(t)
  const config = limits()
  for (const sizing of [null, { ...config, symbol: 'BTC' }, { ...config, asOf: Date.now() - 60000 }]) {
    assert.throws(() => open({ sizing: config }, sizing), { status: 503 })
  }
  assert.throws(() => open({ sizingUsd: 5.01, usd: 100.2 }), /limit/)
  assert.throws(() => open({ sizingUsd: 10, usd: 200 }), /limit/)
  assert.throws(() => open({ sizingUsd: 31, leverage: 10, usd: 310 }), /limit/)
  assert.equal(open({ sizingUsd: 10, leverage: 16, usd: 160 }).leverage, 16)
  const sizing = { ...config, symbol: 'PUMP', baseLotsDecimals: -2 }
  const pump = (price) =>
    store.write('paper', me, { ...ticket, symbol: 'PUMP' }, quote(price, 'PUMP'), [], { sizing })
  assert.throws(() => pump(0.0099), /limit/)
  assert.equal(pump(0.01).leverage, 20)
})

test('leveraged strategy retains the signal and settles a short at the actual sampled price through its stop', (t) => {
  const { store, me } = ledger(t)
  const plan = {
    id: 'SOL-breakout',
    name: 'Breakout',
    side: 'Short',
    signalId: 'current',
    status: 'Triggered',
    expires: Date.now() + 30000,
    entry: 100,
    stop: 105,
    target: 90,
  }
  const order = {
    ...ticket,
    side: 'Short',
    setupId: plan.id,
    signalId: plan.signalId,
    originalEntry: plan.entry,
    originalStop: plan.stop,
    originalTarget: plan.target,
    stop: plan.stop,
    target: plan.target,
  }
  const submit = (patch) =>
    store.write('paper', me, { ...order, ...patch }, quote(), [plan], { sizing: limits() })
  assert.throws(() => submit({ signalId: 'old' }), { status: 409 })
  assert.throws(() => submit({ riskUsd: 5 }), { status: 400 })
  assert.throws(() => submit({ stop: 99 }), { status: 400 })
  submit({})
  store.settlePaper(quote(108))
  const [p] = store.profile(me.id, null, quote()).positions
  assert.equal(p.signalId, 'current')
  assert.equal(p.pnl, -8)
  assert.equal(p.closeReason, 'Stop loss')
  assert.equal(p.leverage, 20)
})
