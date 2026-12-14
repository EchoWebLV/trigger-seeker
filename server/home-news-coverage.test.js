import test from 'node:test'
import assert from 'node:assert/strict'
import { createHome } from './home.js'
import { coinSymbols, universe } from './markets.js'
import { createNews } from './news.js'

const start = Date.parse('2026-12-14T18:00:00Z')
const story = (symbol, ai = false) => ({
  type: 'news',
  title: symbol + (ai ? ' insight' : ' rises 2%'),
  description: 'Report',
  source_name: 'Publisher',
  url: 'https://example.com/' + symbol,
  related_coin_ids: [universe[symbol]],
  posted_at: new Date(start - 1000).toISOString(),
})

function fixture(symbols) {
  const f = {
    symbols,
    at: start,
    calls: [],
    global: [],
    rows: (symbol, ai) => [story(symbol, ai)],
  }
  const now = () => f.at
  f.news = createNews({
    now,
    key: 'test',
    request: async (url) => {
      const { hostname, pathname, searchParams } = new URL(url)
      if (hostname !== 'pro-api.coingecko.com') return Response.json({ data: [] })
      const ticker = searchParams.get('coin_id')
      const ai = pathname.endsWith('/insights')
      if (!ticker) return Response.json(ai ? [] : f.global)
      const symbol = coinSymbols.find((s) => universe[s] === ticker)
      f.calls.push({ symbol, ai, at: f.at })
      return Response.json(f.rows(symbol, ai))
    },
  })
  const home = createHome({
    now,
    news: f.news,
    feed: {
      crypto: async () => ({
        updated: f.at,
        markets: f.symbols.map((symbol, i) => ({
          symbol,
          category: 'Crypto',
          price: 100,
          change: f.symbols.length - i,
          volume: 100,
          fetchedAt: f.at,
          updated: f.at,
        })),
      }),
    },
    opportunities: async () => ({ updated: f.at, scanned: 20, total: 20, items: [] }),
    activeSignals: () => new Set(),
    copy: { scan: async () => {}, observations: () => ({ coverage: new Map(), items: [] }) },
  })
  f.poll = async (seconds) => {
    f.at = start + seconds * 1000
    const [snapshot, concurrent] = await Promise.all([home(), home()])
    assert.equal(snapshot, concurrent)
    return snapshot.coins[0].news
  }
  return f
}

test('only a successful live publisher page confirms coverage, including an empty page', async () => {
  const f = fixture(['ZEC'])
  const covered = () => f.news.peekHeadlines('ZEC').publisherFresh
  assert.equal(covered(), false)
  f.rows = () => []
  const pending = f.news.list('ZEC')
  assert.equal(covered(), false)
  await pending
  assert.equal(covered(), true)
  assert.equal(f.calls.length, 2)
  f.at += 300000
  assert.equal(covered(), false)
  f.rows = () => {
    throw Error('offline')
  }
  await f.news.list('ZEC')
  assert.equal(covered(), false)
  assert.equal(f.calls.length, 3)
})

test('the first Home poll uses fresh ticker news and insights without spending a lookup', async () => {
  const f = fixture(['ZEC', 'SOL'])
  const page = await f.news.list('ZEC')
  f.calls.length = 0
  const rows = await f.poll(0)
  assert.deepEqual(
    rows.map((n) => n.kind),
    ['news', 'insight'],
  )
  assert.deepEqual(
    rows.map((n) => n.id),
    page.items.map((n) => n.id),
  )
  assert.deepEqual(f.calls, [{ symbol: 'SOL', ai: false, at: start }])
})

test('News can fill a Home gap between ticker turns without reviving old or unrelated stories', async () => {
  const f = fixture(['ZEC'])
  f.rows = () => []
  assert.deepEqual(await f.poll(0), [])
  f.at += 4000
  f.rows = () => [
    story('ZEC', true),
    story('BTC', true),
    { ...story('ZEC', true), title: 'Old story', posted_at: new Date(start - 86400000).toISOString() },
  ]
  await f.news.list('ZEC')
  f.calls.length = 0
  assert.deepEqual(
    (await f.poll(5)).map((n) => n.title),
    [story('ZEC', true).title],
  )
  assert.deepEqual(f.calls, [])
})

