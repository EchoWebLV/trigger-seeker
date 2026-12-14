export type StoryRead = { symbol: string; tone: 'Bullish' | 'Bearish' | 'Mixed'; why: string }

export type Story = {
  id: string
  kind: 'news' | 'insight' | 'unlock' | 'supply' | 'vote' | 'macro' | 'earnings'
  title: string
  detail: string
  source: string
  url: string
  symbols: string[]
  at: number
  labels: string[]
  cached: boolean
  expiresAt?: number
  reads?: StoryRead[]
}

export type CalendarFeed = {
  updated: number
  items: Story[]
  unavailable: string[]
  cached: string[]
}

type Call = {
  id: string
  symbol: string
  side: 'Long' | 'Short'
  author: string
  entry: number | null
  at: number
  text: string
  url: string
}

export type NewsFeed = CalendarFeed & {
  events: Story[]
  calls: Call[]
  pumpStatus: 'unconfigured' | 'ready' | 'unavailable'
}

const day = 86400000
const minute = 60000
export const calendarLifetime = 30 * minute
export const todayUTC = (now: number) => Math.floor(now / day) * day
export const eventKinds = {
  unlock: 'Unlocks',
  supply: 'Supply projections',
  vote: 'Votes',
  macro: 'Macro',
  earnings: 'Earnings',
}

export function secureLink(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch {
    // Invalid source links stay plain text.
  }
}

const strings = (value: string[]) => Array.isArray(value) && value.every((v) => typeof v === 'string')
const date = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000

function story(item: Story) {
  return (
    !!item &&
    [item.id, item.kind, item.title, item.detail, item.source, item.url].every(
      (v) => typeof v === 'string',
    ) &&
    strings(item.symbols) &&
    strings(item.labels) &&
    typeof item.cached === 'boolean' &&
    date(item.at)
  )
}

const event = (item: Story) =>
  story(item) && Object.hasOwn(eventKinds, item.kind) && item.at === todayUTC(item.at)

const article = (item: Story) => story(item) && (item.kind === 'news' || item.kind === 'insight')

// A local bookmark can outlive its source. Only an independently refreshed feed row can offer a trade.
export function savedStories(value: Story[]): Story[] {
  return Array.isArray(value) ? value.filter(article).map((item) => ({ ...item, cached: true })) : []
}

export function storyRead(item: Story, symbol: string) {
  if (!item.symbols.includes(symbol) || !Array.isArray(item.reads)) return
  const reads = item.reads.filter((r) => r?.symbol === symbol)
  const read = reads[0]
  if (
    reads.length === 1 &&
    ['Bullish', 'Bearish', 'Mixed'].includes(read.tone) &&
    typeof read.why === 'string' &&
    read.why.trim()
  )
    return read
}

// A malformed public response must never interrupt the market or review UI.
export function readCalendar(data: CalendarFeed) {
  if (
    !data ||
    !(data.updated === 0 || date(data.updated)) ||
    !strings(data.unavailable) ||
    !strings(data.cached) ||
    !Array.isArray(data.items)
  )
    throw Error('Invalid calendar response')
  return { ...data, items: data.items.filter(event) }
}

export function readNews(data: NewsFeed) {
  if (!Array.isArray(data?.events) || !Array.isArray(data.items) || !Array.isArray(data.calls))
    throw Error('Invalid news response')
  return {
    ...data,
    events: readCalendar({ ...data, items: data.events }).items,
    items: data.items.filter(article),
    calls: data.calls.filter(
      (call) =>
        call &&
        [call.id, call.symbol, call.author, call.text, call.url].every((v) => typeof v === 'string') &&
        (call.side === 'Long' || call.side === 'Short') &&
        date(call.at) &&
        (call.entry === null || (Number.isFinite(call.entry) && call.entry > 0)),
    ),
  }
}

export function isCached(item: Story, feed: CalendarFeed, now: number) {
  const age = now - feed.updated
  const ttl = item.kind === 'news' ? 5 * minute : item.kind === 'insight' ? 10 * minute : calendarLifetime
  if (item.cached || !feed.updated || age < -5000 || age >= ttl) return true
  if (item.kind === 'news' || item.kind === 'insight') {
    const source = item.kind === 'news' ? 'CoinGecko news' : 'CoinGecko AI'
    return (
      feed.cached.includes(source) ||
      feed.unavailable.includes(source) ||
      item.expiresAt === undefined ||
      !date(item.expiresAt) ||
      now >= item.expiresAt
    )
  }
  // Older servers omitted the source deadline. Their rows cannot carry over to another UTC day.
  const expiry = item.expiresAt === undefined ? todayUTC(feed.updated) + day : item.expiresAt
  return !date(expiry) || now >= expiry
}

export function nextCalendarDeadline(feed: CalendarFeed | NewsFeed, now: number) {
  let next = todayUTC(now) + day
  const expiry = feed.updated + calendarLifetime
  if (expiry > now) next = Math.min(next, expiry)
  const events = 'events' in feed && Array.isArray(feed.events) ? feed.events : feed.items
  for (const event of events) {
    const at = event?.expiresAt
    if (at !== undefined && date(at) && at > now) next = Math.min(next, at)
  }
  return next
}

export function nearEvent(item: Story, feed: CalendarFeed, now: number) {
  const today = todayUTC(now)
  return item.at >= today && item.at < today + 7 * day && !isCached(item, feed, now)
}

export function nextEvent(feed: CalendarFeed | undefined, symbol: string, now: number) {
  return feed?.items.find((item) => item.symbols.includes(symbol) && nearEvent(item, feed, now))
}

export function calendarRows(feed: NewsFeed, scope: string, kind: string, now: number) {
  const rows = feed.events.filter(
    (item) =>
      item.at >= todayUTC(now) &&
      (!scope || item.symbols.includes(scope) || (item.kind === 'macro' && !item.symbols.length)) &&
      (!kind || item.kind === kind),
  )
  // The compact calendar shows one date. Keep the event from the chart visible ahead of macro releases.
  if (scope) {
    const lead = rows.findIndex((item) => item.symbols.includes(scope))
    if (lead > 0) rows.unshift(...rows.splice(lead, 1))
  }
  return rows
}
