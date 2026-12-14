import test from 'node:test'
import assert from 'node:assert/strict'
import { Social } from './social.js'
import { newsForSetups, paperFromNews } from './news-orders.js'

const hour = 3600000
const article = (at, extra = {}) => ({
  id: '98be2a9fa263ce43f9876543',
  title: 'Test story',
  kind: 'news',
  symbols: ['BTC', 'SOL'],
  reads: [
    { symbol: 'BTC', tone: 'Bearish' },
    { symbol: 'SOL', tone: 'Bullish' },
  ],
  cached: false,
  at: at - hour,
  expiresAt: at + 60000,
  ...extra,
})
const page = (items, extra = {}) => ({
  updated: Date.now(),
  cached: [],
  unavailable: [],
  items,
  events: [],
  ...extra,
})
function context() {
  const store = new Social(':memory:')
  const { user, token } = store.issue()
  const at = Date.now()
  const s = {
    id: 'SOL-breakout',
    name: 'Breakout',
    side: 'Long',
    status: 'Triggered',
    started: at - 10000,
    expires: at + hour,
    signalId: 'dda5678901ab234567890123',
    entry: 100,
    stop: 98,
    target: 104,
  }
  const b = {
    symbol: 'SOL',
    usd: 25,
    side: s.side,
    setupId: s.id,
    signalId: s.signalId,
    originalEntry: s.entry,
    originalTarget: s.target,
    originalStop: s.stop,
    stop: s.stop,
    target: s.target,
    newsStoryId: article(at).id,
    newsScope: '',
  }
  const quote = { symbol: 'SOL', price: 100.00002, updated: at, fetchedAt: at }
  const current = { strategies: [s], markets: [quote] }
  const feed = page([article(at)])
  const deps = { news: { list: async () => feed }, selected: async () => current, token, viewer: user, store }
  return {
    store,
    user,
    at,
    s,
    b,
    feed,
    quote,
    deps,
    place: (patch = {}) => paperFromNews(deps, { ...b, ...patch }),
  }
}

test('global Trade-ready merges relevant fresh coverage only, preserving the calendar and limiting lookups', async () => {
  const at = Date.now()
  const other = article(at, { id: '221122112211221122112211', title: 'Unrelated', symbols: [], reads: [] })
  const items = ['SOL', 'SOL', 'NVDA', 'XRP', 'BTC', 'ETH', 'RAY', 'LINK', 'DOGE', 'SUI', 'JTO', 'SKR'].map(
    (symbol) => ({
      symbol,
      setup: { signalId: 'signal', status: 'Triggered', started: at - 100, expires: at + hour, side: 'Long' },
    }),
  )
  const requested = []
  const news = {
    list: async (symbol) => {
      requested.push(symbol)
      if (!symbol) return page([other], { events: [{ kind: 'macro' }] })
      if (symbol === 'SOL')
        return page([article(at), article(at, { id: 'aa', title: 'Expired', expiresAt: at })])
      if (symbol === 'BTC') return page([article(at, { id: 'bb', title: 'Wrong direction' })])
      return page([])
    },
  }
  const merged = await newsForSetups(news, async () => ({ items, updated: at }))
  assert.equal(requested.length, 9)
  assert.equal(new Set(requested).size, 9)
  assert.ok(!requested.includes('NVDA') && !requested.includes('SKR'))
  assert.deepEqual(merged.events, [{ kind: 'macro' }])
  assert.deepEqual(new Set(merged.items.map((i) => i.id)), new Set([article(at).id, other.id]))
  requested.length = 0
  assert.deepEqual((await newsForSetups(news, async () => ({ items, updated: at - 151000 }))).items, [other])
  assert.deepEqual(requested, [undefined])
})

test('global scope verifies an extra ticker story, saves the actual quote and blocks duplicate taps', async () => {
  const { deps, place, feed, store, user, quote, b } = context()
  deps.news.list = async (s) => (s === 'SOL' ? feed : page([]))
  const results = await Promise.allSettled([place(), place()])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409)
  const [p] = store.profile(user.id, user, [quote]).positions
  assert.equal(p.newsStoryId, b.newsStoryId)
  assert.equal(p.entry, quote.price)
  assert.equal(p.target, 104)
  assert.equal(p.stop, 98)
  assert.equal(store.all('SELECT id FROM position').length, 1)
  store.write('close', user, { id: p.id }, [quote])
  assert.ok((await place({ newsScope: 'SOL' })).id)
})

