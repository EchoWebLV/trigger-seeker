import test from 'node:test'
import assert from 'node:assert/strict'
import { riskSize, validLevels, requireFreshMark } from '../desktop/risk.ts'
import { checkedOrder } from '../desktop/order.ts'
import quote from './fixtures/unsigned-sol.json' with { type: 'json' }
test('dollar risk sizes with exact decimal floors in either direction', () => {
  assert.equal(riskSize(1, 10, 9.9), 100)
  assert.equal(riskSize(1, 10, 10.3), 33.33)
  assert.equal(riskSize(5, 0.001234, 0.00112), 54.12)
  assert.equal(riskSize(1, 0.0000001, 0.00000012), 5)
  for (const n of [0, -5, Infinity, NaN]) assert.equal(riskSize(n, 10, 9.9), 0)
  assert.equal(riskSize(5, 12, 12), 0)
  assert.equal(validLevels('Long', 10, 9, 11), true)
  assert.equal(validLevels('Short', 10, 11, 9), true)
  assert.equal(validLevels('Short', 10, 11, -1), false)
})
const when = quote.expires - 30000
const requested = {
  symbol: 'SOL',
  address: quote.address,
  entry: 53.21,
  stop: 51,
  target: 57,
  side: 'Long',
  usd: 200,
}
test('desktop accepts a real unsigned SOL bracket order from the SDK', () => {
  assert.throws(() => checkedOrder(quote, { ...requested, riskUsd: 0.01 }, when))
  const bytes = checkedOrder(quote, requested, when)
  assert.equal(Buffer.from(bytes).toString('base64'), quote.transaction)
  assert.throws(() => checkedOrder(quote, requested, quote.expires))
  for (const key of [
    'size',
    'usd',
    'entry',
    'stop',
    'target',
    'baseLots',
    'entryTicks',
    'stopTicks',
    'targetTicks',
  ])
    assert.throws(() => checkedOrder({ ...quote, [key]: Number(quote[key]) * 10 }, requested, when))
  assert.throws(() => checkedOrder({ ...quote, symbol: 'BTC' }, { ...requested, symbol: 'BTC' }, when))
})
test('desktop rejects modified signer, market account or any changed instruction byte', () => {
  const buf = Buffer.from(quote.transaction, 'base64')
  assert.throws(() =>
    checkedOrder(
      { ...quote, transaction: Buffer.concat([buf, Buffer.from([1])]).toString('base64') },
      requested,
      when,
    ),
  )
  for (const at of [
    0,
    1,
    65,
    66,
    67,
    69,
    buf.length - 101,
    ...Array.from({ length: 95 }, (_, i) => buf.length - 95 + i),
  ]) {
    const bad = Buffer.from(buf)
    bad[at] ^= 1
    assert.throws(
      () => checkedOrder({ ...quote, transaction: bad.toString('base64') }, requested, when),
      'offset ' + at,
    )
  }
})

test('final wallet handoff checks the reviewed price against the latest mark', () => {
  const marked = { symbol: 'SOL', mark: 100, markTime: when }
  for (const [side, d] of [
    ['Long', 1],
    ['Short', -1],
  ]) {
    const reviewed = { symbol: 'SOL', side, entry: 100 - 0.1 * d }
    requireFreshMark(reviewed, marked, when + 3000)
    for (const override of [
      { symbol: 'BTC' },
      { markTime: when - 21000 },
      { mark: 0 },
      { mark: 100 - 0.2 * d },
      { mark: NaN },
    ]) {
      assert.throws(() => requireFreshMark(reviewed, { ...marked, ...override }, when))
    }
  }
})
