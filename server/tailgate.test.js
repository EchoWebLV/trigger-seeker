import test from 'node:test'
import assert from 'node:assert/strict'
import { createTailgate } from './tailgate.js'
import { createHome } from './home.js'

const start = Date.parse('2026-12-15T10:40:00Z')
const uuid = (n) => 'fc443220-f0ec-44a7-a7b1-' + n.toString().padStart(12, '0')
const solMint = 'So11111111111111111111111111111111111111112'
function raw(n = 1, mint = 'SOL', chain = null) {
  const suffix = uuid(n)
  return {
    id: 'pump:' + suffix,
    source: 'pump',
    at: new Date(start - n * 1000).toISOString(),
    chain,
    mint,
    coin: String(chain) + ':' + (mint.startsWith('0x') ? mint.toLowerCase() : mint),
    symbol: chain ? 'SOL' : mint.split(':').at(-1),
    image: chain
      ? 'https://other.invalid/image'
      : 'https://images.pump.fun/coin-image/hlcore:' + mint + ':45d798a2',
    user: ' observer  ',
    text: 'Is this a short?\n Waiting…',
    wallet: 'private-wallet',
    pnlUsd: 90,
    valueUsd: 1500,
    url: 'https://pump.fun/callouts/' + mint + '/' + suffix,
  }
}

function service(rows) {
  const f = {
    at: start,
    requests: [],
    rows,
    health: { pump: { ok: true, behind: false }, fomo: { ok: false } },
  }
  f.feed = createTailgate({
    now: () => f.at,
    request: async (url, opts) => {
      f.requests.push({ url, opts })
      if (url === 'https://tailgate.run/healthz') return Response.json(f.health, { status: 503 })
      assert.equal(url, 'https://tailgate.run/posts?source=pump&limit=1000')
      return f.respond ? f.respond() : Response.json(f.rows)
    },
  })
  return f
}

test('one public Tailgate sample serves everyone, ignoring independent FOMO outages and omitting trading fields', async () => {
  const f = service([raw(2, 'xyz:TSLA'), raw(1), raw(1), raw(3, 'UNLISTED'), raw(4, solMint, 'solana')])
  const [a, b] = await Promise.all([f.feed.list(), f.feed.list()])
  assert.deepEqual(a, b)
  assert.equal(f.requests.length, 2)
  for (const { opts } of f.requests) {
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.headers?.Authorization, undefined)
    assert.ok(opts.signal instanceof AbortSignal)
  }
  assert.equal(a.status, 'ready')
  assert.equal(a.updated, start)
  assert.equal(a.expiresAt, start + 90000)
  assert.equal(a.items.length, 4)
  assert.deepEqual(a.items[0], {
    id: 'pump:' + uuid(1),
    author: 'observer',
    text: 'Is this a short? Waiting…',
    at: start - 1000,
    expiresAt: start + 90000,
    ticker: 'SOL',
    symbol: 'SOL',
    mint: 'SOL',
    asset: 'perp',
    network: 'Hyperliquid',
    url: raw().url,
  })
  assert.deepEqual(
    a.items.map((i) => [i.symbol, i.asset]),
    [
      ['SOL', 'perp'],
      ['TSLA', 'perp'],
      [null, 'perp'],
      [null, 'token'],
    ],
  )
  assert.equal(a.items[3].network, 'Solana')
  assert.equal(JSON.stringify(a).includes('private-wallet'), false)
  assert.deepEqual((await f.feed.list('SOL')).items, a.items.slice(0, 1))
  assert.equal(f.requests.length, 2)
})

test('rejects spoofed links, ambiguous instruments, malformed posts and expired timestamps', async () => {
  const bad = [
    { source: 'fomo' },
    { coin: 'solana:SOL' },
    { chain: 'solana' },
    { mint: 'BTC' },
    { symbol: 'BTC' },
    { id: 'pump:garbage' },
    { image: 'https://images.pump.fun.evil/coin-image/hlcore:SOL:45d798a2' },
    { image: raw(1, 'BTC').image },
    { image: null },
    { url: 'https://pump.fun@evil.test/' },
    { url: raw(2).url },
    { text: '\u202e \u0000' },
    { user: null },
    { at: 'yesterday' },
    { at: new Date(start + 6000).toISOString() },
    { at: new Date(start - 86400000).toISOString() },
  ].map((patch) => ({ ...raw(), ...patch }))
  const f = service([...bad, null, raw(33, 'TSLA'), raw(34, '../SOL'), raw(35, solMint, 'solana')])
  const a = await f.feed.list()
  assert.deepEqual(
    a.items.map((i) => [i.ticker, i.symbol]),
    [
      ['TSLA', null],
      ['SOL', null],
    ],
  )
  assert.equal((await f.feed.list('SOL')).items.length, 0)
  assert.equal((await f.feed.list('TSLA')).items.length, 0)
})

test('bounds both token traffic and perp coverage, while keeping newest posts in order', async () => {
  const f = service(
    Array.from({ length: 400 }, (_, i) => (i < 215 ? raw(i, solMint, 'solana') : raw(i, 'ETH'))),
  )
  const a = await f.feed.list()
  assert.equal(a.items.length, 200)
  assert.equal(a.items[0].id, 'pump:' + uuid(0))
  assert.equal(a.items[100].id, 'pump:' + uuid(215))
  assert.equal((await f.feed.list('ETH')).items.length, 100)
})

