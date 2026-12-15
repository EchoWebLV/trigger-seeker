import registry from './phoenix-markets.json' with { type: 'json' }
import references from './rwa-markets.json' with { type: 'json' }

export type Callout = {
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
const text = (value: string, limit: number) =>
  typeof value === 'string' && value.length <= limit && !!value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value)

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
    .sort((a, b) => b.at - a.at)
  return { status: data.status, updated: data.updated, expiresAt: data.expiresAt, items }
}

export function nextCalloutDeadline(feed: CalloutFeed, now: number) {
  if (feed.expiresAt <= now) return
  return feed.items.reduce((due, row) => {
    const expires = Math.min(row.at + day, row.expiresAt)
    return expires > now ? Math.min(due, expires) : due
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
