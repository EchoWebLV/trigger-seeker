import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { createHome } from './home.js'
import { coinSymbols, universe } from './markets.js'
import { createNews } from './news.js'
import { copyService } from './copy.js'
import { createCopySources } from './copy-sources.js'
import { Social } from './social.js'

const start = Date.parse('2026-12-14T18:00:00Z')
const id = (n) => n.toString(16).padStart(24, '0')
const quote = (symbol, change = 1, volume = 100, at = start) => ({
  symbol,
  change,
  volume,
  price: 60,
  category: 'Crypto',
  updated: at,
  fetchedAt: at,
})
const signal = {
  id: 'SOL-breakout',
  name: 'Breakout',
  side: 'Long',
  signalId: id(1),
  status: 'Triggered',
  entry: 60,
  stop: 55,
  target: 70,
  started: start - 5000,
  expires: start + 30000,
}
const whale = {
  id: id(1),
  symbol: 'SOL',
  venue: 'Phoenix',
  usd: 25000,
  side: 'Long',
  observed: start,
  wallet: 'hidden',
  authorId: 'private',
  following: true,
}
const story = (n, tone, extra = {}) => ({
  id: id(n),
  title: 'Update ' + n,
  source: 'News',
  kind: 'news',
  cached: false,
  at: start - n * 1000,
  url: 'https://example.com/' + n,
  symbols: ['SOL'],
  reads: [{ symbol: 'SOL', tone }],
  expiresAt: start + 45000,
  ...extra,
})

function fixture() {
  const f = {
    at: start,
    active: new Set([signal.signalId]),
    quotes: [quote('SOL')],
    stories: { cached: [], unavailable: [], items: [] },
    setups: { updated: start, total: 42, scanned: 42, items: [] },
    samples: { coverage: new Map(), items: [] },
    calls: { quotes: 0, setups: 0, news: [], scans: [], observations: 0 },
  }
  f.input = {
    now: () => f.at,
    activeSignals: () => f.active,
    feed: {
      crypto: async () => {
        f.calls.quotes++
        return { updated: f.at, markets: f.quotes }
      },
    },
    news: {
      async headlines(symbol) {
        f.calls.news.push(symbol)
        return symbol ? { cached: [], unavailable: [], items: [] } : f.stories
      },
    },
    opportunities: async () => {
      f.calls.setups++
      return f.setups
    },
    copy: {
      async scan(symbol) {
        f.calls.scans.push([symbol, f.at])
      },
      observations(min) {
        assert.equal(min, 25000)
        f.calls.observations++
        return f.samples
      },
    },
  }
  return f
}

test('equal percentiles preserve the sign, break ties by symbol and drop stale or ambiguous quotes', async () => {
  const f = fixture()
  f.quotes = [
    quote('ETH', -4, 100),
    quote('BTC', 2, 200),
    quote('SOL', 1, 5),
    quote('NVDA', 100, 1000000),
    { ...quote('LINK'), stale: true },
    { ...quote('XRP'), updated: start - 360000 },
    { ...quote('PUMP'), fetchedAt: start - 150000 },
    { ...quote('JTO'), price: Infinity },
    quote('BAD'),
    quote('HYPE'),
    quote('HYPE'),
    { ...quote('SUI'), category: 'Stocks' },
    quote('JUP', NaN, -20),
  ]
  const snapshot = await createHome(f.input)()
  assert.ok(snapshot.partial.includes('quotes'))
  assert.deepEqual(
    snapshot.coins.map((q) => [q.symbol, q.change, q.volume]),
    [
      ['BTC', 2, 200],
      ['ETH', -4, 100],
      ['JUP', null, null],
      ['SOL', 1, 5],
    ],
  )
  assert.ok(snapshot.coins.every((q) => q.expiresAt === start + 150000))
  assert.deepEqual(Object.keys(snapshot).sort(), ['coins', 'partial', 'updated'])
})

