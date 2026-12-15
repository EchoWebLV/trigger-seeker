import registry from './phoenix-markets.json' with { type: 'json' }
import references from './rwa-markets.json' with { type: 'json' }

type Side = 'Long' | 'Short'
type Observation = { observed: number; expiresAt: number }
export type CalloutSplit = Observation & {
  long: number
  short: number
  hyperliquid: number
  phoenix: number
}
type CalloutPosition =
  | { status: 'checking' | 'unavailable' }
  | (Observation & { status: 'flat' })
  | (Observation & {
      status: 'open'
      side: Side
      usd: number
      size: number
      entry: number
      leverage?: number
      pnl?: number
    })
type CalloutContext = {
  symbol: string
  change: number | null
  setups: { name: string; side: Side }[] | null
  split?: CalloutSplit
  expiresAt: number
}
type Facts = {
  avatar?: string
  postedUsd?: number
  position?: CalloutPosition
  context?: CalloutContext
}
export type Callout = Facts & {
  id: string
  author: string
  symbol: string | null
  ticker: string
  asset: 'perp' | 'token'
  network: string
  mint: string
  at: number
  expiresAt: number
  text: string
  url: string
}

export type CalloutFeed = {
  status: 'ready' | 'unavailable'
  updated: number
  expiresAt: number
  items: Callout[]
}

export type CalloutScope = { mode: 'markets' | 'all'; symbol: string }

export const calloutMarkets = Object.keys(registry).sort()
const networks = new Set(['Solana', 'BSC', 'Base', 'Robinhood', 'Ethereum', 'Elysium', 'Arc', 'Monad'])
const day = 86400000
const lifetime = 90000
const skew = 5000
const setups = new Set(['Breakout', 'Pullback', 'Reversal', 'Momentum'])
const text = (value: string, limit: number) =>
  typeof value === 'string' && value.length <= limit && !!value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value)

export function calloutAvatar(value: unknown): string | undefined {
  if (typeof value === 'string' && /^\/api\/callout-images\/[0-9a-f]{64}$/.test(value)) return value
}

const isSide = (value: unknown) => value === 'Long' || value === 'Short'
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
const positive = (value: unknown): value is number => finite(value) && value > 0
const fresh = ({ observed, expiresAt }: Observation, now: number, ttl: number) =>
  Number.isSafeInteger(observed) &&
  observed > 0 &&
  observed <= now + skew &&
  Number.isSafeInteger(expiresAt) &&
  expiresAt > Math.max(observed, now) &&
  expiresAt <= observed + ttl

export function readCalloutSplit(value: unknown, now: number): CalloutSplit | undefined {
  if (!value || typeof value !== 'object') return
  const { long, short, hyperliquid, phoenix, observed, expiresAt } = value as CalloutSplit
  if (![long, short, hyperliquid, phoenix].every((n) => Number.isSafeInteger(n) && n >= 0)) return
  const total = long + short
  if (total < 3 || total > 1000 || total !== hyperliquid + phoenix) return
  if (fresh({ observed, expiresAt }, now, 300000))
    return { long, short, hyperliquid, phoenix, observed, expiresAt }
}

function readPosition(p: CalloutPosition | undefined, now: number): CalloutPosition | undefined {
  if (!p) return
  if (p.status === 'checking' || p.status === 'unavailable') return { status: p.status }
  if ((p.status !== 'open' && p.status !== 'flat') || !fresh(p, now, lifetime)) return
  const { observed, expiresAt } = p
  if (p.status === 'flat') return { status: 'flat', observed, expiresAt }
  const { side, usd, size, entry, leverage, pnl } = p
  if (!isSide(side) || !positive(usd) || !positive(size) || !positive(entry)) return
  return {
    status: 'open',
    observed,
    expiresAt,
    side,
    usd,
    size,
    entry,
    ...(positive(leverage) && Number.isInteger(leverage) && leverage <= 1000 && { leverage }),
    ...(finite(pnl) && { pnl }),
  }
}

function readContext(
  c: CalloutContext | undefined,
  symbol: string | null,
  now: number,
): CalloutContext | undefined {
  if (
    !symbol ||
    c?.symbol !== symbol ||
    !Number.isSafeInteger(c.expiresAt) ||
    c.expiresAt <= now ||
    c.expiresAt > now + 150000 + skew
  )
    return
  const plans = c.setups
  const split = readCalloutSplit(c.split, now)
  return {
    symbol,
    expiresAt: c.expiresAt,
    change: finite(c.change) && c.change >= -100 ? c.change : null,
    setups:
      Array.isArray(plans) &&
      plans.length <= setups.size &&
      plans.every((plan) => setups.has(plan?.name) && isSide(plan.side)) &&
      new Set(plans.map((plan) => plan.name)).size === plans.length
        ? plans.map(({ name, side }) => ({ name, side }))
        : null,
    ...(split && { split }),
  }
}

