import { createHash } from 'node:crypto'
import { universe } from './markets.js'
import { headlineReads } from './news-cards.js'
import assets from '../desktop/rwa-markets.json' with { type: 'json' }
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }

const minute = 60000
// Leave two foreground polls plus one provider timeout for Home to publish
// a replacement. Only a successful provider read can set a new deadline.
export const homeNewsLead = 35000
const day = 1440 * minute
const utcDay = (at) => Math.floor(at / day) * day
const cryptoIds = new Map(
  Object.entries(universe)
    .filter(([symbol, id]) => typeof id === 'string' && !Object.hasOwn(assets, symbol))
    .map(([symbol, id]) => [id, symbol]),
)
const gecko = 'https://pro-api.coingecko.com/api/v3/'
const pattern = 'https://pattern.plus'
const phoenix = 'https://perp-api.phoenix.trade/v1/view/exchange/markets'
const attribution = 'Data: PatternPlus'

function text(value, limit = 180) {
  if (typeof value !== 'string') return ''
  const clean = value
    .slice(0, 2048)
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/<[^<>]*>|[<>]/g, ' ')
    .replace(/\u2014/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.length <= limit ? clean : clean.slice(0, limit - 1).trimEnd() + '…'
}

function dateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
  const at = Date.parse(value)
  return Number.isFinite(at) && new Date(at).toISOString().startsWith(value) ? at : NaN
}

function story(kind, title, detail, source, url, symbols, at, labels = []) {
  const identity = [kind, title, at, symbols, kind === 'news' ? url : kind === 'vote' ? detail : '']
  const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 24)
  return { id, kind, title, detail, source, url, symbols, at, labels, cached: false }
}

// Do not accept credentials, IP literals, private hostnames, encoded hosts or unusual ports.
export function articleLink(value) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https:\/\/[a-z\d.-]+(?:[/?#]|$)/i.test(value) ||
    /[\s\p{Cc}\p{Cf}\\<>]/u.test(value)
  )
    return ''
  try {
    if (/[\p{Cc}\p{Cf}]/u.test(decodeURI(value))) return ''
    const url = new URL(value)
    if (
      !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/.test(url.hostname) ||
      /\.(?:local|localhost|internal|onion|lan)$/.test(url.hostname)
    )
      return ''
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) if (/^utm_/i.test(key)) url.searchParams.delete(key)
    return url.href.length <= 2048 ? url.href : ''
  } catch {
    return ''
  }
}

const topics = [
  ['Review', /\breview(?:s|ing|ed)?\b/i],
  [
    'Security',
    /\b(?:security|exploits?|exploited|hacks?|hacked|breach(?:es)?|vulnerabilit(?:y|ies)|phishing)\b/i,
  ],
  ['Unlock', /\b(?:unlocks?|unlocking|vesting)\b/i],
  ['Listing', /\blistings?\b/i],
  ['Delisting', /\bdelist(?:s|ed|ings?)?\b/i],
  ['Governance', /\b(?:governance|voting|votes?)\b/i],
]

function headlines(rows, kind, symbol, now) {
  if (!Array.isArray(rows)) throw Error('Invalid news feed')
  const result = []
  for (const row of rows.slice(0, 20)) {
    const ai = kind === 'insight'
    if (!Array.isArray(row?.related_coin_ids) || (!ai && row.type !== 'news')) continue
    if (!row.related_coin_ids.every((id) => typeof id === 'string')) continue
    const posted = row.posted_at
    if (typeof posted !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(posted))
      continue
    const at = Date.parse(posted)
    if (!(at > 0 && at <= now && utcDay(at) === dateOnly(posted.slice(0, 10)))) continue
    const title = text(row.title)
    const detail = ai ? text(row.description, 300) : ''
    const source = ai ? 'CoinGecko AI' : text(row.source_name, 60)
    const symbols = [...new Set(row.related_coin_ids.map((id) => cryptoIds.get(id)).filter(Boolean))]
    const coin = symbols.includes(symbol) ? symbol : symbols[0]
    const url = ai
      ? 'https://www.coingecko.com/en' + (coin ? '/coins/' + universe[coin] : '')
      : articleLink(row.url)
    if (!title || !source || !url || (ai && !detail)) continue
    const labels = topics.filter(([, match]) => match.test(title)).map(([label]) => label)
    result.push({
      ...story(kind, title, detail, source, url, symbols, at, labels),
      reads: headlineReads(title, symbols),
    })
  }
  if (rows.length && !result.length) throw Error('Malformed news rows')
  return { rows: result.filter((item) => !symbol || item.symbols.includes(symbol)) }
}

