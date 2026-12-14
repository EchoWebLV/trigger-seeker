import test from 'node:test'
import assert from 'node:assert/strict'
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }
import { isCached, nextCalendarDeadline, nextEvent, readCalendar, readNews } from '../desktop/newsFeed.ts'
import { createNews } from './news.js'

const day = 86400000
const start = Date.parse('2026-12-14T15:00:00Z')
const article = {
  title: 'Solana security review',
  url: 'https://crypto.news/solana-review/',
  posted_at: '2026-12-14T14:49:58Z',
  type: 'news',
  source_name: 'Crypto.news',
  related_coin_ids: ['solana', 'bitcoin', 'solana', 'nvidia'],
}
const insight = {
  title: 'Solana network activity',
  description: 'A new listing is under review.',
  posted_at: '2026-12-14T14:56:26.423683Z',
  related_coin_ids: ['solana'],
}
const unlock = {
  date: '2026-12-18',
  token: 'pump-pump-fun',
  symbol: 'PUMP',
  amount: 4984620051.92,
  pct_circulating: 1.4256,
  basis: ['on-chain vesting (Streamflow)'],
  categories: ['Streamflow vesting'],
}
const ppi = {
  date: '2026-12-15',
  kind: 'ppi',
  token: 'btc-bitcoin',
  symbol: 'BTC',
  title: 'US PPI release',
  past_events_like_it: { page: 'https://pattern.plus/pattern/ppi' },
}
const earnings = {
  symbol: 'NVDA',
  marketPubkey: pins.NVDA.marketPubkey,
  metadata: { earningsDatesV2: [{ date: '2027-02-24', time: 'amc' }] },
}

function fixture(key = 'private-test-key') {
  const sources = {
    news: [article],
    insights: [insight],
    'unlocks.json': { as_of: '2026-12-14', data: [unlock] },
    'calendar.json': { data: [ppi] },
    markets: { markets: [earnings] },
  }
  const calls = []
  let time = start
  const feed = createNews({
    key,
    now: () => time,
    async request(url, options) {
      const endpoint = new URL(url)
      calls.push({ endpoint, ...options })
      const data = sources[endpoint.pathname.split('/').at(-1)]
      if (data instanceof Error) throw data
      return {
        ok: data !== undefined,
        redirected: data?.redirected,
        json: async () => (data?.redirected ? [article] : data),
      }
    },
  })
  return { feed, sources, calls, advance: (ms) => (time += ms) }
}

test('global news and AI have separate sources, stable IDs, strict market IDs and newest-first ordering', async () => {
  const { feed, calls, sources } = fixture()
  sources.news.push(
    { ...article, title: 'Global article', url: 'https://example.com/world', related_coin_ids: [] },
    { ...article, title: 'Same URL', url: article.url + '?utm_source=test' },
    { ...article, title: ' solana   SECURITY review ', url: 'https://example.com/duplicate' },
  )
  const result = await feed.list()
  assert.equal(result.updated, start)
  assert.deepEqual(result.unavailable, [])
  assert.deepEqual(result.cached, [])
  assert.deepEqual(
    result.items.map((row) => row.kind),
    ['insight', 'news', 'news'],
  )
  const [ai, news, global] = result.items
  assert.equal(ai.at, Date.parse(insight.posted_at))
  assert.equal(ai.detail, insight.description)
  assert.equal(ai.source, 'CoinGecko AI')
  assert.equal(ai.url, 'https://www.coingecko.com/en/coins/solana')
  assert.deepEqual(ai.labels, [])
  assert.deepEqual(
    ai.reads.map((row) => row.symbol),
    ['SOL'],
  )
  assert.deepEqual(news.symbols, ['SOL', 'BTC'])
  assert.deepEqual(
    news.reads.map(({ symbol, tone }) => [symbol, tone]),
    [
      ['SOL', 'Mixed'],
      ['BTC', 'Mixed'],
    ],
  )
  assert.deepEqual(global.symbols, [])
  assert.deepEqual(global.reads, [])
  assert.ok(result.events.every((row) => !('reads' in row)))
  assert.deepEqual(new Set(news.labels), new Set(['Review', 'Security']))
  assert.equal(news.source, article.source_name)
  assert.equal(news.cached, false)
  assert.ok(calls.every(({ endpoint }) => !endpoint.searchParams.has('coin_id')))
  const filtered = await feed.list('SOL')
  assert.deepEqual(
    filtered.items.map((row) => row.id),
    [ai.id, news.id],
  )
  assert.deepEqual(
    filtered.events.map((row) => row.kind),
    ['macro'],
  )
  assert.equal(calls.length, 7)
  const gecko = calls.filter(({ endpoint }) => endpoint.hostname === 'pro-api.coingecko.com')
  assert.equal(gecko.length, 4)
  for (const { endpoint, headers, signal, redirect } of calls) {
    assert.equal(redirect, 'error')
    assert.ok(signal instanceof AbortSignal)
    assert.equal(endpoint.href.includes('private-test-key'), false)
    if (endpoint.hostname === 'pro-api.coingecko.com') {
      assert.equal(headers['x-cg-pro-api-key'], 'private-test-key')
      assert.equal(endpoint.searchParams.get('per_page'), '20')
      if (endpoint.pathname.endsWith('/news')) assert.equal(endpoint.searchParams.get('type'), 'news')
    } else assert.equal(JSON.stringify(headers || {}).includes('private-test-key'), false)
  }
  assert.ok(gecko.slice(2).every(({ endpoint }) => endpoint.searchParams.get('coin_id') === 'solana'))
})