test('open position cutoff is inclusive on either side, with only the largest fresh amount per direction', async () => {
  const f = fixture()
  f.samples.items = [
    whale,
    { ...whale, id: id(2), usd: 24999.99 },
    { ...whale, id: id(3), side: 'Short', usd: 30000 },
    { ...whale, id: id(4), venue: 'Hyperliquid', side: 'Short', usd: 75000, observed: start - 119999 },
    ...[
      { observed: start - 120000 },
      { observed: start + 5001 },
      { venue: 'paper' },
      { id: 'bad' },
      { side: 'Unknown' },
      { usd: Infinity },
      { usd: '90000' },
      { symbol: 'BTC' },
    ].map((extra) => ({ ...whale, id: id(9), usd: 90000, ...extra })),
  ]
  const home = createHome(f.input)
  const result = await home()
  assert.deepEqual(result.coins[0].whales, [
    { id: id(4), side: 'Short', venue: 'Hyperliquid', usd: 75000, observed: start - 119999 },
    { id: id(1), side: 'Long', venue: 'Phoenix', usd: 25000, observed: start },
  ])
  f.at++
  assert.deepEqual(
    (await home()).coins[0].whales.map((w) => w.id),
    [id(3), id(1)],
  )
  f.samples.items = [
    { ...whale, usd: 24999.99 },
    { ...whale, side: 'Short', usd: -80000 },
  ]
  assert.deepEqual((await home()).coins[0].whales, [])
})

test('news keeps exact-coin direction, ranks mixed last and expires on the earliest deadline', async () => {
  const f = fixture()
  f.stories.items = [
    story(1, 'Mixed', { kind: 'insight' }),
    story(3, 'Bullish'),
    story(4, 'Bearish', { at: start - 86400000 + 5000 }),
    story(2, 'Bullish', {
      symbols: ['BTC', 'SOL'],
      reads: [
        { symbol: 'BTC', tone: 'Bearish' },
        { symbol: 'SOL', tone: 'Mixed' },
      ],
    }),
    ...[
      { cached: true },
      { expiresAt: start },
      { at: start + 60000 },
      { at: start - 86400000 },
      { kind: 'unlock' },
      { url: 'javascript:throw()' },
      { url: 'https://a@b.com/test' },
      { symbols: ['BTC'] },
      { reads: [{ symbol: 'BTC', tone: 'Bullish' }] },
      {
        reads: [
          { symbol: 'SOL', tone: 'Bullish' },
          { symbol: 'SOL', tone: 'Bearish' },
        ],
      },
    ].map((extra, i) => story(i + 5, 'Bearish', extra)),
  ]
  const home = createHome(f.input)
  const { news } = (await home()).coins[0]
  assert.deepEqual(
    news.map((r) => [r.id, r.tone]),
    [
      [id(3), 'Bullish'],
      [id(4), 'Bearish'],
      [id(1), 'Mixed'],
      [id(2), 'Mixed'],
    ],
  )
  assert.equal(news[1].expiresAt, start + 5000)
  assert.ok(news.every((row) => !('reads' in row)))
  f.at += 5000
  assert.equal((await home()).coins[0].news.length, 3)
  f.stories.cached = ['CoinGecko news']
  assert.deepEqual(
    (await home()).coins[0].news.map((r) => r.kind),
    ['insight'],
  )
  f.at += 40000
  assert.deepEqual((await home()).coins[0].news, [])
})

test('setups match the exact fresh spot and current signal, never a watch or invalid plan', async () => {
  const f = fixture()
  const row = (extra) => ({ symbol: 'SOL', price: 60, setup: { ...signal, ...extra } })
  f.setups.items = [
    ...[
      { id: 'BTC-momentum' },
      { id: 'SOL-unknown' },
      { status: 'Watching' },
      { signalId: '' },
      { started: start + 1 },
      { expires: start },
      { stop: 60 },
      { target: 56 },
      { side: 'Short' },
    ].map(row),
    { ...row({}), price: 61 },
    row({ comments: ['private'] }),
  ]
  const home = createHome(f.input)
  const { coins } = await home()
  const { started, status, ...expected } = signal
  assert.deepEqual(coins[0].setups, [expected])
  f.active.clear()
  assert.deepEqual((await home()).coins[0].setups, [])
  f.active.add(signal.signalId)
  f.at += 30000
  assert.deepEqual((await home()).coins[0].setups, [])
  f.at += 150000
  assert.deepEqual((await home()).coins, [])
})