function latest(rows, now) {
  const titles = new Set()
  const urls = new Set()
  return rows
    .sort((a, b) => b.at - a.at)
    .filter((row) => {
      const title = row.title.toLowerCase()
      if (row.at > now || row.at < now - 7 * day || titles.has(title)) return false
      // Several AI summaries can link to the same coin overview.
      if (row.kind === 'news') {
        if (urls.has(row.url)) return false
        urls.add(row.url)
      }
      titles.add(title)
      return true
    })
}

const tokenIds = {
  PUMP: 'pump-pump-fun',
  RAY: 'ray-raydium',
  SKR: 'skr-seeker',
  SUI: 'sui-sui',
  JUP: 'jup-jupiter-exchange-token',
}
const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 })
const onChain = /^on-chain vesting \((Streamflow|Jupiter Lock|Sablier|Hedgey)\)$/
// A well-formed event outside our coverage still establishes that the feed is working.
const unsupported = Symbol('unsupported')
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0
function unlock(row, at) {
  const { symbol, token, amount, pct_circulating: pct, basis } = row
  if (!nonempty(symbol) || !nonempty(token) || !Number.isFinite(amount) || amount <= 0) return
  if (!Array.isArray(basis) || !basis.length || basis.length > 4 || !basis.every(nonempty)) return
  if (pct != null && (!Number.isFinite(pct) || pct < 0)) return
  if (!Object.hasOwn(tokenIds, symbol) || tokenIds[symbol] !== token) return unsupported
  const projected = basis.every((b) => b === "projected from the circulating supply's own regular steps")
  if (
    !projected &&
    Array.isArray(row.categories) &&
    row.categories.some((c) => typeof c === 'string' && /projected|estimated/i.test(c))
  )
    return
  const planned = basis.every((b) => b === 'project documents, matched to the circulating supply history')
  if (!projected && !planned && !basis.every((b) => onChain.test(b))) return unsupported
  const label = projected ? 'Projected' : planned ? 'Planned' : 'Scheduled'
  const note = projected
    ? 'Projection based on past supply changes. Date unconfirmed.'
    : planned
      ? 'Planned schedule from project documents.'
      : 'On-chain vesting via ' + basis.map((b) => b.match(onChain)[1]).join(', ') + '.'
  // PatternPlus publishes percentage points, not a fraction.
  const share = pct > 0 ? ' (' + quantity.format(pct) + '% of circulating supply)' : ''
  const title = symbol + (projected ? ' projected supply change' : ' token unlock')
  const detail = quantity.format(amount) + ' ' + symbol + share + '. ' + note
  return story(
    projected ? 'supply' : 'unlock',
    title,
    detail,
    attribution,
    pattern + '/token/' + token,
    [symbol],
    at,
    [label],
  )
}

const macroKinds = new Set(['ppi', 'retail', 'pce', 'fomc', 'cpi', 'nfp', 'gdp', 'payrolls', 'unemployment'])
function calendar(row, at) {
  const title = text(row.title)
  if (!title || !nonempty(row.kind)) return
  if (row.kind === 'vote' && (!nonempty(row.token) || !nonempty(row.symbol))) return
  // PatternPlus associates macro releases with its BTC series. They apply across markets.
  if (macroKinds.has(row.kind)) {
    const page = pattern + '/pattern/' + row.kind
    return story(
      'macro',
      title,
      '',
      attribution,
      row.past_events_like_it?.page === page ? page : pattern,
      [],
      at,
    )
  }
  if (row.kind === 'vote' && row.symbol === 'AAVE' && row.token === 'aave-aave')
    return story(
      'vote',
      'AAVE governance vote',
      title,
      attribution,
      pattern + '/token/aave-aave',
      ['AAVE'],
      at,
    )
  return unsupported
}

