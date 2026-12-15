import { coinSymbols } from './markets.js'
import { freshQuote, freshSnapshot } from './freshness.js'
import { articleLink, homeNewsLead } from './news.js'
import { scanner } from './signals.js'
import { setupId } from './social.js'

const minute = 60000
const day = 1440 * minute
const minimumUsd = 25000
const liquid = ['BTC', 'ETH', 'SOL']
const sources = ['quotes', 'whales', 'news', 'setups']
const positive = (n) => Number.isFinite(n) && n > 0
const timestamp = (n) => Number.isSafeInteger(n) && n > 0
const identifier = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)
const direction = (side) => side === 'Long' || side === 'Short'
const text = (s) => typeof s === 'string' && !!s.trim()
const newsFeed = (v) => Array.isArray(v?.items) && Array.isArray(v.cached) && Array.isArray(v.unavailable)

function ranked(markets, now) {
  const rows = []
  if (!Array.isArray(markets)) return rows
  for (const symbol of coinSymbols) {
    const matches = markets.filter((m) => m?.symbol === symbol)
    const m = matches[0]
    if (matches.length !== 1 || m.category !== 'Crypto' || !freshQuote(m, now)) continue
    const expiresAt = Math.min(m.fetchedAt + 150000, m.updated + 360000)
    if (!freshSnapshot(m.fetchedAt, now) || !(now < expiresAt)) continue
    const change = Number.isFinite(m.change) ? m.change : null
    const volume = Number.isFinite(m.volume) && m.volume >= 0 ? m.volume : null
    rows.push({
      symbol,
      price: m.price,
      change,
      volume,
      expiresAt,
      whales: [],
      news: [],
      setups: [],
    })
  }
  // Fraction of known readings strictly below this one. Missing readings
  // contribute zero, and identical readings always earn the same percentile.
  const moves = rows.filter((m) => m.change !== null).map((m) => Math.abs(m.change))
  const volumes = rows.map((m) => m.volume).filter((v) => v !== null)
  // Use a common denominator to keep exact ties independent of floating-point rounding.
  const below = (v, values) => values.filter((x) => x < v).length
  const score = (m) =>
    below(Math.abs(m.change), moves) * (volumes.length || 1) + below(m.volume, volumes) * (moves.length || 1)
  return rows.sort((a, b) => score(b) - score(a) || a.symbol.localeCompare(b.symbol))
}

function positions(coin, items, now) {
  for (const row of items) {
    if (row?.symbol !== coin.symbol) continue
    const { id, side, venue, usd, observed } = row
    if (
      !identifier(id) ||
      !direction(side) ||
      !['Phoenix', 'Hyperliquid'].includes(venue) ||
      !Number.isFinite(usd) ||
      usd < minimumUsd ||
      !timestamp(observed) ||
      observed > now ||
      now - observed >= 2 * minute
    )
      continue
    const prior = coin.whales.find((w) => w.side === side)
    if (!prior) coin.whales.push({ id, side, venue, usd, observed })
    else if (usd > prior.usd || (usd === prior.usd && observed > prior.observed))
      Object.assign(prior, { id, venue, usd, observed })
  }
  coin.whales.sort((a, b) => b.usd - a.usd || a.id.localeCompare(b.id))
}

function stories(symbol, feeds, now) {
  const titles = new Set()
  const rows = new Map()
  for (const feed of feeds) {
    if (!newsFeed(feed)) continue
    for (const row of feed.items) {
      if (!row || row.cached !== false || !Array.isArray(row.symbols) || !row.symbols.includes(symbol))
        continue
      const { id, kind, title, source, url, at } = row
      const provider = kind === 'news' ? 'CoinGecko news' : kind === 'insight' ? 'CoinGecko AI' : ''
      if (
        !provider ||
        feed.cached.includes(provider) ||
        feed.unavailable.includes(provider) ||
        !identifier(id) ||
        !timestamp(at) ||
        at > now ||
        now - at >= day ||
        !timestamp(row.expiresAt) ||
        now >= row.expiresAt ||
        !text(title) ||
        !text(source) ||
        !text(url) ||
        articleLink(url) !== url ||
        !Array.isArray(row.reads)
      )
        continue
      const reads = row.reads.filter((r) => r?.symbol === symbol)
      const tone = reads[0]?.tone
      if (reads.length !== 1 || !['Bullish', 'Bearish', 'Mixed'].includes(tone)) continue
      // The same story can be independently revalidated in a ticker feed.
      // Prefer that complete fresh row over an older global copy.
      const expiresAt = Math.min(at + day, row.expiresAt)
      const prior = rows.get(id)
      if (prior ? prior.expiresAt >= expiresAt : titles.has(title.toLowerCase())) continue
      titles.add(title.toLowerCase())
      rows.set(id, { id, kind, tone, title, source, url, at, expiresAt })
    }
  }
  return [...rows.values()]
    .sort((a, b) => Number(a.tone === 'Mixed') - Number(b.tone === 'Mixed') || b.at - a.at)
    .slice(0, 4)
}