test('cold quote response bounds the wait for optional data and shares pending work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  const stories = Promise.withResolvers()
  const scans = Promise.withResolvers()
  const plans = Promise.withResolvers()
  f.stories = stories.promise
  f.setups = plans.promise
  f.input.copy.scan = async (symbol) => {
    f.calls.scans.push(symbol)
    await scans.promise
  }
  f.quotes = coinSymbols.map((s) => quote(s, s === 'BTC' ? 5 : 1))
  const home = createHome(f.input)
  const first = Promise.all(Array.from({ length: 100 }, home))
  await tick()
  t.mock.timers.tick(100)
  const responses = await first
  assert.ok(responses.every((r) => r === responses[0]))
  assert.equal(responses[0].coins.length, 20)
  assert.deepEqual(responses[0].partial, ['whales', 'news', 'setups'])
  assert.deepEqual(f.calls, { quotes: 1, setups: 1, observations: 1, scans: ['BTC'], news: [undefined] })
  f.at += 5000
  const followup = home()
  await tick()
  t.mock.timers.tick(100)
  await followup
  assert.deepEqual(f.calls.scans, ['BTC'])
  stories.resolve({ cached: [], unavailable: [], items: [story(1, 'Bearish')] })
  plans.resolve({
    updated: start,
    scanned: 42,
    total: 42,
    items: [{ symbol: 'SOL', price: 60, setup: signal }],
  })
  scans.resolve()
  await tick()
  const warm = await home()
  assert.deepEqual(warm.partial, ['whales'])
  assert.deepEqual(f.calls.scans, ['BTC', 'ETH', 'SOL'])
  const sol = warm.coins.find((c) => c.symbol === 'SOL')
  assert.equal(sol.setups[0].signalId, signal.signalId)
  assert.equal(sol.news[0].tone, 'Bearish')
  assert.equal(f.calls.setups, 1)
})

test('foreground traffic rotates all coins, prioritizes liquid markets and caps discovery globally', async () => {
  const f = fixture()
  f.input.feed.crypto = async () => ({
    updated: f.at,
    markets: coinSymbols.map((s) => quote(s, 1, 100, f.at)),
  })
  const home = createHome(f.input)
  for (let i = 0; i < 85; i++) {
    await Promise.all([home(), home(), home()])
    await tick()
    f.at += 5000
  }
  const { scans, news, setups } = f.calls
  assert.equal(new Set(scans.map(([s]) => s)).size, 20)
  assert.ok(scans.filter(([s]) => s === 'BTC').length >= 6)
  for (const [, at] of scans) assert.ok(scans.filter(([, t]) => t >= at && t < at + 60000).length <= 6)
  const scoped = news.filter(Boolean)
  assert.equal(new Set(scoped).size, 20)
  assert.ok(scoped.length <= 29)
  assert.ok(setups <= 15)
})

test('failed and malformed providers leave the independent quote available and never leak errors', async () => {
  const f = fixture()
  f.input.copy.scan = async () => {
    throw Error('unavailable')
  }
  f.input.copy.observations = () => {
    throw Error('private error')
  }
  f.input.news.headlines = async () => {
    throw Error('secret')
  }
  f.setups = { updated: start, items: 'bad' }
  const home = createHome(f.input)
  const result = await home()
  assert.deepEqual(result.partial, ['quotes', 'whales', 'news', 'setups'])
  assert.equal(result.coins[0].price, 60)
  assert.doesNotMatch(JSON.stringify(result), /secret|private/)
  f.at += 151000
  f.input.feed.crypto = async () => {
    throw Error('offline')
  }
  assert.deepEqual((await home()).coins, [])
})

