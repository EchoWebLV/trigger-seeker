import type { Side } from './model'
import type { HomeSetup } from './Home'
import { validCallout, readCalloutSplit, type Callout, type CalloutSplit } from './callouts.ts'
import { secureLink } from './newsFeed.ts'
import registry from './phoenix-markets.json' with { type: 'json' }
import rwa from './rwa-markets.json' with { type: 'json' }

export type Whale = { id: string; side: Side; venue: string; usd: number; observed: number }
export type Headline = {
  id: string
  kind: 'news' | 'insight'
  tone: 'Bullish' | 'Bearish' | 'Mixed'
  title: string
  source: string
  url: string
  at: number
  expiresAt: number
}
export type HomeCoin = {
  symbol: string
  price: number
  change: number | null
  volume: number | null
  expiresAt: number
  partial?: string[]
  whales: Whale[]
  news: Headline[]
  setups: HomeSetup[]
  split?: CalloutSplit
  splitStatus?: 'ready' | 'checking' | 'limited' | 'unavailable'
  callouts?: Callout[]
  calloutCount?: number
}
export type Snapshot = { updated: number; partial: string[]; coins: HomeCoin[] }
export type Kind = 'whales' | 'news' | 'setups' | 'callouts'
export type Satellite = { kind: Kind; label: string; id: string; description: string }
export type SatelliteOrder = (Pick<Satellite, 'kind' | 'id' | 'label'> | undefined)[]
export type Circle = { x: number; y: number; r: number }
export type Cluster = Circle & { moons: Circle[] }
const validText = (s: string) => typeof s === 'string' && !!s.trim()
const positive = (n: number) => Number.isFinite(n) && n > 0
const side = (s: Side) => s === 'Long' || s === 'Short'
const future = (at: number, now: number) => Number.isSafeInteger(at) && at > now
const recent = (at: number, now: number, age: number) =>
  Number.isSafeInteger(at) && at > 0 && now - at < age && at <= now + 5000

// Keep the full account sample independent of the two whale previews. An old
// server with no sample fields still supplies complete price and signal data.
function accountSample(row: HomeCoin, now: number): Pick<HomeCoin, 'split' | 'splitStatus'> {
  const { splitStatus } = row
  if (splitStatus === undefined && row.split === undefined) return {}
  if (splitStatus === 'checking' || splitStatus === 'limited') return { splitStatus }
  const split =
    splitStatus === 'ready' || splitStatus === undefined ? readCalloutSplit(row.split, now) : undefined
  return split ? { split, splitStatus: 'ready' } : { splitStatus: 'unavailable' }
}

export function splitShares(split: CalloutSplit) {
  const total = split.long + split.short
  const long = Math.round((100 * split.long) / total)
  return { long, short: 100 - long, total }
}

// Missing means unverified coverage (including older servers), [] is a fresh empty sample.
// The home map covers native crypto perps only. Never match a token by its ticker.
function recentPosts(row: HomeCoin, now: number, partial: string[] | undefined) {
  if (!Array.isArray(row.callouts) || (Array.isArray(partial) && partial.includes('callouts'))) return {}
  const callouts: Callout[] = []
  for (const post of row.callouts.slice(0, 4)) {
    if (
      validCallout(post, now) &&
      post.asset === 'perp' &&
      post.symbol === row.symbol &&
      post.mint === row.symbol &&
      !callouts.some((p) => p.id === post.id)
    )
      callouts.push(post)
  }
  if (row.callouts.length && !callouts.length) return {}
  // The reader includes at most 100 perps. A dropped or expired preview
  // invalidates its sample count, so count only the rows we can still show.
  const count = row.calloutCount ?? 0
  const calloutCount =
    callouts.length > 0 &&
    callouts.length === row.callouts.length &&
    Number.isSafeInteger(count) &&
    count >= callouts.length &&
    count <= 100
      ? count
      : callouts.length
  return { callouts, calloutCount }
}