function plans(coin, items, active, now) {
  for (const item of items) {
    if (item?.symbol !== coin.symbol || item.price !== coin.price || item.setup?.status !== 'Triggered')
      continue
    const { id, signalId, name, side, entry, target, stop, started, expires } = item.setup
    if (
      !setupId(id) ||
      !id.startsWith(coin.symbol + '-') ||
      !identifier(signalId) ||
      !active.has(signalId) ||
      !text(name) ||
      !direction(side) ||
      !timestamp(started) ||
      started > now ||
      !timestamp(expires) ||
      expires <= now ||
      ![entry, target, stop].every(positive) ||
      !(side === 'Long' ? stop < entry && entry < target : target < entry && entry < stop) ||
      coin.setups.some((s) => s.id === id || s.signalId === signalId)
    )
      continue
    coin.setups.push({
      id,
      signalId,
      name,
      side,
      entry,
      target,
      stop,
      expires,
    })
  }
}

// Each source has one pending read per process, shared across all visitors.
// The previous value is still subject to the source's own deadlines.
function refresh(slot, at, interval, read) {
  if (slot.pending || at < slot.next) return
  slot.next = at + interval
  slot.pending = Promise.resolve()
    .then(read)
    .then(
      (value) => {
        slot.value = value
      },
      () => {
        slot.value = null
      },
    )
    .finally(() => {
      slot.pending = null
    })
}

// The public opportunities screen still scans the complete registry. Home
// needs neither tokenized histories nor the separate stock quote batch.
export function homeScanner(feed, store) {
  const crypto = {
    room: (symbol, range) => feed.room(symbol, range, { cryptoOnly: true }),
  }
  return scanner(crypto, store, coinSymbols)
}