test('a scoped request never substitutes the global feed or a different ticker', async () => {
  const { deps, place, feed } = context()
  deps.news.list = async (s) => (s ? page([]) : feed)
  await assert.rejects(place({ newsScope: 'SOL' }), { status: 409 })
  for (const patch of [
    { newsScope: 'BTC' },
    { newsScope: undefined },
    { newsScope: null },
    { newsStoryId: null },
    { newsStoryId: 'bad' },
    { setupId: undefined },
    { signalId: '' },
    { copyId: 'bad' },
    { usd: 26 },
    { usd: '10' },
    { riskUsd: 1 },
    { leverage: 5, sizingUsd: 5 },
    { leverage: 1 },
    { sizingUsd: 25 },
    { stop: 97 },
    { target: 106 },
    { side: 'Buy' },
    { symbol: 'NVDA' },
  ]) {
    await assert.rejects(place(patch), { status: 400 })
  }
})

test('news orders fail closed on expired, mixed, missing, unrelated or failed coverage', async () => {
  const { feed, at, place, store } = context()
  for (const change of [
    { at: at + hour },
    { at: at - 24 * hour },
    { expiresAt: undefined },
    { expiresAt: at },
    { id: 'missing' },
    { kind: 'vote' },
    { symbols: ['BTC'] },
    { cached: true },
    { cached: undefined },
    { reads: [] },
    {
      reads: [
        { symbol: 'SOL', tone: 'Bearish' },
        { symbol: 'SOL', tone: 'Bullish' },
      ],
    },
    { reads: [{ symbol: 'SOL', tone: 'Bearish' }] },
    { reads: [{ symbol: 'SOL', tone: 'Mixed' }] },
  ]) {
    feed.items = [article(at, change)]
    await assert.rejects(place(), { status: 409 })
  }
  feed.items = [article(at)]
  feed.updated = at - 300000
  await assert.rejects(place(), { status: 409 })
  feed.updated = at
  feed.unavailable = ['CoinGecko news']
  await assert.rejects(place(), { status: 409 })
  feed.unavailable = []
  feed.cached = ['CoinGecko news']
  await assert.rejects(place(), { status: 409 })
  assert.deepEqual(store.all('SELECT id FROM position'), [])
  feed.cached = ['CoinGecko AI']
  assert.ok((await place()).id)
})

test('a story, session, plan or price can expire while the card is being checked', async () => {
  for (const fail of ['expiry', 'logout', 'price', 'signal', 'levels', 'future']) {
    const { deps, feed, place, quote, s, store } = context()
    const select = deps.selected
    deps.selected = async () => {
      if (fail === 'expiry') feed.items[0].expiresAt = Date.now()
      if (fail === 'logout') store.logout(deps.token)
      if (fail === 'price') quote.stale = true
      if (fail === 'signal') s.signalId = 'new'
      if (fail === 'levels') s.target = 110
      if (fail === 'future') s.started = Date.now() + 60000
      return select()
    }
    await assert.rejects(place(), { status: fail === 'logout' ? 401 : fail === 'price' ? 503 : 409 })
    assert.equal(store.all('SELECT id FROM position').length, 0)
  }
})

test('explicit watch requests never toggle an existing alert, including retries', () => {
  const { store, user } = context()
  const thread = 'SOL-breakout'
  for (const enabled of [true, true, false, false, true]) {
    const result = store.write('watch', user, { thread, enabled })
    assert.equal(result.enabled, enabled)
    assert.equal(store.all('SELECT * FROM watching').length, Number(enabled))
  }
  assert.throws(() => store.write('watch', user, { thread, enabled: 'true' }))
  store.write('watch', user, { thread })
  assert.equal(store.all('SELECT * FROM watching').length, 0)
})