test('reads follow the headline for each exact coin across scopes, independent of AI detail', async () => {
  const { feed, sources } = fixture()
  sources.news[0] = { ...article, title: 'Bitcoin climbs as Solana falls 6%' }
  sources.insights[0] = { ...insight, title: 'Solana update', description: 'SOL surges 12%.' }
  const global = await feed.list()
  const filtered = await feed.list('BTC')
  const [ai, news] = global.items
  assert.deepEqual(filtered.items, [news])
  assert.deepEqual(
    news.reads.map((row) => row.tone),
    ['Bearish', 'Bullish'],
  )
  assert.equal(ai.reads[0].tone, 'Mixed')
})

test('news and insight expiries follow successful refreshes even on retries and older stories', async () => {
  const { feed, sources, advance } = fixture()
  sources.news[0] = { ...article, posted_at: new Date(start - 2 * day).toISOString() }
  const [ai, news] = (await feed.list()).items
  assert.equal(ai.expiresAt, start + 600000)
  assert.equal(news.expiresAt, start + 300000)
  advance(299999)
  const pending = feed.list()
  advance(1)
  assert.deepEqual((await pending).items, [ai, { ...news, cached: true }])
  sources.news = new Error('Try later')
  assert.deepEqual((await feed.list()).items, [ai, { ...news, cached: true }])
  advance(60000)
  sources.news = [{ ...article, title: 'SOL rises' }]
  const refreshed = (await feed.list()).items.find((row) => row.kind === 'news')
  assert.equal(refreshed.expiresAt, start + 660000)
  assert.equal(refreshed.cached, false)
  assert.equal(refreshed.reads[0].tone, 'Bullish')
  advance(240000)
  sources.insights = undefined
  assert.deepEqual(
    (await feed.list()).items.find((row) => row.kind === 'insight'),
    { ...ai, cached: true },
  )
})

test('Home prefetch failure leaves normal News freshness and original deadlines unchanged', async () => {
  const { feed, calls, sources, advance } = fixture()
  const initial = await feed.list('SOL')
  const article = initial.items.find((row) => row.kind === 'news')
  advance(275000)
  sources.news = new Error('offline')
  assert.deepEqual((await feed.list('SOL')).items, initial.items)
  assert.equal(calls.length, 5)
  const checked = await feed.headlines('SOL')
  assert.equal(calls.length, 6)
  assert.deepEqual(checked.items, [article])
  assert.deepEqual((await feed.list('SOL')).items, initial.items)
  assert.equal(calls.length, 6)
  advance(25000)
  const expired = await feed.list('SOL')
  assert.deepEqual(expired.cached, ['CoinGecko news'])
  assert.deepEqual(
    expired.items.find((row) => row.kind === 'news'),
    { ...article, cached: true },
  )
  assert.equal(calls.length, 7)
})