test('Home shares Copy Trade IDs, respects known exits and never requests charts or user context', async (t) => {
  const store = new Social(':memory:')
  t.after(() => store.db.close())
  const observed = Date.now()
  const src = {
    ...whale,
    wallet: 'A'.repeat(44),
    origin: 'sample-1',
    observed,
    opened: observed - 60000,
    size: 500,
    entry: 60,
  }
  const service = copyService(
    store,
    { list: async () => ({ markets: [quote('SOL', 1, 100, observed)] }) },
    {
      scan: async () => ({ items: [src], unavailable: [] }),
      lookup: async () => null,
    },
  )
  await service.scan('SOL')
  const {
    items: [row],
  } = service.observations(25000)
  assert.deepEqual(Object.keys(row).sort(), ['id', 'observed', 'side', 'symbol', 'usd', 'venue'])
  await assert.rejects(service.verify({ symbol: 'SOL', side: 'Long', copyId: row.id }), { status: 409 })
  assert.deepEqual(service.observations(25000).items, [])
})

for (const state of ['flat', 'unavailable']) {
  test(
    'Home hides the prior BTC long after a second ' + state + ' discovery without ending a watch',
    async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: start })
      const f = fixture()
      f.quotes = [quote('BTC')]
      const store = new Social(':memory:')
      t.after(() => store.db.close())
      const wallet = '0x' + 'a'.repeat(40)
      let checks = 0
      const sources = createCopySources(f.input.feed, {
        request: async (url, options) => {
          if (!options.body) return Response.json({ data: [] })
          const request = JSON.parse(options.body)
          if (request.type === 'recentTrades')
            return Response.json([{ coin: 'BTC', sz: '1', px: '100000', users: [wallet] }])
          assert.equal(request.type, 'clearinghouseState')
          assert.equal(request.user, wallet)
          checks++
          if (checks > 1 && state === 'unavailable') throw Error('provider offline')
          const position = { coin: 'BTC', szi: '1', entryPx: '95000', positionValue: '100000' }
          return Response.json({ time: Date.now(), assetPositions: checks === 1 ? [{ position }] : [] })
        },
      })
      const copy = copyService(store, f.input.feed, sources)
      const home = createHome({ ...f.input, copy })
      await copy.scan('BTC')
      const [item] = (await home()).coins[0].whales
      assert.equal(item.usd, 100000)
      assert.equal(item.side, 'Long')
      const viewer = store.issue().user
      copy.watch(viewer, { symbol: 'BTC', copyId: item.id, enable: true })
      t.mock.timers.tick(61000)
      f.at = Date.now()
      const latest = await copy.scan('BTC')
      assert.equal(checks, 2)
      assert.equal(latest.unavailable.includes('Hyperliquid'), state === 'unavailable')
      const snapshot = await home()
      assert.deepEqual(snapshot.coins[0].whales, [])
      assert.equal(snapshot.partial.includes('whales'), state === 'unavailable')
      assert.equal(store.all('SELECT * FROM copy_watch').length, 1)
      assert.deepEqual(store.inbox(viewer.id, 0), [])
    },
  )
}

