import { test } from 'node:test'
import assert from 'node:assert/strict'
import { freshPulse, splitShares, satelliteSlots, satellites } from './homeData.ts'

const now = 1800000000000
const sample = {
  long: 7,
  short: 5,
  hyperliquid: 9,
  phoenix: 3,
  observed: now - 290000,
  expiresAt: now + 10000,
}
const market = {
  symbol: 'XRP',
  price: 1,
  change: 1.04,
  volume: 4000000,
  expiresAt: now + 120000,
  whales: [{ id: 'big', side: 'Short', venue: 'Phoenix', usd: 50000, observed: now }],
  news: [],
  setups: [],
  callouts: [],
  partial: [],
}
function read(row, time = now) {
  return freshPulse({ coins: [{ ...market, ...row }], updated: now, partial: [] }, time)[0]
}

test('XRP split rounds the long share once and gives the remainder to shorts', () => {
  const valid = read({ split: sample, splitStatus: 'ready' })
  assert.equal(valid.splitStatus, 'ready')
  assert.deepEqual(valid.split, sample)
  assert.deepEqual(splitShares(valid.split), { long: 58, short: 42, total: 12 })
  for (const [long, short, expected] of [
    [3, 5, 38],
    [1, 2, 33],
    [0, 3, 0],
    [1000, 0, 100],
    [500, 500, 50],
  ]) {
    const split = { ...sample, long, short, hyperliquid: long + short, phoenix: 0 }
    assert.deepEqual(splitShares(read({ split }).split), {
      long: expected,
      short: 100 - expected,
      total: long + short,
    })
  }
})

test('split expires independently of the quote or signals without changing map targets', () => {
  const coin = { split: sample, splitStatus: 'ready' }
  const before = read(coin, sample.expiresAt - 1)
  const after = read(coin, sample.expiresAt)
  assert.equal(before.splitStatus, 'ready')
  assert.equal(after.splitStatus, 'unavailable')
  assert.equal(after.split, undefined)
  assert.equal(after.price, 1)
  assert.equal(after.whales.length, 1)
  const live = satelliteSlots(satellites(before), 4)
  assert.deepEqual(satelliteSlots(satellites(after), 4, live), live)
})

test('incomplete or conflicting counts and forged freshness never produce a ratio', () => {
  for (const patch of [
    { long: 8 },
    { phoenix: -1, hyperliquid: 13 },
    { short: -1, long: 13 },
    { phoenix: 2.5, hyperliquid: 9.5 },
    { long: '7' },
    { short: NaN },
    { long: 1, short: 1, hyperliquid: 1, phoenix: 1 },
    { long: 1000, short: 1, hyperliquid: 1000, phoenix: 1 },
    { observed: now + 5001 },
    { observed: now - 300000 },
    { expiresAt: sample.expiresAt + 1 },
    { expiresAt: now },
    { observed: now + 100, expiresAt: now + 50 },
  ]) {
    const fresh = read({ split: { ...sample, ...patch }, splitStatus: 'ready' })
    assert.equal(fresh.split, undefined, JSON.stringify(patch))
    assert.equal(fresh.splitStatus, 'unavailable')
  }
})

test('checking, thin samples, outages and older feeds never default to a 50/50 split', () => {
  for (const status of ['checking', 'limited', 'unavailable']) {
    const coin = read({ split: sample, splitStatus: status })
    assert.equal(coin.split, undefined)
    assert.equal(coin.splitStatus, status)
  }
  assert.equal(read({ splitStatus: 'ready' }).splitStatus, 'unavailable')
  assert.equal(read({}).split, undefined)
  assert.equal(read({}).splitStatus, undefined)
})