test('untrusted URLs, invalid dates, unknown types and partial coin matches never become market stories', async () => {
  const { feed, sources } = fixture()
  const urls = [
    'http://example.org/a',
    'https://localhost/a',
    'https://127.0.0.1/a',
    'https://[::1]/a',
    'https://example.com@evil.org/a',
    'https://example.org:9000/a',
    'javascript:alert(1)',
    'https://example.org/\u202edoc',
    'https://example.org/\nabc',
    'https://example.org/' + 'a'.repeat(2048),
  ]
  sources.news = [
    ...urls.map((url, i) => ({ ...article, url, title: 'Bad ' + i })),
    ...['2026-12-14T15:01:00Z', '2026-11-31T02:00:00Z', '2026-12-01T10:00:00Z', null].map((posted_at) => ({
      ...article,
      posted_at,
    })),
    null,
    { ...article, type: 'sponsored' },
    { ...article, related_coin_ids: ['solana-meme', 'SOL'] },
    { ...article, related_coin_ids: 'solana' },
    {
      ...article,
      title: 'Token unlock\u202e and delisting\n' + 'x'.repeat(400),
      source_name: '<b>Outlet</b>',
    },
  ]
  sources.insights = [
    { ...insight, description: '' },
    { ...insight, title: 'Wrong coin', related_coin_ids: ['ethereum'] },
    { ...insight, description: '\u0000' + 'a'.repeat(500), url: 'https://invalid.org/bad' },
  ]
  const { items } = await feed.list('SOL')
  assert.equal(items.length, 2)
  assert.equal(items[0].url, 'https://www.coingecko.com/en/coins/solana')
  assert.ok(items[0].detail.length <= 300)
  assert.ok(items[1].title.length <= 180)
  assert.doesNotMatch(JSON.stringify(items), /[<>\u202e]|\\u0000/)
  assert.deepEqual(new Set(items[1].labels), new Set(['Unlock', 'Delisting']))
})

test('events feed uses exact token IDs, source attribution and UTC dates and keeps projections distinct', async () => {
  const { feed, calls, sources } = fixture()
  sources['unlocks.json'].data.push(
    unlock,
    { ...unlock, symbol: 'PUMP', token: 'pump-other' },
    { ...unlock, symbol: 'RAY', token: 'ray-raydium', date: '2026-12-20' },
    {
      ...unlock,
      symbol: 'SKR',
      token: 'skr-seeker',
      date: '2026-12-22',
      amount: 99997969.33,
      pct_circulating: 1.7544,
      basis: ["projected from the circulating supply's own regular steps"],
      categories: ['Projected monthly release'],
    },
    {
      ...unlock,
      symbol: 'SUI',
      token: 'sui-sui',
      date: '2027-01-01',
      basis: ['project documents, matched to the circulating supply history'],
    },
    {
      ...unlock,
      symbol: 'JUP',
      token: 'jup-jupiter-exchange-token',
      date: '2027-01-31',
      basis: ['on-chain vesting (Jupiter Lock)'],
    },
    { ...unlock, date: '2027-02-30' },
    { ...unlock, date: '2026-12-13' },
    { ...unlock, date: '2027-03-15' },
    { ...unlock, date: '2027-01-15', amount: -1 },
    { ...unlock, date: '2027-01-16', basis: [] },
  )
  sources['calendar.json'].data.push(
    { ...ppi, kind: 'unlock', symbol: 'PUMP', token: 'pump-pump-fun' },
    { ...ppi, kind: 'vote', symbol: 'AAVE', token: 'aave-aave', title: 'Partnership vote' },
    { ...ppi, kind: 'vote', symbol: 'AAVE', token: 'unrelated' },
    { ...ppi, kind: 'fees_drop' },
  )
  const { items, unavailable } = await feed.events()
  assert.equal(calls.length, 3)
  assert.deepEqual(unavailable, [])
  assert.deepEqual(
    items.map((item) => item.symbols.join()),
    ['', 'AAVE', 'PUMP', 'RAY', 'SKR', 'SUI', 'JUP', 'NVDA'],
  )
  const [macro, vote, pump, , skr, sui, , stock] = items
  assert.equal(macro.kind, 'macro')
  assert.equal(macro.url, ppi.past_events_like_it.page)
  assert.equal(vote.kind, 'vote')
  assert.equal(pump.at, Date.parse('2026-12-18T00:00:00Z'))
  assert.match(pump.detail, /4,984,620,051.92 PUMP/)
  assert.match(pump.detail, /1.4256% of circulating supply/)
  assert.match(pump.detail, /Streamflow/)
  assert.equal(pump.kind, 'unlock')
  assert.equal(skr.kind, 'supply')
  assert.match(skr.title, /projected/i)
  assert.ok(sui.labels.includes('Planned'))
  assert.ok(
    items
      .slice(0, -1)
      .every(
        (item) => item.source === 'Data: PatternPlus' && new URL(item.url).origin === 'https://pattern.plus',
      ),
  )
  assert.equal(stock.kind, 'earnings')
  assert.match(stock.title, /estimated/i)
  assert.equal(stock.at, Date.parse('2027-02-24'))
  const selected = await feed.list('PUMP')
  assert.deepEqual(selected.events, [macro, pump])
})