test('Home pairs fresh 55-second crypto batches with cached setups on 15-second polls', async () => {
  const f = fixture()
  const scans = []
  const polls = [0, 5, 20, 35, 50, 65, 80, 95, 110, 125, 140, 155, 170, 185, 200, 215, 230, 245]
  const batch = () => Math.floor((f.at - start) / 55000)
  const timestamp = () => start + 55000 * batch()
  const price = () => 60 + batch()
  const signals = coinSymbols.slice(0, 13)
  f.active = new Set(signals.map((_, i) => id(i + 1)))
  f.input.feed.crypto = async () => {
    f.calls.quotes++
    await tick()
    return {
      updated: timestamp(),
      markets: coinSymbols.map((s) => ({ ...quote(s, 1, 100, timestamp()), price: price() })),
    }
  }
  f.input.opportunities = async () => {
    scans.push((f.at - start) / 1000)
    await tick()
    return {
      updated: timestamp(),
      scanned: 20,
      total: 20,
      items: signals.map((symbol, i) => ({
        symbol,
        price: price(),
        setup: {
          ...signal,
          id: symbol + '-breakout',
          signalId: id(i + 1),
          entry: price(),
          expires: start + 300000,
        },
      })),
    }
  }
  const home = createHome(f.input)
  for (const second of polls) {
    f.at = start + second * 1000
    const [snapshot, concurrent] = await Promise.all([home(), home()])
    assert.equal(snapshot, concurrent)
    const active = snapshot.coins.flatMap((coin) => coin.setups)
    assert.equal(active.length, 13, 'active count at ' + second + 's')
    assert.ok(active.every((s) => s.entry === price()))
    assert.ok(snapshot.coins.every((coin) => coin.price === price()))
    assert.ok(!snapshot.partial.includes('setups'))
  }
  assert.equal(f.calls.quotes, polls.length)
  assert.deepEqual(scans, [0, 65, 110, 170, 230])
})

test('a late quote starts a shared scan in the background without holding the previous pair', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  const item = (price) => ({
    symbol: 'SOL',
    price,
    setup: { ...signal, entry: price, expires: start + 120000 },
  })
  f.setups.items = [item(60)]
  const home = createHome(f.input)
  await home()
  f.at += 55000
  const quoteRead = Promise.withResolvers()
  f.input.feed.crypto = () => quoteRead.promise
  const pending = home()
  await tick()
  t.mock.timers.tick(100)
  const [previous] = (await pending).coins
  assert.equal(previous.price, 60)
  assert.equal(previous.setups[0].entry, 60)
  assert.equal(f.calls.setups, 1)
  f.setups = { ...f.setups, updated: f.at, items: [item(61)] }
  quoteRead.resolve({ updated: f.at, markets: [{ ...quote('SOL', 1, 100, f.at), price: 61 }] })
  await tick()
  assert.equal(f.calls.setups, 2)
  const [latest] = (await home()).coins
  assert.equal(latest.price, 61)
  assert.equal(latest.setups[0].entry, 61)
})

test('a stalled quote batch still gets periodic scans and expires on the original deadline', async () => {
  const f = fixture()
  f.input.feed.crypto = async () => ({ updated: start, markets: f.quotes })
  const home = createHome(f.input)
  for (const second of [0, 5, 20, 35, 50, 65, 80, 95, 110, 125, 140, 155]) {
    f.at = start + second * 1000
    assert.equal((await home()).coins.length, second < 150 ? 1 : 0)
  }
  assert.equal(f.calls.setups, 3)
})

test('Home flags a setup from a different quote until the next scan corroborates the new price', async () => {
  const f = fixture()
  f.input.opportunities = async () => ({
    updated: f.at,
    scanned: 20,
    total: 20,
    items: [
      {
        symbol: 'BTC',
        price: f.quotes[0].price,
        setup: {
          ...signal,
          id: 'BTC-breakout',
          entry: f.quotes[0].price,
          target: 110,
          stop: 90,
          expires: start + 120000,
        },
      },
    ],
  })
  const home = createHome(f.input)
  let mismatch = false
  for (const seconds of [0, 5, 20, 35, 50, 65, 80]) {
    f.at = start + seconds * 1000
    f.quotes = [{ ...quote('BTC', 1, 100, f.at), price: seconds >= 50 ? 101 : 100 }]
    const {
      coins: [coin],
      partial,
    } = await home()
    await tick()
    if (coin.price === 101 && !coin.setups.length) {
      assert.ok(partial.includes('setups'))
      mismatch = true
    }
    if (seconds === 80) {
      assert.equal(coin.price, 101)
      assert.equal(coin.setups[0].signalId, signal.signalId)
      assert.equal(partial.includes('setups'), false)
    }
  }
  assert.ok(mismatch)
})

