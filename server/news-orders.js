import { freshSnapshot } from './freshness.js'
import { check, setupId, validSymbol } from './social.js'
import assets from '../desktop/rwa-markets.json' with { type: 'json' }

const day = 86400000
const changed = 'This news setup changed or expired. Refresh News to check the latest card.'
const identifier = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value)

function matches(feed, story, symbol, side, now) {
  const provider = story.kind === 'news' ? 'CoinGecko news' : story.kind === 'insight' ? 'CoinGecko AI' : ''
  const tone = side === 'Long' ? 'Bullish' : 'Bearish'
  const ttl = story.kind === 'news' ? 300000 : 600000
  const reads = story.reads?.filter((read) => read.symbol === symbol)
  return (
    !!provider &&
    Number.isSafeInteger(feed.updated) &&
    feed.updated > 0 &&
    feed.updated <= now + 5000 &&
    now - feed.updated < ttl &&
    !feed.cached.includes(provider) &&
    !feed.unavailable.includes(provider) &&
    story.cached === false &&
    Number.isSafeInteger(story.at) &&
    story.at <= now &&
    now - story.at < day &&
    Number.isSafeInteger(story.expiresAt) &&
    now < story.expiresAt &&
    story.symbols.includes(symbol) &&
    reads?.length === 1 &&
    reads[0].tone === tone
  )
}

// Only the explicit Trade-ready filter expands coverage. Sources share createNews's
// bounded per-ticker cache. Keep the ordinary stories, calendar and attributions intact.
export async function newsForSetups(news, opportunities) {
  const [global, scan] = await Promise.all([news.list(), opportunities()])
  const started = Date.now()
  if (!freshSnapshot(scan.updated, started)) return global
  const bySymbol = new Map()
  for (const { symbol, setup } of scan.items) {
    if (
      Object.hasOwn(assets, symbol) ||
      !setup.signalId ||
      setup.status !== 'Triggered' ||
      !['Long', 'Short'].includes(setup.side) ||
      !(0 < setup.started && setup.started <= started && started < setup.expires)
    )
      continue
    if (!bySymbol.has(symbol)) {
      if (bySymbol.size >= 8) continue
      bySymbol.set(symbol, [])
    }
    bySymbol.get(symbol).push(setup)
  }
  const sources = await Promise.all(
    [...bySymbol.keys()].map(async (symbol) => [symbol, await news.list(symbol)]),
  )
  const now = Date.now()
  if (!freshSnapshot(scan.updated, now)) return global
  const items = new Map(global.items.map((row) => [row.id, row]))
  const titles = new Set(global.items.map((row) => row.title.toLowerCase()))
  for (const [symbol, feed] of sources) {
    for (const row of feed.items) {
      if (items.has(row.id) || titles.has(row.title.toLowerCase())) continue
      if (
        !bySymbol
          .get(symbol)
          .some((setup) => setup.expires > now && matches(feed, row, symbol, setup.side, now))
      )
        continue
      items.set(row.id, row)
      titles.add(row.title.toLowerCase())
    }
  }
  return { ...global, items: [...items.values()].sort((a, b) => b.at - a.at) }
}

// A card cannot authorize a wallet trade or carry arbitrary edits to its levels.
// Re-read from the exact scope. Expanded global results can also come from the selected coin.
export async function paperFromNews({ news, selected, store, viewer, token }, b) {
  validSymbol(b.symbol)
  check(
    !Object.hasOwn(assets, b.symbol) &&
      identifier(b.newsStoryId) &&
      (b.newsScope === '' || b.newsScope === b.symbol) &&
      b.copyId === undefined &&
      b.riskUsd === undefined &&
      b.leverage === undefined &&
      b.sizingUsd === undefined &&
      ['Long', 'Short'].includes(b.side) &&
      [10, 25, 50, 100].includes(b.usd) &&
      setupId(b.setupId) &&
      b.setupId.startsWith(b.symbol + '-') &&
      identifier(b.signalId) &&
      [b.originalEntry, b.stop, b.target].every((v) => Number.isFinite(v) && v > 0) &&
      b.stop === b.originalStop &&
      b.target === b.originalTarget,
    'Select a current News card and a paper size.',
  )
  let feed = await news.list(b.newsScope || undefined)
  let story = feed.items.find((item) => item.id === b.newsStoryId)
  if (!story && !b.newsScope) {
    feed = await news.list(b.symbol)
    story = feed.items.find((item) => item.id === b.newsStoryId)
  }
  check(story && matches(feed, story, b.symbol, b.side, Date.now()), changed, 409)
  const current = await selected(b)
  check(store.session(token)?.id === viewer.id, 'Please sign in again.', 401)
  const now = Date.now()
  const plan = current.strategies.find((item) => item.id === b.setupId)
  check(
    plan && plan.started > 0 && plan.started <= now && matches(feed, story, b.symbol, b.side, now),
    changed,
    409,
  )
  // No await between the final freshness check, requirePlan and the ledger write.
  return store.write('paper', viewer, b, current.markets, current.strategies)
}