test('stocks and metals never fetch crypto articles, and earnings require a pinned stock within the calendar window', async () => {
  const { feed, calls, sources } = fixture()
  sources.markets = [
    {
      ...earnings,
      metadata: {
        earningsDatesV2: [
          { date: '2026-12-13' },
          { date: '2027-03-14' },
          { date: '2027-03-15' },
          { date: '2027-02-30' },
        ],
      },
    },
    { ...earnings, symbol: 'META' },
    { ...earnings, symbol: 'SPY', marketPubkey: pins.SPY.marketPubkey },
    null,
  ]
  const result = await feed.list('NVDA')
  assert.deepEqual(result.items, [])
  assert.deepEqual(
    result.events.map((r) => r.kind),
    ['macro', 'earnings'],
  )
  assert.equal(result.events[1].at, Date.parse('2027-03-14'))
  assert.deepEqual(
    (await feed.list('GOLD')).events.map((r) => r.kind),
    ['macro'],
  )
  assert.equal((await feed.events()).items.filter((r) => r.kind === 'earnings').length, 1)
  await assert.rejects(feed.list('toString'), /Unknown market/)
  assert.equal(calls.length, 3)
})

test('no CoinGecko key skips both endpoints and partial failures leave healthy sources available', async () => {
  const { feed, sources, calls } = fixture('')
  sources.markets = { markets: [{ ...earnings, marketPubkey: 'wrong' }] }
  sources['unlocks.json'] = { as_of: '2026-12-01', data: [unlock] }
  const result = await feed.list()
  assert.equal(calls.length, 3)
  assert.deepEqual(result.items, [])
  assert.deepEqual(
    result.events.map((row) => row.kind),
    ['macro'],
  )
  assert.deepEqual(
    new Set(result.unavailable),
    new Set(['CoinGecko news', 'CoinGecko AI', 'PatternPlus unlocks', 'Phoenix earnings']),
  )
})

test('shared refreshes, independent failures, retry delay and hard expiry never leak raw errors', async () => {
  const { feed, sources, calls, advance } = fixture()
  await Promise.all([feed.list(), feed.list(), feed.events(), feed.list('NVDA')])
  assert.equal(calls.length, 5)
  advance(31 * 60000)
  sources.news = new Error('private-test-key')
  sources['calendar.json'] = { data: 'invalid' }
  sources.markets = undefined
  const result = await feed.list()
  assert.equal(calls.length, 10)
  assert.equal(JSON.stringify(result).includes('private-test-key'), false)
  assert.deepEqual(
    new Set(result.cached),
    new Set(['CoinGecko news', 'PatternPlus calendar', 'Phoenix earnings']),
  )
  assert.deepEqual(
    result.items.map((row) => row.cached),
    [false, true],
  )
  assert.deepEqual(
    result.events.map((row) => row.cached),
    [true, false, true],
  )
  advance(15000)
  await feed.list()
  assert.equal(calls.length, 10)
  advance(day)
  const expired = await feed.list()
  assert.deepEqual(expired.cached, [])
  assert.deepEqual(new Set(expired.unavailable), new Set(result.cached))
  assert.deepEqual(
    expired.items.map((row) => row.kind),
    ['insight'],
  )
  assert.deepEqual(
    expired.events.map((row) => row.kind),
    ['unlock'],
  )
})

test('a calendar cached before midnight drops yesterday on the next read', async () => {
  const { feed, sources, calls, advance } = fixture()
  sources['calendar.json'].data = [{ ...ppi, date: '2026-12-14' }]
  advance(9 * 3600000 - 1000)
  assert.equal((await feed.events()).items[0].kind, 'macro')
  advance(1000)
  assert.equal((await feed.events()).items[0].kind, 'unlock')
  assert.equal(calls.length, 3)
})