test('a global exit uses an intervening News read immediately and honors each source deadline', async () => {
  const f = fixture(['ZEC', 'SOL'])
  f.global = [story('ZEC')]
  await f.poll(0)
  f.at = start + 60000
  await f.news.list('ZEC')
  f.global = []
  f.calls.length = 0
  const rows = await f.poll(270)
  assert.deepEqual(
    rows.map((n) => n.expiresAt),
    [start + 360000, start + 660000],
  )
  assert.deepEqual(f.calls, [{ symbol: 'SOL', ai: false, at: f.at }])
  f.rows = () => {
    throw Error('offline')
  }
  await f.poll(330)
  assert.deepEqual(
    (await f.poll(360)).map((n) => n.kind),
    ['insight'],
  )
  assert.deepEqual(await f.poll(660), [])
})

test('a newly uncovered hot coin takes the next available turn ahead of an older cold tail', async () => {
  const f = fixture(['SOL', 'ETH', 'AVAX'])
  f.rows = () => []
  f.global = [story('ZEC')]
  await f.poll(0)
  f.symbols.unshift('ZEC')
  await f.poll(15)
  f.global = []
  f.rows = (symbol) => [story(symbol)]
  assert.equal((await f.poll(270))[0]?.title, story('ZEC').title)
  assert.deepEqual(
    f.calls.map((c) => c.symbol),
    ['SOL', 'ETH', 'ZEC'],
  )
})

test('a hot global exit can interrupt a chain of renewals when the next deadline allows', async () => {
  const f = fixture(['ZEC', 'SOL', 'ETH', 'BTC', 'XRP'])
  f.global = [story('ZEC')]
  for (const second of [0, 15, 30, 45]) await f.poll(second)
  f.global = []
  assert.deepEqual(await f.poll(270), [])
  assert.equal((await f.poll(285))[0]?.title, story('ZEC').title)
  for (const second of [300, 315, 330]) await f.poll(second)
  assert.deepEqual(
    f.calls.slice(4).map((c) => c.symbol),
    ['SOL', 'ZEC', 'ETH', 'BTC', 'XRP'],
  )
})

test('after idle, expired and missing tickers follow current rank, behind an imminent renewal', async () => {
  const f = fixture(['ETH', 'SOL', 'ZEC', 'XRP'])
  await f.poll(0)
  await f.poll(15)
  f.symbols = ['ZEC', 'SOL', 'ETH', 'XRP']
  await f.poll(285)
  assert.equal(f.calls.at(-1).symbol, 'ETH')
  assert.equal((await f.poll(900))[0]?.title, story('ZEC').title)
  await f.poll(915)
  assert.deepEqual(
    f.calls.map((c) => c.symbol),
    ['ETH', 'SOL', 'ETH', 'ZEC', 'SOL'],
  )
})

test('a full rotation still reaches every coin under renewal pressure, one ticker per 15s', async () => {
  const f = fixture(coinSymbols)
  for (let i = 0; i < 45; i++) await f.poll(i * 15)
  assert.equal(new Set(f.calls.map((c) => c.symbol)).size, coinSymbols.length)
  assert.ok(f.calls.every((c, i) => !c.ai && (!i || c.at - f.calls[i - 1].at >= 15000)))
})

test('a change of leader cannot leave the new top coin empty behind continuous renewals', async () => {
  const first = ['BTC', 'SOL', 'ZEC']
  const f = fixture([...first, ...coinSymbols.filter((s) => !first.includes(s))])
  for (let second = 0; second < 330; second += 15) await f.poll(second)
  f.symbols = ['ZEC', ...f.symbols.filter((s) => s !== 'ZEC')]
  let consecutive = 0
  for (let second = 330; second <= 1200; second += 15) {
    const rows = await f.poll(second)
    consecutive = rows.length ? 0 : consecutive + 1
    assert.ok(consecutive <= 2, 'ZEC still empty at ' + second + 's')
  }
  assert.equal(new Set(f.calls.map((c) => c.symbol)).size, coinSymbols.length)
  assert.ok(f.calls.every((c, i) => !i || c.at - f.calls[i - 1].at >= 15000))
})