// A constant upstream feed should remain visible both at the polling boundary
// and on the client's one-second timer before the following poll.
function newsClock() {
  const f = fixture()
  f.requests = []
  f.input.feed.crypto = async () => ({
    updated: f.at,
    markets: coinSymbols.map((s) => quote(s, 1, 100, f.at)),
  })
  f.input.news = createNews({
    key: 'test',
    now: f.input.now,
    request: async (url) => {
      const { pathname, searchParams } = new URL(url)
      const ticker = searchParams.get('coin_id')
      const ai = pathname.endsWith('/insights')
      const coin = ticker ?? (ai ? 'bitcoin' : 'solana')
      f.requests.push({ at: f.at, ticker, coin })
      await tick()
      const row = {
        type: 'news',
        title: coin + ' rises 2%',
        source_name: 'Publisher',
        description: 'Report',
        url: 'https://example.com/' + coin,
        related_coin_ids: [coin],
        posted_at: new Date(start - 1000).toISOString(),
      }
      return Response.json(f.respond ? f.respond(coin, row) : [row])
    },
  })
  f.home = createHome(f.input)
  return f
}

test('Home renews global and scoped stories before the next client tick, with one shared ticker slot', async () => {
  const f = newsClock()
  const seen = new Map()
  const cadence = 15075
  for (let i = 0; i < 55; i++) {
    f.at = start + (i ? 5000 + (i - 1) * cadence : 0)
    const [snapshot, concurrent] = await Promise.all([f.home(), f.home()])
    await tick()
    assert.equal(snapshot, concurrent)
    for (const { symbol, news } of snapshot.coins) {
      const item = news[0]
      if (seen.has(symbol))
        assert.equal(item?.id, seen.get(symbol), symbol + ' disappeared at ' + (f.at - start))
      if (!item) continue
      assert.equal(item.title, universe[symbol] + ' rises 2%')
      assert.ok(
        item.expiresAt > f.at + cadence,
        symbol + ' will disappear before the next poll at ' + (f.at - start),
      )
      seen.set(symbol, item.id)
    }
  }
  assert.equal(seen.size, 20)
  const scoped = f.requests.filter((r) => r.ticker)
  assert.ok(scoped.every((r, i) => !i || r.at - scoped[i - 1].at >= 15000))
  assert.ok(scoped.length <= 54)
  assert.ok(f.requests.filter((r) => !r.ticker).length <= 6)
})

test('a story now covered by the global feed cannot take a renewal slot from an uncovered coin', async () => {
  const f = fixture()
  const requested = []
  f.input.feed.crypto = async () => ({
    updated: f.at,
    markets: ['AAVE', 'AVAX'].map((symbol) => quote(symbol, 1, 100, f.at)),
  })
  const item = (symbol) =>
    story(symbol === 'AAVE' ? 11 : 12, 'Bullish', {
      symbols: [symbol],
      reads: [{ symbol, tone: 'Bullish' }],
      expiresAt: f.at + 300000,
    })
  f.input.news.headlines = async (symbol) => {
    if (symbol) requested.push(symbol)
    const items = symbol ? [item(symbol)] : f.at >= start + 270000 ? [item('AAVE')] : []
    return { cached: [], unavailable: [], items }
  }
  const home = createHome(f.input)
  await home()
  f.at += 15000
  await home()
  f.at = start + 280000
  const snapshot = await home()
  assert.deepEqual(requested, ['AAVE', 'AVAX', 'AVAX'])
  assert.deepEqual(
    snapshot.coins.map(({ news }) => news[0]?.expiresAt),
    [f.at + 300000, f.at + 300000],
  )
})