test('a future unlock cannot become a warning as its snapshot expires at UTC midnight', async () => {
  const { feed, sources, advance } = fixture()
  const midnight = Date.parse('2026-12-15')
  const checked = midnight - 10000
  advance(checked - start)
  sources['unlocks.json'] = { as_of: '2026-12-13', data: [{ ...unlock, date: '2026-12-21' }] }
  sources.markets = [{ ...earnings, metadata: { earningsDatesV2: [{ date: '2026-12-21' }] } }]
  const calendar = readCalendar(await feed.events())
  const news = readNews({ ...(await feed.list()), calls: [] })
  assert.deepEqual(news.events, calendar.items)
  assert.deepEqual(
    news.items.map((row) => row.expiresAt),
    [checked + 600000, checked + 300000],
  )
  const unlockRow = calendar.items.find((row) => row.kind === 'unlock')
  assert.equal(unlockRow.expiresAt, midnight)
  assert.equal(nextCalendarDeadline(calendar, checked), midnight)
  assert.equal(nextEvent(calendar, 'PUMP', checked), undefined)
  assert.equal(isCached(unlockRow, news, midnight - 1), false)
  assert.equal(isCached(unlockRow, news, midnight), true)
  assert.equal(nextEvent(calendar, 'PUMP', midnight), undefined)
  const otherExpiry = checked + 30 * 60000
  assert.equal(nextEvent(calendar, 'NVDA', midnight).expiresAt, otherExpiry)
  assert.equal(nextCalendarDeadline(news, midnight), otherExpiry)

  advance(10000)
  const failed = await feed.events()
  assert.deepEqual(failed.cached, ['PatternPlus unlocks'])
  assert.deepEqual(
    failed.items.find((row) => row.kind === 'unlock'),
    { ...unlockRow, cached: true },
  )
  assert.equal(nextEvent(failed, 'PUMP', midnight), undefined)
})

test('event deadlines survive newer checks, with a UTC day cap on legacy events only', async () => {
  const { feed, advance } = fixture()
  const midnight = Date.parse('2026-12-15')
  const checked = midnight - 10000
  advance(checked - start)
  const news = readNews({ ...(await feed.list()), calls: [] })
  const calendar = readCalendar(await feed.events())
  const row = calendar.items.find((event) => event.kind === 'unlock')
  const legacy = { ...row }
  delete legacy.expiresAt
  const legacyCalendar = { ...calendar, items: [legacy] }
  assert.equal(nextEvent(legacyCalendar, 'PUMP', midnight - 1), legacy)
  assert.equal(nextEvent(legacyCalendar, 'PUMP', midnight), undefined)
  assert.equal(isCached(news.items[0], news, midnight), false)
  assert.equal(nextEvent({ ...calendar, items: [{ ...row, expiresAt: 'bad' }] }, 'PUMP', checked), undefined)
  assert.equal(nextEvent({ ...calendar, items: [{ ...row, cached: true }] }, 'PUMP', midnight), undefined)
  const refreshed = { ...calendar, updated: midnight }
  assert.equal(nextCalendarDeadline(refreshed, midnight), row.expiresAt)
  assert.equal(nextEvent(refreshed, 'PUMP', row.expiresAt - 1), row)
  assert.equal(nextEvent(refreshed, 'PUMP', row.expiresAt), undefined)
})

test('PatternPlus freshness ends at the as_of UTC cutoff before the normal refresh interval', async () => {
  const { feed, sources, calls, advance } = fixture()
  sources['calendar.json'].as_of = '2026-12-13'
  sources['unlocks.json'].as_of = '2026-12-13'
  advance((9 * 60 - 1) * 60000)
  const first = await feed.events()
  assert.deepEqual(first.cached, [])
  assert.equal(first.items[0].kind, 'macro')
  const pending = feed.events()
  advance(2 * 60000)
  assert.equal((await pending).items[0].cached, true)
  sources['unlocks.json'].as_of = '2026-12-15'
  const after = await feed.events()
  assert.equal(calls.length, 5)
  assert.deepEqual(after.cached, ['PatternPlus calendar'])
  assert.deepEqual(after.items[0], { ...first.items[0], cached: true })
  assert.equal(after.items[1].cached, false)
  advance(60000)
  sources['calendar.json'].as_of = '2026-12-15'
  assert.deepEqual((await feed.events()).cached, [])
  assert.equal(calls.length, 6)
})