// Quotes and signals have independent lifetimes. Filter on each clock tick, even
// if a feed is slow or the user has left the view in the background.
export function freshPulse(data: Snapshot | undefined, now: number): HomeCoin[] {
  if (!data || !Array.isArray(data.coins) || !recent(data.updated, now, 150000)) return []
  const seen = new Set<string>()
  const fresh: HomeCoin[] = []
  for (const row of data.coins) {
    if (
      !row ||
      typeof row.symbol !== 'string' ||
      seen.has(row.symbol) ||
      !Object.hasOwn(registry, row.symbol) ||
      Object.hasOwn(rwa, row.symbol) ||
      !positive(row.price) ||
      !future(row.expiresAt, now)
    )
      continue
    seen.add(row.symbol)
    const partial = Array.isArray(row.partial) && row.partial.every(validText) ? row.partial : undefined
    fresh.push({
      symbol: row.symbol,
      price: row.price,
      expiresAt: row.expiresAt,
      partial,
      ...accountSample(row, now),
      ...recentPosts(row, now, partial ?? data.partial),
      change: Number.isFinite(row.change) ? row.change : null,
      volume: Number.isFinite(row.volume) && Number(row.volume) >= 0 ? row.volume : null,
      whales: Array.isArray(row.whales)
        ? row.whales
            .filter(
              (w) =>
                w &&
                validText(w.id) &&
                side(w.side) &&
                ['Phoenix', 'Hyperliquid'].includes(w.venue) &&
                positive(w.usd) &&
                w.usd >= 25000 &&
                recent(w.observed, now, 120000),
            )
            .slice(0, 2)
        : [],
      news: Array.isArray(row.news)
        ? row.news
            .filter(
              (n) =>
                n &&
                validText(n.id) &&
                validText(n.title) &&
                validText(n.source) &&
                secureLink(n.url) &&
                ['news', 'insight'].includes(n.kind) &&
                ['Bullish', 'Bearish', 'Mixed'].includes(n.tone) &&
                recent(n.at, now, 86400000) &&
                future(n.expiresAt, now),
            )
            .slice(0, 4)
        : [],
      setups: Array.isArray(row.setups)
        ? row.setups.filter(
            (p) =>
              p &&
              validText(p.id) &&
              validText(p.signalId) &&
              validText(p.name) &&
              side(p.side) &&
              future(p.expires, now) &&
              [p.entry, p.target, p.stop].every(positive) &&
              (p.side === 'Long'
                ? p.stop < p.entry && p.entry < p.target
                : p.stop > p.entry && p.entry > p.target),
          )
        : [],
    })
  }
  return fresh
}

export function satellites(c: HomeCoin): Satellite[] {
  // The first pass reserves a place for each available family. Any extra room
  // can show the opposite side. All records stay in details.
  const signals: Satellite[] = []
  const whales = c.whales
    .slice()
    .sort((a, b) => b.usd - a.usd)
    .map((w) => ({
      kind: 'whales' as const,
      id: w.id,
      label: w.side,
      description: w.venue + ' · ' + w.side + ' · $' + Math.round(w.usd).toLocaleString('en-US'),
    }))
  const news = c.news.map((n) => ({ kind: 'news' as const, id: n.id, label: n.tone, description: n.title }))
  const setups = c.setups.map((s) => ({
    kind: 'setups' as const,
    id: s.signalId,
    label: s.side,
    description: s.name + ' · ' + s.side,
  }))
  for (const family of [whales, news, setups]) if (family.length) signals.push(family[0])
  if (c.callouts?.length) {
    const [post] = c.callouts
    const count = c.calloutCount ?? c.callouts.length
    signals.push({
      kind: 'callouts',
      id: post.id,
      label: count === 1 ? '1 post' : count + ' posts',
      description: 'Pump.fun · ' + post.author + ' · ' + post.text,
    })
  }
  for (const family of [whales, news, setups]) {
    const other = family.find((s) => s.label !== 'Mixed' && s.label !== family[0].label)
    if (other) signals.push(other)
  }
  return signals
}

// Keep positions, never signal data. Reserve the actual surviving records before
// assigning replacements or new arrivals, even when there are fewer slots than signals.
export function satelliteSlots(signals: Satellite[], capacity: number, previous: SatelliteOrder = []) {
  const slots = Array<Satellite | undefined>(capacity).fill(undefined)
  // If each family can have exactly one spot, let a new family replace a
  // secondary direction without moving the other families' buttons.
  const onePerKind = new Set(signals.map((s) => s.kind)).size >= capacity
  let waiting = signals.slice()
  for (const match of ['id', 'label', 'kind'] as const) {
    for (let i = 0; i < capacity; i++) {
      const prior = previous[i]
      if (!prior || slots[i]) continue
      const index = waiting.findIndex((s) => s.kind === prior.kind && s[match] === prior[match])
      if (index < 0) continue
      slots[i] = waiting.splice(index, 1)[0]
      if (onePerKind) waiting = waiting.filter((s) => s.kind !== prior.kind)
    }
  }
  for (let i = 0; i < capacity && waiting.length; i++) slots[i] ??= waiting.shift()
  return slots
}

export function stableOrder(previous: string[], symbols: string[]) {
  // Reserve a missing ticker's place until it returns or a new ticker needs it.
  // This remembers only the symbol. A missing quote never renders a control.
  if (!symbols.length) return []
  const arrivals = symbols.filter((s) => !previous.includes(s))
  const slots = previous.map((s) => (symbols.includes(s) ? s : (arrivals.shift() ?? s)))
  return [...slots, ...arrivals]
}

