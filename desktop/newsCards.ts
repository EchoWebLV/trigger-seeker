import { currentSpot } from './copy'
import type { Market, Scan, Setup } from './model'
import { isCached, storyRead, type NewsFeed, type Story } from './newsFeed'
import { validLevels } from './risk'

export const storyFilters = ['Latest', 'Headlines', 'AI insights', 'Trade-ready', 'Saved'] as const
export type StoryFilter = (typeof storyFilters)[number]
export const paperSizes = [10, 25, 50, 100]
const maxStoryAge = 86400000
const scanLifetime = 150000

export function readScan(value: Scan) {
  if (!Array.isArray(value?.items) || !Number.isSafeInteger(value.updated) || value.updated <= 0)
    throw Error('Invalid opportunities')
  return value
}

export function scanReady(scan: Scan | undefined, now: number): scan is Scan {
  return !!scan && scan.updated <= now && now - scan.updated <= scanLifetime
}

// Keep the quote, interpretation and setup bound to one ticker throughout selection and submission.
function actionFor(
  item: Story,
  cached: boolean,
  market: Market,
  priced: boolean,
  scan: Scan | undefined,
  now: number,
) {
  const { symbol, price } = market
  const read = storyRead(item, symbol)
  if (cached) return { read, reason: 'Waiting for fresh coverage.' }
  if (item.at > now || item.at + maxStoryAge <= now)
    return { read, reason: 'Only stories from the past 24h qualify.' }
  if (!read) return { read, reason: 'No Pings analysis for this market.' }
  if (read.tone === 'Mixed') return { read, reason: 'Mixed read. No directional setup.' }
  if (!priced) return { read, reason: 'Waiting for a fresh price.' }
  if (!scanReady(scan, now)) return { read, reason: 'Waiting for a fresh setup scan.' }

  const side = read.tone === 'Bullish' ? 'Long' : 'Short'
  const candidates = scan.items.filter((row) => {
    const plan = row?.setup
    return (
      row?.symbol === symbol &&
      plan?.side === side &&
      typeof plan.id === 'string' &&
      plan.id.startsWith(symbol + '-') &&
      plan.id.length > symbol.length + 1 &&
      plan.status === 'Triggered' &&
      typeof plan.signalId === 'string' &&
      plan.signalId.trim() &&
      Number.isSafeInteger(plan.started) &&
      plan.started > 0 &&
      plan.started <= now &&
      Number.isSafeInteger(plan.expires) &&
      plan.expires > now &&
      validLevels(side, plan.entry, plan.stop, plan.target) &&
      validLevels(side, row.price, plan.stop, plan.target) &&
      validLevels(side, price, plan.stop, plan.target)
    )
  })
  if (!candidates.length)
    return { read, reason: 'No active ' + side.toLowerCase() + ' setup for ' + symbol + '.' }
  // Market quotes and scans poll independently. Both must match the entry precision in server/analysis.js.
  const setup = candidates.find(
    (row) =>
      Number(price.toPrecision(7)) === row.setup.entry &&
      Number(row.price.toPrecision(7)) === row.setup.entry,
  )?.setup
  return setup ? { read, setup, reason: '' } : { read, reason: 'Waiting for updated setup levels.' }
}

type CardSource = {
  feed: NewsFeed
  extra?: NewsFeed
  scope: string
  filter: StoryFilter
  selection: Record<string, string>
  saved: Story[]
  markets: Market[]
  stale: boolean
  scan?: Scan
}

export function storyCards(
  { feed, extra, scope, filter, selection, saved, markets, stale, scan }: CardSource,
  now: number,
) {
  const rows = new Map(feed.items.map((item) => [item.id, { item, source: feed }]))
  if (filter === 'Trade-ready' && extra && !scope) {
    for (const item of extra.items) {
      if (!rows.has(item.id)) rows.set(item.id, { item, source: extra })
    }
  }
  if (filter === 'Saved') {
    for (const item of saved) {
      if (!rows.has(item.id)) rows.set(item.id, { item: { ...item, cached: true }, source: feed })
    }
  }
  const cards = []
  let deadline = Infinity
  for (const { item, source } of rows.values()) {
    if (
      (scope && !item.symbols.includes(scope)) ||
      (filter === 'Headlines' && item.kind !== 'news') ||
      (filter === 'AI insights' && item.kind !== 'insight') ||
      (filter === 'Saved' && !saved.some((s) => s.id === item.id))
    )
      continue

    const cached = isCached(item, source, now)
    const matches = []
    for (const symbol of item.symbols) {
      if (scope && symbol !== scope) continue
      const market = markets.find((m) => m.symbol === symbol)
      if (!market) continue
      const priced = !stale && currentSpot(market, now)
      const action = actionFor(item, cached, market, priced, scan, now)
      if (filter !== 'Trade-ready' || action.setup) matches.push({ market, priced, ...action })
    }
    // Never substitute another market when the selected asset loses its setup.
    const requested = scope || selection[item.id]
    const selected = requested ? matches.find((m) => m.market.symbol === requested) : matches[0]
    if (filter === 'Trade-ready' && !selected) continue
    const { market, priced, setup } = selected ?? {}
    let until = !cached && item.expiresAt ? item.expiresAt : Infinity
    if (market && priced) {
      until = Math.min(until, market.updated + 360000, (market.fetchedAt ?? Infinity) + 150001)
    }
    if (setup && scan) {
      until = Math.min(until, setup.expires, scan.updated + scanLifetime + 1, item.at + maxStoryAge)
    }
    deadline = Math.min(deadline, until)
    cards.push({ item, cached, choices: matches.map((m) => m.market), selected, until })
  }
  if (filter === 'Trade-ready' || filter === 'Saved') cards.sort((a, b) => b.item.at - a.item.at)
  return { cards, deadline }
}

export type StoryCard = ReturnType<typeof storyCards>['cards'][number]

export function newsOrder(item: Story, scope: string, symbol: string, setup: Setup, usd: number) {
  return {
    symbol,
    side: setup.side,
    usd,
    setupId: setup.id,
    signalId: setup.signalId,
    originalEntry: setup.entry,
    originalStop: setup.stop,
    originalTarget: setup.target,
    stop: setup.stop,
    target: setup.target,
    newsStoryId: item.id,
    newsScope: scope,
  }
}