test('Home does not revive removed or mistagged stories after refreshing a source', async () => {
  const f = newsClock()
  await f.home()
  await tick()
  f.at += 15000
  const prior = await f.home()
  const selected = prior.coins.find((c) => c.news.length && !['SOL', 'BTC'].includes(c.symbol))
  assert.ok(selected)
  f.respond = (coin, row) =>
    coin === 'bitcoin' ? [row] : coin === 'solana' ? [] : [{ ...row, related_coin_ids: ['bitcoin'] }]
  f.at = start + 285000
  const refreshed = await f.home()
  assert.deepEqual(refreshed.coins.find((c) => c.symbol === 'SOL').news, [])
  assert.deepEqual(refreshed.coins.find((c) => c.symbol === selected.symbol).news, [])
  assert.equal(refreshed.coins.find((c) => c.symbol === 'BTC').news.length, 1)
})

test('duplicate headlines use the newer verified row without borrowing time from a cached copy', async () => {
  const f = fixture()
  const original = story(1, 'Bullish', { expiresAt: start + 300000 })
  const scoped = { cached: [], unavailable: [], items: [original] }
  f.input.news.headlines = async (symbol) => (symbol ? scoped : f.stories)
  const home = createHome(f.input)
  await home()
  f.at += 15000
  f.stories.items = [{ ...original, expiresAt: start + 17000 }]
  const [coin] = (await home()).coins
  assert.equal(coin.news.length, 1)
  assert.equal(coin.news[0].expiresAt, original.expiresAt)
  scoped.cached.push('CoinGecko news')
  assert.equal((await home()).coins[0].news[0].expiresAt, start + 17000)
  f.at += 2000
  assert.deepEqual((await home()).coins[0].news, [])
})

test('a failed early check preserves the original Home deadlines and never revives expired rows', async () => {
  const f = newsClock()
  const initial = await f.home()
  const ids = (snapshot) =>
    snapshot.coins.flatMap((c) =>
      c.news.filter((n) => n.kind === 'news').map(({ id, expiresAt }) => [id, expiresAt]),
    )
  assert.equal(ids(initial).length, 2)
  f.respond = (coin, row) => {
    if (coin !== 'bitcoin') throw Error('provider offline')
    return [row]
  }
  f.at = start + 275000
  assert.deepEqual(ids(await f.home()), ids(initial))
  f.at = start + 299999
  assert.deepEqual(ids(await f.home()), ids(initial))
  f.at++
  assert.deepEqual(ids(await f.home()), [])
})

test('Home pairs a new quote after a cold start on an older but still fresh batch', async () => {
  const f = fixture()
  const anchor = start - 50000
  const batch = () => Math.floor((f.at - anchor) / 55000)
  const updated = () => anchor + batch() * 55000
  f.input.feed.crypto = async () => ({
    updated: updated(),
    markets: [{ ...quote('SOL', 1, 100, updated()), price: 60 + batch() }],
  })
  f.input.opportunities = async () => {
    f.calls.setups++
    return {
      updated: updated(),
      total: 20,
      scanned: 20,
      items: [
        {
          symbol: 'SOL',
          price: 60 + batch(),
          setup: { ...signal, entry: 60 + batch(), expires: start + 180000 },
        },
      ],
    }
  }
  const home = createHome(f.input)
  for (const seconds of [0, 5, 20, 35, 50, 65, 80, 95, 110, 125]) {
    f.at = start + seconds * 1000
    const [coin] = (await home()).coins
    assert.equal(coin.price, 60 + batch())
    assert.equal(coin.setups[0]?.entry, coin.price)
  }
  assert.equal(f.calls.setups, 4)
})

test('global stories share the News cache, skip calendars and cost one extra read per new ticker', async () => {
  const calls = []
  const reader = createNews({
    key: 'test',
    request: async (url) => {
      calls.push(new URL(url))
      return Response.json([])
    },
  })
  await Promise.all([
    reader.headlines(),
    reader.headlines(),
    reader.headlines('SOL'),
    reader.headlines('SOL'),
  ])
  assert.equal(calls.length, 3)
  assert.ok(calls.every((url) => url.hostname === 'pro-api.coingecko.com'))
  assert.equal(calls.filter((url) => url.searchParams.get('coin_id') === 'solana').length, 1)
  const unavailable = await createNews({ request: () => assert.fail('unconfigured') }).headlines()
  assert.deepEqual(unavailable.unavailable, ['CoinGecko news', 'CoinGecko AI'])
})