const wide = [
  [0.486, 0.478, 1],
  [0.194, 0.377, 0.84],
  [0.756, 0.677, 0.78],
  [0.747, 0.192, 0.7],
  [0.28, 0.793, 0.67],
  [0.08, 0.768, 0.58],
  [0.53, 0.855, 0.56],
  [0.399, 0.134, 0.54],
  [0.916, 0.369, 0.52],
  [0.097, 0.124, 0.46],
]
const tall = [
  [0.506, 0.495, 1],
  [0.208, 0.201, 0.84],
  [0.786, 0.787, 0.81],
  [0.812, 0.204, 0.72],
  [0.192, 0.801, 0.7],
  [0.168, 0.526, 0.58],
  [0.481, 0.878, 0.56],
  [0.524, 0.129, 0.55],
  [0.864, 0.468, 0.52],
  [0.075, 0.675, 0.46],
]
const portrait = [
  [0.506, 0.5, 1],
  [0.243, 0.194, 0.83],
  [0.735, 0.814, 0.78],
  [0.765, 0.19, 0.7],
  [0.21, 0.797, 0.66],
]
const landscape = [
  [0.49, 0.47, 1],
  [0.193, 0.302, 0.82],
  [0.8, 0.7, 0.79],
  [0.775, 0.206, 0.71],
  [0.21, 0.797, 0.68],
]
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi))
const distance = (a: Circle, b: Circle) => Math.hypot(a.x - b.x, a.y - b.y)
const edge = (c: Circle, w: number, h: number) => Math.min(c.x, w - c.x, c.y, h - c.y)

// Anchor the largest coin in the middle. Fit the cores first, then sample the
// orbit around each one. Every signal reserves its actual hit area. Positions
// depend on dimensions alone so new quotes never shuffle bubbles under a tap.
export function bubbleLayout(w: number, h: number, count: number): Cluster[] {
  const small = count <= 5
  const aspect = w / h
  const template = small ? (aspect < 1.04 ? portrait : landscape) : aspect < 1.24 ? tall : wide
  const base = small ? Math.min(93, w * 0.166, h * 0.149) : Math.min(123, w * 0.085, h * 0.165)
  const cores: Cluster[] = template.slice(0, count).map(([x, y, r], i) => {
    const goal = Math.max(29, base * r)
    const p = {
      x: clamp(x * w, goal + 10, w - goal - 10),
      y: clamp(y * h, goal + 10, h - goal - 10),
      r: goal,
      moons: [],
    }
    if (!small && i === 9 && aspect < 1.24) p.y = 0.69 * h
    return p
  })
  // Push nearby anchors apart on particularly short or narrow screens.
  for (let pass = 0; pass < 18; pass++) {
    for (let i = 1; i < cores.length; i++)
      for (let j = 0; j < i; j++) {
        const c = cores[i],
          p = cores[j],
          d = distance(c, p) || 0.01
        const gap = c.r + p.r + Math.max(14, base * 0.35) - d
        if (gap <= 0) continue
        const f = j === 0 ? 1 : 0.6
        const dx = ((c.x - p.x) * gap) / d,
          dy = ((c.y - p.y) * gap) / d
        c.x = clamp(c.x + dx * f, c.r + 9, w - c.r - 9)
        c.y = clamp(c.y + dy * f, c.r + 9, h - c.r - 9)
        p.x = clamp(p.x - dx * (1 - f), p.r + 9, w - p.r - 9)
        p.y = clamp(p.y - dy * (1 - f), p.r + 9, h - p.r - 9)
      }
  }
  const occupied: Circle[] = cores.slice()
  for (let orbit = 0; orbit < 4; orbit++) {
    cores.forEach((c, i) => {
      const target = clamp(c.r * 0.25 + 6, 16, 30)
      const ideal = [-0.71, 2.77, 1.08, -1.89][orbit] + i * 2.39
      let best: Circle | undefined,
        bestScore = -Infinity
      for (const r of [target, Math.max(15, target * 0.78)]) {
        const d = c.r + r + clamp(c.r * 0.23, 10, 21)
        for (let j = 0; j < 48; j++) {
          const a = ideal + (Math.PI * j) / 24
          const p = { x: c.x + d * Math.cos(a), y: c.y + d * Math.sin(a), r }
          let clearance = edge(p, w, h) - r
          if (clearance < 5) continue
          for (const q of occupied) {
            if (q === c) continue
            clearance = Math.min(clearance, distance(q, p) - q.r - r)
            if (clearance < 8) break
          }
          if (clearance < 8) continue
          const score = Math.min(clearance, 26) + 10 * Math.cos(a - ideal) + r * 4
          if (score > bestScore) {
            best = p
            bestScore = score
          }
        }
        if (best) break
      }
      if (best) {
        c.moons.push(best)
        occupied.push(best)
      }
    })
  }
  return cores
}