test('a malformed source never looks like a quiet market, and stale but recognizable samples can be empty', async () => {
  for (const bad of [[{ error: 'no feed' }], [{ ...raw(), source: 'fomo' }], [null]]) {
    assert.equal((await service(bad).feed.list()).status, 'unavailable')
  }
  for (const quiet of [[], [raw(86400)]]) {
    const result = await service(quiet).feed.list()
    assert.equal(result.status, 'ready')
    assert.deepEqual(result.items, [])
  }
})

test('keeps the original token contract case and limits public text without splitting an emoji', async () => {
  const mint = '0x' + 'aB'.repeat(20)
  const rows = [
    { ...raw(1, mint, 'base'), text: 'a'.repeat(558) + '🙌'.repeat(3), user: 'b'.repeat(70) },
    { ...raw(2), user: 'private-wallet' },
    { ...raw(3), user: 'bad\u202edirection' },
  ]
  const { items } = await service(rows).feed.list()
  assert.equal(items.length, 2)
  assert.equal(items[0].network, 'Base')
  assert.equal(items[0].symbol, null)
  assert.equal(items[0].mint, mint)
  assert.equal(items[0].url, rows[0].url)
  assert.equal(items[0].text, 'a'.repeat(558) + '…')
  assert.equal(items[0].author.length, 48)
  assert.equal(items[1].author, 'bad direction')
})

test('drops posts on removal, age, health failure, malformed responses, HTTP error and request timeout', async () => {
  const f = service([raw(86399), raw(1)])
  assert.equal((await f.feed.list()).items.length, 2)
  f.at += 1000
  assert.equal((await f.feed.list()).items.length, 1)
  f.rows = []
  f.at += 31000
  assert.equal((await f.feed.list()).items.length, 0)
  for (const fail of [
    (g) => {
      g.health.pump.ok = false
    },
    (g) => {
      g.health.pump.behind = true
    },
    (g) => {
      g.rows = { posts: [] }
    },
    (g) => {
      g.respond = () => Response.json({}, { status: 500 })
    },
    (g) => {
      g.respond = () => new Response(' '.repeat(3 * 1024 * 1024 + 1))
    },
    (g) => {
      g.respond = () => {
        throw Error('timed out')
      }
    },
  ]) {
    const g = service([raw()])
    assert.equal((await g.feed.list()).items.length, 1)
    fail(g)
    g.at += 31000
    const result = await g.feed.list()
    assert.equal(result.status, 'unavailable')
    assert.deepEqual(result.items, [])
    assert.deepEqual(g.feed.peek().items, [])
  }
})

test('honors a public rate limit across readers and never renews an expired snapshot on failure', async () => {
  const f = service([raw()])
  await f.feed.list()
  f.at += 90000
  assert.equal(f.feed.peek().status, 'unavailable')
  f.respond = () => Response.json({}, { status: 429, headers: { 'Retry-After': '120' } })
  assert.equal((await f.feed.list()).status, 'unavailable')
  f.respond = null
  f.at += 119000
  assert.equal((await f.feed.list()).status, 'unavailable')
  f.at += 1000
  assert.equal((await f.feed.list()).items.length, 1)
})

test('Home shows only supported perps, with separate totals, bounded previews and independent coverage', async () => {
  const f = service([
    raw(1, solMint, 'solana'),
    raw(2, 'BTC'),
    ...Array.from({ length: 6 }, (_, i) => raw(i + 3)),
  ])
  const home = createHome({
    now: () => f.at,
    feed: {
      crypto: async () => ({
        updated: f.at,
        markets: [
          {
            symbol: 'SOL',
            category: 'Crypto',
            price: 90,
            change: 1,
            volume: 1,
            updated: f.at,
            fetchedAt: f.at,
          },
        ],
      }),
    },
    copy: { observations: () => ({ items: [], coverage: new Map() }), scan: async () => {} },
    news: { headlines: async () => ({ items: [], cached: [], unavailable: [] }) },
    opportunities: async () => ({ items: [], updated: f.at, total: 20, scanned: 20 }),
    activeSignals: () => new Set(),
    callouts: f.feed,
  })
  const coin = (await home()).coins[0]
  assert.equal(coin.calloutCount, 6)
  assert.deepEqual(
    coin.callouts.map((row) => row.id),
    [3, 4, 5, 6].map((n) => 'pump:' + uuid(n)),
  )
  assert.equal(coin.partial.includes('callouts'), false)
  assert.equal(coin.whales.length, 0)
  assert.equal(coin.setups.length, 0)
  await f.feed.list()
  assert.equal(f.requests.length, 2)
  f.health.pump.ok = false
  f.at += 31000
  const missing = await home()
  assert.ok(missing.partial.includes('callouts') && missing.coins[0].partial.includes('callouts'))
  assert.deepEqual(missing.coins[0].callouts, [])
  f.at += 31000
  f.health.pump.ok = true
  f.respond = () => new Promise(() => {})
  const slow = await home()
  assert.ok(slow.coins.length && slow.partial.includes('callouts'))
})