// Check the source post and each independent deadline again at display time.
// A valid post can outlast an account snapshot or a technical setup.
export function calloutFacts(post: Callout, now: number): Facts {
  if (!validCallout(post, now)) return {}
  const facts: Facts = {}
  const avatar = calloutAvatar(post.avatar)
  if (avatar) facts.avatar = avatar
  if (post.asset !== 'perp') return facts
  if (positive(post.postedUsd)) facts.postedUsd = post.postedUsd
  const position = readPosition(post.position, now)
  const context = readContext(post.context, post.symbol, now)
  if (position) facts.position = position
  if (context) facts.context = context
  return facts
}

export function validCallout(value: unknown, now: number): value is Callout {
  if (!value || typeof value !== 'object') return false
  const {
    id,
    author,
    symbol,
    ticker,
    asset,
    network,
    mint,
    at,
    expiresAt,
    text: body,
    url,
  } = value as Callout
  if (
    !text(author, 48) ||
    !text(ticker, 24) ||
    !text(body, 560) ||
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    at > now + skew ||
    now - at >= day ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt > now + lifetime + skew ||
    typeof id !== 'string' ||
    !/^pump:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) ||
    typeof mint !== 'string' ||
    url !== 'https://pump.fun/callouts/' + mint + '/' + id.slice(5)
  )
    return false
  // A token named SOL is unrelated to the SOL perpetual. Only a pinned contract can open a market.
  if (asset === 'token')
    return (
      symbol === null &&
      networks.has(network) &&
      (network === 'Solana' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ : /^0x[0-9A-Fa-f]{40}$/).test(mint)
    )
  if (
    asset !== 'perp' ||
    network !== 'Hyperliquid' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,47}$/.test(mint) ||
    ticker !== mint.split(':').at(-1)
  )
    return false
  if (symbol === null) return true
  if (typeof symbol !== 'string' || !Object.hasOwn(registry, symbol) || ticker !== symbol) return false
  return (
    mint ===
    (Object.hasOwn(references, symbol) ? references[symbol as keyof typeof references].hyper : symbol)
  )
}

export function readCallouts(data: CalloutFeed, now = Date.now()): CalloutFeed {
  if (
    data?.status !== 'ready' ||
    !Array.isArray(data.items) ||
    data.items.length > 200 ||
    !Number.isSafeInteger(data.updated) ||
    data.updated <= 0 ||
    data.updated > now + skew ||
    !Number.isSafeInteger(data.expiresAt) ||
    data.expiresAt <= now ||
    data.expiresAt > data.updated + lifetime
  )
    throw Error('Callouts unavailable')
  const seen = new Set<string>()
  const items = data.items
    .filter((post) => {
      if (!validCallout(post, now) || seen.has(post.id)) return false
      seen.add(post.id)
      return true
    })
    .map((post) => {
      const { avatar, postedUsd, position, context, ...source } = post
      return { ...source, ...calloutFacts(post, now) }
    })
    .sort((a, b) => b.at - a.at)
  return { status: data.status, updated: data.updated, expiresAt: data.expiresAt, items }
}

export function nextCalloutDeadline(feed: CalloutFeed, now: number) {
  if (feed.expiresAt <= now) return
  return feed.items.reduce((due, row) => {
    const expires = Math.min(row.at + day, row.expiresAt)
    if (expires <= now) return due
    const { position, context } = row
    const account =
      position?.status === 'open' || position?.status === 'flat' ? position.expiresAt : undefined
    const split = context && context.expiresAt > now ? context.split : undefined
    for (const deadline of [expires, account, context?.expiresAt, split?.expiresAt])
      if (deadline && deadline > now) due = Math.min(due, deadline)
    return due
  }, feed.expiresAt)
}

export function calloutScope(search: string): CalloutScope {
  const params = new URLSearchParams(search)
  const symbol = params.get('symbol') ?? ''
  return {
    mode: !symbol && params.get('view') === 'all' ? 'all' : 'markets',
    symbol: params.getAll('symbol').length === 1 && calloutMarkets.includes(symbol) ? symbol : '',
  }
}

export function calloutUrl(scope: CalloutScope) {
  return (
    '/callouts' +
    (scope.symbol ? '?symbol=' + encodeURIComponent(scope.symbol) : scope.mode === 'all' ? '?view=all' : '')
  )
}

export function filterCallouts(items: Callout[], { symbol, mode }: CalloutScope, query: string) {
  const term = query.trim().toLowerCase()
  return items.filter(
    (post) =>
      (!symbol || post.symbol === symbol) &&
      (mode === 'all' || post.symbol !== null) &&
      (!term ||
        [post.ticker, post.author, post.text, post.mint].some((field) => field.toLowerCase().includes(term))),
  )
}