test('Home checks the hottest coin on open and after idle, then revisits gaps without starving rotation', async () => {
  const f = fixture()
  let leader = 'ZEC'
  f.input.feed.crypto = async () => ({
    updated: f.at,
    markets: coinSymbols.map((s) => quote(s, s === leader ? -10 : 1, 100, f.at)),
  })
  const home = createHome(f.input)
  const poll = async (second) => {
    f.at = start + second * 1000
    const [snapshot] = await Promise.all([home(), home(), home()])
    await tick()
    assert.equal(snapshot.coins[0].symbol, leader)
    return snapshot.coins[0]
  }
  await poll(0)
  const { scans } = f.calls
  assert.deepEqual(
    scans.map(([s]) => s),
    ['ZEC', 'BTC', 'ETH', 'SOL'],
  )
  const initial = scans.length
  f.samples.items = ['Long', 'Short'].map((side, i) => ({
    ...whale,
    id: id(i + 1),
    symbol: 'ZEC',
    side,
    venue: 'Hyperliquid',
  }))
  assert.equal((await poll(5)).whales.length, 2)
  assert.equal(scans.length, initial)
  f.samples.items = []
  for (let second = 20; second <= 425; second += 15) await poll(second)
  const visits = scans.filter(([s]) => s === leader).map(([, at]) => (at - start) / 1000)
  assert.ok(visits.length >= 3, 'a leader missing its sample must return before the full rotation')
  assert.ok(visits[1] <= 150)
  assert.equal(new Set(scans.map(([s]) => s)).size, coinSymbols.length)
  for (const [, at] of scans) assert.ok(scans.filter(([, t]) => t >= at && t < at + 60000).length <= 6)
  leader = 'JUP'
  const before = scans.length
  await poll(700)
  assert.equal(scans[before][0], leader)
})

test('verified leaders with both sides leave discovery slots available to other coins', async () => {
  const f = fixture()
  f.input.feed.crypto = async () => ({
    updated: f.at,
    markets: coinSymbols.map((s) => quote(s, s === 'ZEC' ? -10 : 1, 100, f.at)),
  })
  const home = createHome(f.input)
  await home()
  await tick()
  for (let second = 15; second <= 270; second += 15) {
    f.at = start + second * 1000
    f.samples.items = ['Long', 'Short'].map((side, i) => ({
      ...whale,
      id: id(i + 1),
      symbol: 'ZEC',
      side,
      observed: f.at,
    }))
    await home()
    await tick()
  }
  assert.equal(f.calls.scans.filter(([s]) => s === 'ZEC').length, 1)
  assert.ok(new Set(f.calls.scans.map(([s]) => s)).size >= 15)
})

test('a pending ticker check is distinct from a fresh page with no stories', async () => {
  const f = fixture()
  f.quotes = [quote('ZEC', -10), quote('NEAR', -8)]
  f.samples.coverage.set('ZEC', { at: f.at, unavailable: [] })
  const home = createHome(f.input)
  const [zec, near] = (await home()).coins
  assert.deepEqual(zec.news, [])
  assert.deepEqual(zec.partial, [])
  assert.deepEqual(near.partial, ['whales', 'news'])
  f.at += 15000
  assert.deepEqual((await home()).coins[1].partial, ['whales'])
  f.stories.cached = ['CoinGecko news']
  f.at += 15000
  assert.deepEqual((await home()).coins[0].partial, ['news'])
})

test('incomplete setup flags belong to the market with mismatched prices', async () => {
  const f = fixture()
  f.quotes = [quote('SOL', 5), quote('BTC')]
  f.setups.items = [{ symbol: 'SOL', price: 99, setup: signal }]
  const [sol, btc] = (await createHome(f.input)()).coins
  assert.ok(sol.partial.includes('setups'))
  assert.ok(!btc.partial.includes('setups'))
})
