import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bubbleLayout, freshPulse, satellites, stableOrder } from './homeData.ts'

const now = 1800000000000
const pin = {
  id: 'BTC-momentum',
  signalId: 'abc',
  name: 'Momentum',
  side: 'Long',
  entry: 50,
  target: 51,
  stop: 49,
  expires: now + 50,
}
const sample = { id: 'big', side: 'Short', venue: 'Phoenix', usd: 50000, observed: now - 119980 }
const article = {
  id: 'latest',
  kind: 'news',
  tone: 'Bearish',
  title: 'Headline',
  source: 'Publisher',
  url: 'https://example.org/news',
  at: now - 10000,
  expiresAt: now + 60,
}
const coin = {
  symbol: 'BTC',
  price: 50,
  change: 1.04,
  volume: 4000000,
  expiresAt: now + 120,
  whales: [sample],
  news: [article],
  setups: [pin],
}
const data = { updated: now, partial: [], coins: [coin] }

test('map shows only current, attributed and correctly directed signals', () => {
  const [c] = freshPulse(data, now)
  assert.deepEqual(
    satellites(c)
      .map((s) => [s.kind, s.label])
      .sort(),
    [
      ['news', 'Bearish'],
      ['setups', 'Long'],
      ['whales', 'Short'],
    ],
  )
  assert.equal(freshPulse(data, now + 20)[0].whales.length, 0)
  assert.equal(freshPulse(data, now + 50)[0].setups.length, 0)
  assert.equal(freshPulse(data, now + 60)[0].news.length, 0)
  assert.equal(freshPulse(data, now + 120).length, 0)
  const unsafe = {
    ...coin,
    whales: [
      { ...sample, usd: 24999 },
      { ...sample, venue: 'nope' },
    ],
    news: [
      { ...article, url: 'javascript:alert(1)' },
      { ...article, at: now - 86400000 },
    ],
    setups: [
      { ...pin, side: 'Short' },
      { ...pin, signalId: '' },
    ],
  }
  const bad = freshPulse({ ...data, coins: [unsafe, coin, { ...coin, symbol: 'TLT' }, null, {}] }, now)
  assert.equal(bad.length, 1)
  assert.deepEqual(satellites(bad[0]), [])
  assert.deepEqual(freshPulse({ updated: now, coins: null }, now), [])
})

test('source movement never swaps a coin under a pointer on a quiet refresh', () => {
  assert.deepEqual(stableOrder(['SOL', 'BTC', 'ETH'], ['BTC', 'AAVE', 'SOL']), ['SOL', 'BTC', 'AAVE'])
  assert.deepEqual(stableOrder([], ['BTC', 'AAVE', 'SOL']), ['BTC', 'AAVE', 'SOL'])
})

test('the most important bubbles stay inside the plot and every core and satellite has a separate target', () => {
  for (const [w, h, n] of [
    [288, 400, 5],
    [320, 450, 5],
    [343, 518, 5],
    [390, 564, 5],
    [430, 800, 5],
    [680, 490, 5],
    [640, 920, 5],
    [720, 470, 10],
    [780, 480, 10],
    [820, 660, 10],
    [920, 420, 10],
    [1090, 565, 10],
    [1200, 660, 10],
    [1440, 545, 10],
    [1730, 900, 10],
    [980, 1190, 10],
  ]) {
    const circles = bubbleLayout(w, h, n)
    assert.equal(circles.length, n)
    for (const [i, c] of circles.entries()) {
      assert.ok(c.r >= 28, w + ' core ' + i + ' ' + c.r)
      if (i < 3) assert.ok(c.moons.length >= 2, w + ' moons ' + i)
    }
    const nodes = circles.flatMap((c) => [c, ...c.moons])
    for (const [i, p] of nodes.entries()) {
      assert.ok(p.x >= p.r && p.y >= p.r && p.x + p.r <= w && p.y + p.r <= h, JSON.stringify({ w, h, p }))
      for (const q of nodes.slice(i + 1))
        assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= p.r + q.r + 3, w + ' targets overlap ' + i)
    }
  }
})