export function createHome({
  feed,
  news,
  opportunities,
  activeSignals,
  copy,
  callouts,
  accounts,
  now = Date.now,
}) {
  const quotes = {},
    headlines = {},
    setups = {}
  const scoped = new Map(),
    attempts = new Map()
  let nextNews = 0,
    nextBatch = 0,
    nextLeader = 0,
    busy = false
  const scans = [],
    setupStarts = []

  async function headlinesFor(slot, symbol) {
    try {
      return await news.headlines(symbol)
    } catch {
      // Transport failures leave the original, independently expiring rows.
      // A successful empty response always replaces them.
      return slot.value
    }
  }

  function tickerFeed(symbol) {
    return news.peekHeadlines?.(symbol) ?? scoped.get(symbol)?.value
  }

  function scanSetups(batchAt) {
    const at = now()
    while (setupStarts.length && at - setupStarts[0] >= minute) setupStarts.shift()
    if (setups.pending || setupStarts.length >= 2) return
    // On first visit the shared quote can already be nearly 55 seconds old.
    // A genuinely newer batch may spend the second scan in this minute early.
    if (freshSnapshot(batchAt, at) && batchAt - setups.value?.updated >= 55000 && batchAt !== setups.batch)
      setups.next = at
    if (at < setups.next) return
    setupStarts.push(at)
    setups.batch = batchAt
    refresh(setups, at, 30000, opportunities)
  }

  async function expandNews() {
    // If a poll arrives just ahead of its slot, wait in the background
    // instead of losing an entire 15-second turn. Never queue a second page.
    const wait = nextNews - now()
    if (wait > 1000) return
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    const at = now()
    const global = headlines.value
    if (
      at < nextNews ||
      !newsFeed(global) ||
      global.unavailable.includes('CoinGecko news') ||
      global.cached.includes('CoinGecko news')
    )
      return
    const due = []
    const markets = ranked(quotes.value?.markets, at)
    for (const { symbol } of markets) {
      if (!scoped.has(symbol)) scoped.set(symbol, { missed: 0 })
      const slot = scoped.get(symbol)
      const leaderDeadline = slot.leaderDeadline
      slot.leaderDeadline = undefined
      const ticker = tickerFeed(symbol)
      if (slot.pending || at < (ticker?.dueAt ?? slot.next)) {
        slot.missed = 0
        continue
      }
      // A coin can gain global coverage after its first scoped request.
      // Spend the next slot where a missing update would remove a bubble.
      const covered = stories(symbol, [global], at)
      const current = stories(symbol, [ticker], at)
      const live = current.filter((n) => n.kind === 'news')
      if (covered.length && live.every((n) => covered.some((g) => g.id === n.id))) {
        slot.missed = 0
        continue
      }
      // Missing pages tie in heat order. Anchor the leader's deadline to
      // its first missed turn. An imminent renewal can take the next turn,
      // but a queue of them cannot keep moving this deadline forward.
      let deadline = Math.min(...live.map((n) => n.expiresAt))
      if (symbol === markets[0].symbol && !covered.length && !current.length) {
        deadline = leaderDeadline ?? Infinity
        slot.leaderDeadline = leaderDeadline ?? at + 31000
      }
      // Even at full capacity, a continuous renewal queue must yield a turn.
      if (slot.missed >= coinSymbols.length) deadline = at
      slot.missed++
      due.push({ symbol, slot, deadline, covered: !!covered.length })
    }
    if (!due.length) return
    const { symbol, slot } = due.sort(
      (a, b) => Number(a.covered) - Number(b.covered) || a.deadline - b.deadline,
    )[0]
    slot.missed = 0
    slot.leaderDeadline = undefined
    nextNews = at + 15000
    refresh(slot, at, minute, async () => {
      const feed = await headlinesFor(slot, symbol)
      if (newsFeed(feed) && !feed.cached.length && !feed.unavailable.length) {
        const deadlines = feed.items.map((row) => row?.expiresAt).filter(timestamp)
        const deadline = deadlines.length ? Math.min(...deadlines) : feed.refreshAt
        if (timestamp(deadline) && deadline > now()) {
          slot.next = deadlines.length && deadline - homeNewsLead > now() ? deadline - homeNewsLead : deadline
        } else if (!deadlines.length) slot.next = now() + 5 * minute
      }
      return feed
    })
    return slot.pending
  }

  // One short queue per foreground tick. Six full discoveries per rolling
  // minute cost at most 84 Phoenix, 24 Solana and 246 Hyperliquid units.
  // The shared source limiter independently reserves capacity for reviews.
  async function sample(coins, coverage, at) {
    if (busy || at < nextBatch) return
    const symbols = coins.map((c) => c.symbol)
    const last = (s) => Math.max(attempts.get(s) || 0, coverage.get(s)?.at || 0)
    const primary = liquid.filter((s) => symbols.includes(s) && at - last(s) >= 55000)
    const others = symbols.filter((s) => !liquid.includes(s) && at - last(s) >= 90000)
    others.sort((a, b) => last(a) - last(b))
    // After an idle period, the map's first coin should be in the first
    // batch, even when it is outside the three most liquid markets. On
    // subsequent polls only borrow one rotation slot per two minutes to
    // fill a missing side. Both paths use the same rolling request budget.
    const leader = coins[0]
    const opening = !scans.length || at - scans.at(-1) >= 2 * minute
    const promote =
      at >= nextLeader &&
      leader.whales.length < 2 &&
      others.includes(leader.symbol) &&
      (opening || !primary.length)
    const batch = promote ? [leader.symbol, ...primary] : primary.length ? primary : others.slice(0, 1)
    busy = true
    nextBatch = at + 14000
    try {
      for (const symbol of batch) {
        const start = now()
        while (scans.length && start - scans[0] >= minute) scans.shift()
        if (scans.length >= 6) break
        scans.push(start)
        if (promote && symbol === leader.symbol) nextLeader = start + 2 * minute
        attempts.set(symbol, start)
        try {
          await copy.scan(symbol)
        } catch {
          /* Continue with other coins on a provider failure. */
        }
      }
    } finally {
      busy = false
    }
  }

  async function snapshot() {
    const start = now()
    accounts?.warm()
    // The global Callouts page and Home share one read. A slow reader gets
    // only the existing background budget, never a separate wait for each coin.
    const reading = callouts?.list()
    refresh(quotes, start, 5000, async () => {
      const batch = await feed.crypto()
      const scan = setups.value
      if (!scan?.total || scan.scanned !== scan.total || scan.updated !== batch.updated)
        scanSetups(batch.updated)
      return batch
    })
    refresh(headlines, start, 15000, () => headlinesFor(headlines))
    // Start cold reads in parallel. Recheck even a complete scan after a
    // minute if the quote provider keeps returning the same batch.
    if (!quotes.value || start >= setups.next + 30000) scanSetups()
    if (quotes.pending && !ranked(quotes.value?.markets, start).length) await quotes.pending
    // A cached scan usually finishes within this same request. Slow work
    // stays shared in the background, with one time budget across sources.
    if (reading || quotes.pending || setups.pending || headlines.pending || start >= nextNews - 1000) {
      let timer
      await Promise.race([
        Promise.all([
          reading,
          Promise.resolve(quotes.pending).then(() => setups.pending),
          Promise.all([quotes.pending, headlines.pending]).then(expandNews),
        ]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 75)
        }),
      ])
      clearTimeout(timer)
    }
    const updated = now()
    const coins = ranked(quotes.value?.markets, updated)
    if (!coins.length)
      return {
        updated,
        partial: callouts ? [...sources, 'callouts'] : sources.slice(),
        coins,
      }
    const symbols = coins.map((m) => m.symbol)
    const global = newsFeed(headlines.value) ? headlines.value : null
    const scan =
      freshSnapshot(setups.value?.updated, updated) && Array.isArray(setups.value.items) ? setups.value : null
    const partial = []
    if (coins.length < coinSymbols.length) partial.push('quotes')
    const posts = callouts?.peek()
    if (posts && posts.status !== 'ready') partial.push('callouts')
    let coverage = new Map(),
      items = []
    try {
      const observed = copy.observations(minimumUsd)
      if (observed?.coverage instanceof Map && Array.isArray(observed.items)) {
        coverage = observed.coverage
        items = observed.items
      }
    } catch {
      /* A missing scan must not hide current quotes. */
    }
    if (symbols.some((s) => coverage.get(s)?.unavailable?.length !== 0)) partial.push('whales')
    if (
      !global ||
      global.cached.length ||
      global.unavailable.length ||
      global.items.some((i) => i?.expiresAt <= updated)
    )
      partial.push('news')
    // A room may have ended a cached signal since the last shared scan.
    let active
    if (scan) {
      try {
        active = activeSignals()
      } catch {
        /* Missing evidence that a setup is still active. */
      }
    }
    for (const coin of coins) {
      if (accounts) Object.assign(coin, accounts.split(coin.symbol, updated))
      const ticker = tickerFeed(coin.symbol)
      positions(coin, items, updated)
      coin.news = stories(coin.symbol, [global, ticker], updated)
      if (active) plans(coin, scan.items, active, updated)

      // An absent signal is inconclusive while this coin is still in the queue.
      // Keep aggregate source flags for clients that predate per-coin coverage.
      coin.partial = []
      if (posts) {
        const matches = posts.items.filter((item) => item.symbol === coin.symbol && item.asset === 'perp')
        coin.callouts = matches.slice(0, 4)
        coin.calloutCount = matches.length
        if (posts.status !== 'ready') coin.partial.push('callouts')
      }
      if (coverage.get(coin.symbol)?.unavailable?.length !== 0) coin.partial.push('whales')
      const checked =
        ticker?.publisherFresh ?? (newsFeed(ticker) && !ticker.cached.length && !ticker.unavailable.length)
      if (partial.includes('news') || (!coin.news.length && !checked)) coin.partial.push('news')
      if (
        !active ||
        !scan?.total ||
        scan.scanned !== scan.total ||
        scan.items.some(
          (item) =>
            item?.symbol === coin.symbol &&
            item.price !== coin.price &&
            item.setup?.status === 'Triggered' &&
            active.has(item.setup.signalId),
        )
      )
        coin.partial.push('setups')
    }
    if (coins.some((c) => c.partial.includes('setups'))) partial.push('setups')
    void sample(coins, coverage, updated)
    // A broad scan of the smaller markets takes longer than the two-minute
    // observation lifetime. Recheck just their displayed positions in the
    // background. These reads cannot delay a quote or authorize a copy.
    const renewalIds = coins
      .filter((coin) => !liquid.includes(coin.symbol))
      .flatMap((coin) => coin.whales.map((w) => w.id))
    if (renewalIds.length && copy.refreshHomePositions)
      void copy.refreshHomePositions(renewalIds).catch(() => {
        // The last verified observation still has its original deadline.
      })
    return { updated, partial, coins }
  }
  let pending
  return () =>
    (pending ??= snapshot().finally(() => {
      pending = null
    }))
}