function patternRows(data, parse, now) {
  if (!Array.isArray(data?.data)) throw Error('Invalid calendar')
  if (data.file !== undefined && data.file !== (parse === unlock ? 'unlocks' : 'calendar'))
    throw Error('Unexpected calendar')
  let expires = Infinity
  if (data.as_of !== undefined) {
    const asOf = dateOnly(data.as_of)
    // A daily snapshot is valid through the next UTC day.
    expires = asOf + 2 * day
    if (!(asOf <= now && now < expires)) throw Error('Outdated calendar')
  }
  const result = []
  let valid = false
  for (const row of data.data) {
    const at = dateOnly(row?.date)
    if (!Number.isFinite(at)) continue
    const item = parse(row, at)
    if (!item) continue
    valid = true
    if (item !== unsupported) result.push(item)
  }
  if (data.data.length && !valid) throw Error('Invalid calendar rows')
  return { rows: result, expires }
}

function earnings(data) {
  const rows = data?.markets ?? data
  if (!Array.isArray(rows)) throw Error('Invalid markets')
  const result = []
  let hasEmptySchedule = false
  let hasDates = false
  for (const row of rows) {
    const symbol = row?.symbol
    if (
      typeof symbol !== 'string' ||
      assets[symbol]?.category !== 'Stocks' ||
      !pins[symbol]?.marketPubkey ||
      pins[symbol].marketPubkey !== row.marketPubkey
    )
      continue
    const dates = row.metadata?.earningsDatesV2
    if (!Array.isArray(dates)) continue
    if (dates.length) hasDates = true
    else hasEmptySchedule = true
    for (const event of dates) {
      const at = dateOnly(event?.date)
      if (!Number.isFinite(at)) continue
      result.push(
        story(
          'earnings',
          symbol + ' estimated earnings date',
          assets[symbol].name + '. Date subject to change.',
          'Phoenix',
          'https://www.phoenix.trade/markets/' + symbol,
          [symbol],
          at,
          ['Estimated'],
        ),
      )
    }
  }
  if (!result.length && (!hasEmptySchedule || hasDates)) throw Error('Earnings unavailable')
  return { rows: result }
}

function upcoming(rows, symbol, now) {
  const today = utcDay(now)
  const unique = new Map()
  for (const row of rows) {
    if (row.at < today || row.at > today + 90 * day) continue
    if (symbol && row.kind !== 'macro' && !row.symbols.includes(symbol)) continue
    unique.set(row.id, row)
  }
  return [...unique.values()].sort((a, b) => a.at - b.at)
}

// Other requests can outlive a provider's freshness window, including at UTC midnight.
function snapshot({ name, updated, success, maxAge, failed, refresh, rows }, at) {
  const age = at - success
  if (!(age >= 0 && age < maxAge * minute)) return { name, updated, unavailable: true, rows: [] }
  const cached = failed || at >= refresh
  return { name, updated, cached, rows: cached ? rows.map((row) => ({ ...row, cached: true })) : rows }
}

function statusOf(sources) {
  return {
    updated: Math.max(0, ...sources.map((s) => s.updated)),
    cached: sources.filter((s) => s.cached).map((s) => s.name),
    unavailable: sources.filter((s) => s.unavailable).map((s) => s.name),
  }
}

function headlineUrls(symbol) {
  const filter = symbol ? '&coin_id=' + universe[symbol] : ''
  return [gecko + 'news?per_page=20&type=news' + filter, gecko + 'insights?per_page=20' + filter]
}

const canRenew = (record) => record.rows?.length && !record.earlyFailure && !record.failed

