import { test } from 'node:test'
import assert from 'node:assert/strict'
import { freshPulse, satellites, satelliteSlots } from './homeData.ts'

const now = 1800000000000
function call(id = 1, overrides = {}) {
  const uuid = 'f6314d2f-3580-414a-a456-' + String(id).padStart(12, '0')
  return {
    id: 'pump:' + uuid,
    author: 'Dani',
    symbol: 'SOL',
    ticker: 'SOL',
    asset: 'perp',
    network: 'Hyperliquid',
    mint: 'SOL',
    at: now - 1000 * id,
    expiresAt: now + 90000,
    text: 'Watching the range',
    url: 'https://pump.fun/callouts/SOL/' + uuid,
    ...overrides,
  }
}
function pulse(coin, at = now, partial = []) {
  return freshPulse(
    {
      updated: now,
      partial,
      coins: [
        {
          symbol: 'SOL',
          price: 55,
          change: 2,
          volume: 400000,
          expiresAt: now + 140000,
          whales: [],
          news: [],
          setups: [],
          ...coin,
        },
      ],
    },
    at,
  )[0]
}
const whale = { id: 'big', side: 'Long', venue: 'Phoenix', usd: 50000, observed: now - 1000 }
const news = {
  id: 'news',
  kind: 'news',
  tone: 'Mixed',
  title: 'Headline',
  source: 'News',
  url: 'https://example.org/',
  at: now - 1000,
  expiresAt: now + 100000,
}
const setup = {
  id: 'SOL-momentum',
  signalId: 'setup',
  name: 'Momentum',
  side: 'Long',
  entry: 55,
  stop: 54,
  target: 57,
  expires: now + 100000,
}

test('a single neutral callout bubble shows the recent sample count and identifies its author', () => {
  const coin = pulse({ callouts: [call(1), call(2), call(3), call(4)], calloutCount: 19 })
  const [signal] = satellites(coin)
  assert.equal(signal.kind, 'callouts')
  assert.equal(signal.id, call().id)
  assert.equal(signal.label, '19 posts')
  assert.match(signal.description, /Pump\.fun.*Dani.*Watching the range/)
  assert.equal(satellites(coin).length, 1)
  assert.equal(satellites(pulse({ callouts: [call()], calloutCount: 1 }))[0].label, '1 post')
})

test('only current server-matched perp callouts from the right instrument may appear on the map', () => {
  const bad = [
    null,
    call(2, { asset: 'token' }),
    call(3, { symbol: 'ETH' }),
    call(4, { mint: 'TOKEN' }),
    call(5, { symbol: null }),
    call(6, { at: now + 30000 }),
    call(7, { url: 'https://example.org/' }),
    call(8, { expiresAt: now }),
    call(9, { at: now - 86400000 }),
    call(10, { author: '' }),
    call(11, { url: 'javascript:alert(1)' }),
  ]
  assert.deepEqual(satellites(pulse({ callouts: bad, calloutCount: 25 })), [])
  const coin = pulse({ callouts: [call(), call(), ...bad], calloutCount: 100 })
  assert.deepEqual(coin.callouts, [call()])
  assert.equal(coin.calloutCount, 1)
  assert.equal(satellites(pulse({ callouts: [call()], calloutCount: -1 }))[0].label, '1 post')
  assert.equal(satellites(pulse({ callouts: [call()], calloutCount: 99999 }))[0].label, '1 post')
  assert.equal(satellites(pulse({ callouts: [call()], calloutCount: 1 }, now + 89999)).length, 1)
  assert.deepEqual(satellites(pulse({ callouts: [call()], calloutCount: 1 }, now + 90000)), [])
})

test('old, empty, expired and unavailable callout feeds do not erase other signals', () => {
  for (const [source, partial] of [
    [{}, []],
    [{ callouts: null }, []],
    [{ callouts: [call()], partial: ['callouts'] }, []],
    [{ callouts: [call()] }, ['callouts']],
    [{ callouts: [call(1, { expiresAt: now })] }, []],
  ]) {
    const coin = pulse({ ...source, whales: [whale] }, now, partial)
    assert.equal(coin.callouts, undefined)
    assert.deepEqual(
      satellites(coin).map((s) => s.kind),
      ['whales'],
    )
  }
  assert.deepEqual(pulse({ callouts: [], calloutCount: 0 }).callouts, [])
})

test('all four families get a place as callouts arrive, keeping existing targets stable', () => {
  const full = {
    whales: [whale, { ...whale, id: 'other', side: 'Short', usd: 40000 }],
    news: [news],
    setups: [setup],
  }
  const first = satelliteSlots(satellites(pulse(full)), 4)
  assert.deepEqual(
    first.map((s) => s.id),
    ['big', 'news', 'setup', 'other'],
  )
  const withCalls = satellites(pulse({ ...full, callouts: [call()] }))
  const next = satelliteSlots(withCalls, 4, first)
  assert.deepEqual(
    next.map((s) => s.id),
    ['big', 'news', 'setup', call().id],
  )
  const refreshed = satellites(pulse({ ...full, callouts: [call(2), call(3)], calloutCount: 20 }))
  assert.deepEqual(
    satelliteSlots(refreshed, 4, next).map((s) => s.id),
    ['big', 'news', 'setup', call(2).id],
  )
  const reranked = satellites(
    pulse({ ...full, callouts: [call()], whales: [whale, { ...full.whales[1], usd: 80000 }] }),
  )
  assert.deepEqual(
    satelliteSlots(reranked, 4, next).map((s) => s.id),
    ['big', 'news', 'setup', call().id],
  )
  // A small orbit can always reach the callout via its filter without moving other buttons.
  const compact = satelliteSlots(withCalls, 2, first)
  assert.deepEqual(
    compact.map((s) => s.id),
    ['big', 'news'],
  )
  assert.deepEqual(
    satelliteSlots(
      withCalls.filter((s) => s.kind === 'callouts'),
      2,
      compact,
    ).map((s) => s?.id),
    [call().id, undefined],
  )
})