test('malformed dated PatternPlus rows and invalid pinned earnings retain marked fallback data', async () => {
  const { feed, sources, advance } = fixture()
  const first = await feed.events()
  advance(31 * 60000)
  sources['unlocks.json'] = { data: [{ date: '2026-12-18' }] }
  sources['calendar.json'] = { data: [{ date: '2026-12-15', kind: 'ppi' }] }
  sources.markets = [{ ...earnings, metadata: { earningsDatesV2: [{ date: 'invalid' }] } }]
  const result = await feed.events()
  assert.deepEqual(result.cached, ['PatternPlus unlocks', 'PatternPlus calendar', 'Phoenix earnings'])
  assert.deepEqual(result.unavailable, [])
  assert.deepEqual(
    result.items,
    first.items.map((row) => ({ ...row, cached: true })),
  )
})

test('valid unsupported PatternPlus events and empty earnings replace old rows without a failure', async () => {
  const { feed, sources, advance } = fixture()
  assert.equal((await feed.events()).items.length, 3)
  advance(31 * 60000)
  sources['unlocks.json'] = { data: [{ ...unlock, symbol: 'WELL', token: 'well-moonwell' }] }
  sources['calendar.json'] = { data: [{ ...ppi, kind: 'opex', title: 'Bitcoin options expiry' }] }
  sources.markets = [{ ...earnings, metadata: { earningsDatesV2: [] } }]
  const result = await feed.events()
  assert.deepEqual(result.cached, [])
  assert.deepEqual(result.unavailable, [])
  assert.deepEqual(result.items, [])
})

test('estimated earnings stay visible throughout the UTC date and expire at midnight without a refresh', async () => {
  const { feed, sources, calls, advance } = fixture()
  sources.markets = [{ ...earnings, metadata: { earningsDatesV2: [{ date: '2026-12-14', time: 'bmo' }] } }]
  advance(9 * 3600000 - 1)
  const [event] = (await feed.list('NVDA')).events
  assert.equal(event.kind, 'earnings')
  assert.deepEqual(event.labels, ['Estimated'])
  assert.equal(event.at, Date.parse('2026-12-14T00:00:00Z'))
  assert.doesNotMatch(JSON.stringify(event), /bmo|reported|completed/i)
  assert.deepEqual((await feed.events()).items[0], event)
  advance(1)
  assert.equal(
    (await feed.events()).items.some((item) => item.kind === 'earnings'),
    false,
  )
  assert.deepEqual(
    (await feed.list('NVDA')).events.map((item) => item.kind),
    ['macro'],
  )
  assert.equal(calls.length, 3)
})

test('redirect responses and invalid documents fail independently and a successful retry clears the gap', async () => {
  const { feed, sources, calls, advance } = fixture()
  sources['calendar.json'] = { file: 'unlocks', data: [ppi] }
  sources['unlocks.json'] = { data: [null, { date: 'not a day' }] }
  sources.news = { redirected: true }
  sources.insights = ['bad response']
  const result = await feed.list()
  assert.deepEqual(result.items, [])
  assert.deepEqual(
    result.events.map((row) => row.kind),
    ['earnings'],
  )
  assert.deepEqual(
    new Set(result.unavailable),
    new Set(['PatternPlus unlocks', 'PatternPlus calendar', 'CoinGecko news', 'CoinGecko AI']),
  )
  advance(60000)
  sources.news = [article]
  sources.insights = [insight]
  sources['calendar.json'] = { file: 'calendar', data: [ppi] }
  sources['unlocks.json'] = { file: 'unlocks', data: [unlock] }
  const recovered = await feed.list()
  assert.equal(calls.length, 9)
  assert.deepEqual(recovered.unavailable, [])
  assert.deepEqual(recovered.cached, [])
  assert.equal(recovered.items.length, 2)
  assert.equal(recovered.events.length, 3)
})

test('AI summaries for the same coin keep separate headlines and share one official overview link', async () => {
  const { feed, sources } = fixture()
  sources.insights.push({ ...insight, title: 'Market review' }, insight)
  const { items } = await feed.list('SOL')
  const summaries = items.filter((row) => row.kind === 'insight')
  assert.equal(summaries.length, 2)
  assert.equal(summaries[0].url, summaries[1].url)
  assert.notEqual(summaries[0].id, summaries[1].id)
  assert.deepEqual(summaries[1].labels, ['Review'])
})