export function createNews({ key, request = fetch, now = Date.now } = {}) {
  // URLs come exclusively from the known providers and finite market registry.
  const cache = new Map()
  async function source(name, url, parse, ttl = 30, maxAge = 360, ahead = 0) {
    const paid = url.startsWith(gecko)
    if (paid && (typeof key !== 'string' || !key.trim())) return { name, updated: 0 }
    const record = cache.get(url) ?? { name, maxAge, refresh: 0 }
    cache.set(url, record)
    async function refresh() {
      try {
        const response = await request(url, {
          headers: paid ? { 'x-cg-pro-api-key': key } : {},
          redirect: 'error',
          signal: AbortSignal.timeout(4500),
          cache: 'no-store',
        })
        if (!response.ok || response.redirected) throw Error('Provider unavailable')
        const { rows, expires = Infinity } = parse(await response.json(), now())
        record.success = now()
        record.refresh = Math.min(expires, record.success + ttl * minute)
        // A failed retry moves refresh, but must never extend the original rows' deadline.
        record.rows = rows.map((row) => ({ ...row, expiresAt: record.refresh }))
        record.failed = false
        record.earlyFailure = false
      } catch {
        // A failed early check changes neither the last successful rows nor
        // their expiry. Retry normally at that original deadline.
        if (ahead && now() < record.refresh) {
          record.earlyFailure = true
          return
        }
        record.failed = true
        record.refresh = now() + minute
      }
      record.updated = now()
    }
    const early = ahead && canRenew(record)
    if (now() >= record.refresh || (early && now() + ahead >= record.refresh)) {
      record.pending ??= refresh().finally(() => {
        record.pending = undefined
      })
      await record.pending
    }
    return { ...record }
  }

  // Home can use an intervening News read immediately. Inspect both providers
  // without starting a request or allowing an expired copy to hide a live one.
  function peekHeadlines(symbol) {
    if (!symbol || cryptoIds.get(universe[symbol]) !== symbol) return
    const [publisher, insights] = headlineUrls(symbol).map((url) => cache.get(url))
    const at = now()
    const page = publisher?.updated && snapshot(publisher, at)
    const sources = [page, insights?.updated && snapshot(insights, at)].filter(Boolean)
    return {
      ...statusOf(sources),
      items: latest(
        sources.flatMap((s) => (s.cached ? [] : s.rows)),
        at,
      ),
      publisherFresh: !!page && !page.cached && !page.unavailable,
      // Only publisher stories can spend a Home renewal turn.
      dueAt: publisher?.refresh && publisher.refresh - (canRenew(publisher) ? homeNewsLead : 0),
    }
  }

  async function read(view, symbol) {
    const home = view === 'home'
    const includeNews = view !== 'events'
    if (symbol != null && (typeof symbol !== 'string' || !Object.hasOwn(universe, symbol)))
      throw Object.assign(Error('Unknown market'), { status: 400 })
    const calendarRequests = home
      ? []
      : [
          source('PatternPlus unlocks', pattern + '/api/v1/unlocks.json', (data, at) =>
            patternRows(data, unlock, at),
          ),
          source('PatternPlus calendar', pattern + '/api/v1/calendar.json', (data, at) =>
            patternRows(data, calendar, at),
          ),
          source('Phoenix earnings', phoenix, earnings),
        ]
    const newsRequests = []
    if (includeNews && (!symbol || cryptoIds.get(universe[symbol]) === symbol)) {
      const [publisher, insights] = headlineUrls(symbol)
      newsRequests.push(
        source(
          'CoinGecko news',
          publisher,
          (rows, at) => headlines(rows, 'news', symbol, at),
          5,
          60,
          home ? homeNewsLead : 0,
        ),
      )
      // The global overview includes insights. A gradual Home expansion
      // uses only one additional request for a ticker's publisher stories.
      if (!home || !symbol)
        newsRequests.push(
          source(
            'CoinGecko AI',
            insights,
            (rows, at) => headlines(rows, 'insight', symbol, at),
            10,
            60,
            home ? homeNewsLead : 0,
          ),
        )
    }
    const results = await Promise.all([...calendarRequests, ...newsRequests])
    const at = now()
    const sources = results.map((record) => snapshot(record, at))
    const events = upcoming(
      sources.slice(0, calendarRequests.length).flatMap((s) => s.rows),
      symbol,
      at,
    )
    const status = statusOf(sources)
    // An empty ticker page can already be partway through its lifetime
    // when Home shares the regular News cache.
    if (home && symbol) status.refreshAt = results[0]?.refresh
    if (!includeNews) return { ...status, items: events }
    return {
      ...status,
      items: latest(
        sources.slice(calendarRequests.length).flatMap((s) => s.rows),
        at,
      ),
      events,
    }
  }
  return {
    list: (symbol) => read('list', symbol),
    events: () => read('events'),
    headlines: (symbol) => read('home', symbol),
    peekHeadlines,
  }
}
