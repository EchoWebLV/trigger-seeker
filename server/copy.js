import { createHash } from 'node:crypto'
import assets from '../desktop/rwa-markets.json' with { type: 'json' }
import { freshQuote } from './freshness.js'
import { check, id, validSymbol } from './social.js'

const hour = 3600000,
  maxAge = 120000,
  confirmationWindow = 45000,
  homeWhaleUsd = 25000
const venues = ['Phoenix', 'Hyperliquid']
const positive = (x) => Number.isFinite(x) && x > 0
const fresh = (x) => positive(x) && Date.now() - x < maxAge && x <= Date.now() + 5000
const validRaw = (r, symbol) =>
  r &&
  r.symbol === symbol &&
  venues.includes(r.venue) &&
  typeof r.wallet === 'string' &&
  (r.venue === 'Phoenix' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ : /^0x[a-fA-F0-9]{40}$/).test(r.wallet) &&
  typeof r.origin === 'string' &&
  r.origin.length > 0 &&
  r.origin.length <= 512 &&
  ['Long', 'Short'].includes(r.side) &&
  [r.size, r.usd, r.entry].every(positive) &&
  Number.isSafeInteger(r.opened) &&
  r.opened >= 0 &&
  r.opened <= r.observed &&
  fresh(r.observed)
const keyFor = (r) =>
  createHash('sha256')
    .update(JSON.stringify([r.venue, r.symbol, r.wallet, r.origin, r.side]))
    .digest('hex')
const abbreviated = (wallet) => wallet.slice(0, 5) + '…' + wallet.slice(-4)
const stale = 'This position changed or is no longer current. Refresh Copy Trade and review again.'
const requireSource = (value) => check(value, stale, 409)
const unavailable = 'Could not confirm the source position. Refresh Copy Trade before continuing.'
const sameTerms = (a, b) => a.entry === b.entry && a.size === b.size
function changeLabel(a, b) {
  if (a.size === b.size) return a.entry === b.entry ? '' : 'Average entry changed'
  const percent = Math.abs((b.size / a.size - 1) * 100)
  const amount = percent < 0.1 ? '<0.1' : String(+percent.toFixed(1))
  return (a.size > b.size ? 'Reduced ' : 'Added ') + amount + '% vs previous size'
}
function movement(percent) {
  return (percent > 0 ? 'up ' : percent < 0 ? 'down ' : 'flat ') + Math.abs(percent).toFixed(2) + '%'
}

// A published thesis is separate. Only describe conditions observable by the time of entry.
export function marketContext(opened, samples, market, symbol = market?.symbol) {
  const reference = assets[symbol] ? 'the tokenized price' : 'spot'
  if (opened > 0) {
    const history = samples.filter(([t]) => t <= opened).slice(-25)
    const last = history.at(-1)
    if (
      history.length === 25 &&
      opened - last[0] <= hour &&
      history.every(([t, p], i) => positive(p) && t === last[0] - (24 - i) * hour)
    ) {
      const previous = history.slice(0, -1)
      const volumes = previous.map((x) => x[2]).filter(positive)
      const prices = previous.map((x) => x[1])
      const range =
        last[1] > Math.max(...prices)
          ? ' above the prior 24 hourly prices'
          : last[1] < Math.min(...prices)
            ? ' below the prior 24 hourly prices'
            : ''
      const ratio =
        volumes.length === 24 && positive(last[2]) ? last[2] / (volumes.reduce((a, b) => a + b) / 24) : null
      return (
        'Before entry, ' +
        reference +
        ' was ' +
        movement(100 * (last[1] / prices[0] - 1)) +
        ' over 24h' +
        (range ? ', ' + range.trim() : '') +
        '.' +
        (positive(ratio) ? ' Rolling volume was ' + ratio.toFixed(2) + '× its prior average.' : '')
      )
    }
  }
  return Number.isFinite(market?.change)
    ? 'Last 24h: ' + reference + ' is ' + movement(market.change) + '. Entry-time context unavailable.'
    : 'Market context unavailable.'
}

export function copyService(store, feed, sources, accounts) {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS copy_source(
      key TEXT PRIMARY KEY, version TEXT UNIQUE, symbol TEXT, observed INTEGER, raw TEXT, changeLabel TEXT, checked INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS copy_watch(
      uid TEXT, key TEXT, PRIMARY KEY(uid,key)
    );
    CREATE INDEX IF NOT EXISTS copy_users ON copy_watch(key);
    CREATE INDEX IF NOT EXISTS copy_current ON copy_source(symbol,observed);
    CREATE INDEX IF NOT EXISTS copy_wallet ON copy_source(symbol,lower(json_extract(raw,'$.wallet')),observed);
  `)
  const closedAt = new Map()
  const pending = new Map(),
    scans = new Map(),
    confirmations = new Map()
  // Only the latest discovery per symbol can seed a renewable sample.
  // The separate account cache supplies display-only rows on Home.
  const home = new Map()
  const displayLeaders = new Map()
  // Keep failed rechecks local to Home and to the discovery that seeded them.
  const homeCoverage = new WeakMap()
  // Keep the last direct observation even when a wallet drops out of the
  // sample. Hyperliquid has one net position across both sides per coin.
  const homeFloor = new Map()
  const homeKey = (src, k) => (src.venue === 'Hyperliquid' ? src.symbol + ':' + src.wallet.toLowerCase() : k)
  const byKey = (k) => store.one('SELECT * FROM copy_source WHERE key=?', k)
  // Only direct evidence can retire a position. Falling out of a sample is inconclusive.
  function exitEvidence(src) {
    if (src.venue === 'Hyperliquid') {
      // The clearinghouse reports one net position per wallet and symbol.
      return store.one(
        `SELECT max(observed) at FROM copy_source
         WHERE symbol=? AND lower(json_extract(raw,'$.wallet'))=? AND observed>=?
           AND json_extract(raw,'$.venue')='Hyperliquid' AND json_extract(raw,'$.side')<>?`,
        src.symbol,
        src.wallet.toLowerCase(),
        src.observed,
        src.side,
      ).at
    }
    // Phoenix position IDs are terminal once closed. A new trade has a new ID.
    const closed = store.one(
      `SELECT 1 FROM position p JOIN users u ON u.id=p.uid
       WHERE u.address=? AND p.symbol=? AND json_extract(p.body,'$.mode')='phoenix'
         AND json_extract(p.body,'$.origin')=? AND json_extract(p.body,'$.side')=?
         AND json_extract(p.body,'$.closed')>0 LIMIT 1`,
      src.wallet,
      src.symbol,
      src.origin,
      src.side,
    )
    return closed ? Date.now() : null
  }
  // Run only outside the discovery write transaction, including for previously cached rows.
  function retired(row, src = JSON.parse(row.raw)) {
    const at = exitEvidence(src)
    if (at == null || (src.venue === 'Hyperliquid' && at === row.observed)) return false
    finish(row, src, at)
    return true
  }
  function current(symbol, copyId, allowStale = false) {
    validSymbol(symbol)
    requireSource(typeof copyId === 'string' && /^[a-f0-9]{24}$/.test(copyId))
    const row = store.one('SELECT * FROM copy_source WHERE version=? AND symbol=?', copyId, symbol)
    requireSource(row && !retired(row) && (allowStale || fresh(row.observed)))
    return row
  }
  // An average/size change always requires a new review. Ordinary mark changes do not.
  function remember(src) {
    const k = keyFor(src),
      prior = byKey(k)
    if (prior && src.observed < prior.observed) return prior
    // A delayed scan or an older shared record must not resurrect a confirmed exit.
    if (src.observed <= (closedAt.get(k) || 0) || exitEvidence(src) != null) return null
    const before = prior && JSON.parse(prior.raw)
    const changed = !before || !sameTerms(before, src)
    const version = changed ? id() : prior.version
    const label = before ? (changed ? changeLabel(before, src) : prior.changeLabel) : ''
    store.exec(
      'INSERT OR REPLACE INTO copy_source VALUES(?,?,?,?,?,?,?)',
      k,
      version,
      src.symbol,
      src.observed,
      JSON.stringify(src),
      label,
      prior?.checked || 0,
    )
    // Home may have seen newer terms than Copy Trade. Compare the source,
    // since an independently refreshed display ID has no database version.
    const sample = home.get(k)
    if (
      sample &&
      src.observed >= sample.source.observed &&
      src.observed > (homeFloor.get(homeKey(src, k)) || 0)
    ) {
      if (!sameTerms(sample.source, src) || sample.source.opened !== src.opened) home.delete(k)
      else if (src.observed > sample.source.observed) home.set(k, { id: version, source: { ...src } })
    }
    return byKey(k)
  }
  async function scan(symbol) {
    validSymbol(symbol)
    const previous = scans.get(symbol)
    if (previous && Date.now() - previous.at < 20000) return previous
    if (pending.has(symbol)) return pending.get(symbol)
    const work = (async () => {
      for (const [k, at] of closedAt) if (at + maxAge < Date.now()) closedAt.delete(k)
      for (const [k, at] of homeFloor) if (!fresh(at)) homeFloor.delete(k)
      let result
      try {
        result = await sources.scan(symbol)
      } catch {
        result = { unavailable: venues, items: [] }
      }
      const unavailable = venues.filter((v) => result.unavailable?.includes(v))
      const sample = new Map()
      store.transaction(() => {
        for (const item of result.items.slice(0, 40)) {
          if (!validRaw(item, symbol) || unavailable.includes(item.venue)) continue
          const row = remember(item)
          if (!row) continue
          const floor = homeFloor.get(homeKey(item, row.key)) || 0
          if (item.observed <= floor || item.observed < row.observed) {
            const current = home.get(row.key)
            if (current && current.source.observed >= Math.max(floor, item.observed))
              sample.set(row.key, current)
          } else if (row.observed === item.observed)
            sample.set(row.key, { id: row.version, source: { ...item } })
        }
        store.exec(
          'DELETE FROM copy_source WHERE observed<? AND NOT EXISTS (SELECT 1 FROM copy_watch w WHERE w.key=copy_source.key)',
          Date.now() - hour,
        )
      })
      for (const [k, item] of home) if (item.source.symbol === symbol) home.delete(k)
      for (const [k, item] of sample) home.set(k, item)
      const data = { unavailable, at: Date.now() }
      scans.set(symbol, data)
      return data
    })()
    pending.set(symbol, work)
    try {
      return await work
    } finally {
      pending.delete(symbol)
    }
  }
  // Reuse public checks from other markets without persisting wallets or
  // minting Copy Trade IDs. Keep at most one extra leader per market and side.
  function addLeaders(items, minUsd, at) {
    const best = new Map()
    for (const row of items) {
      const group = row.symbol + ':' + row.side
      best.set(group, Math.max(best.get(group) || 0, row.usd))
    }
    const visible = new Set()
    for (const row of accounts.whales(at).sort((a, b) => b.usd - a.usd)) {
      const { symbol, wallet, venue, side, usd, observed } = row
      const group = symbol + ':' + side
      if (usd < minUsd || usd <= (best.get(group) || 0) || visible.has(group)) continue
      const src = { ...row, opened: 0, origin: [wallet, symbol, side].join(':') }
      const k = keyFor(src)
      if (
        observed < (home.get(k)?.source.observed ?? 0) ||
        observed < (homeFloor.get(homeKey(src, k)) || 0) ||
        observed <= (closedAt.get(k) || 0) ||
        exitEvidence(src) != null
      )
        continue
      const prior = displayLeaders.get(group)
      const label = prior?.wallet === wallet && sameTerms(prior, row) ? prior.id : id()
      displayLeaders.set(group, { wallet, size: row.size, entry: row.entry, id: label })
      visible.add(group)
      items.push({ symbol, id: label, side, venue, usd, observed })
    }
    for (const key of displayLeaders.keys()) if (!visible.has(key)) displayLeaders.delete(key)
  }
  // A renewed position is evidence for one wallet only. It never advances
  // the age of the full market scan or delays the next discovery.
  function observations(minUsd) {
    const at = Date.now()
    const coverage = new Map()
    for (const [symbol, scan] of scans)
      if (fresh(scan.at)) coverage.set(symbol, homeCoverage.get(scan) ?? scan)
    const items = []
    for (const [k, { id, source }] of home) {
      const { symbol, side, venue, usd, observed } = source
      const latest = venue === 'Hyperliquid' && accounts?.latestHyper(source.wallet, symbol, at)
      const checked = latest && latest.observed >= observed
      const p = checked && latest.position
      if (
        !fresh(observed) ||
        observed < (homeFloor.get(homeKey(source, k)) || 0) ||
        (checked && (!p || p.side !== side || !sameTerms(p, source) || p.usd < minUsd)) ||
        (usd >= minUsd && exitEvidence(source) != null)
      )
        home.delete(k)
      else if (usd >= minUsd)
        items.push({ symbol, id, side, venue, usd: p ? p.usd : usd, observed: p ? latest.observed : observed })
    }
    if (accounts) addLeaders(items, minUsd, at)
    return { coverage, items }
  }
  async function renew(k, sample) {
    const { source } = sample
    const started = Date.now()
    let next
    try {
      next = await sources.lookup(source, false)
    } catch {
      // Failed checks suppress Home only. They are never exit notifications.
    }
    const current =
      validRaw(next, source.symbol) &&
      keyFor(next) === k &&
      Number.isSafeInteger(next.observed) &&
      next.observed > source.observed &&
      next.observed <= Date.now() &&
      Date.now() - next.observed < confirmationWindow
    // A flat or failed read has no provider timestamp. Require a later
    // observation before showing that source again, even after an empty scan.
    const key = homeKey(source, k)
    homeFloor.set(key, Math.max(homeFloor.get(key) || 0, current ? next.observed : started))
    // A newer scan, review or close supersedes this exact sample, including
    // when the new scan returned the same version but a different mark.
    if (home.get(k) !== sample) return
    // A verified flat or reversal returns null. A failed or invalid read
    // leaves coverage incomplete without changing the Copy Trade result.
    if (next !== null && (!current || next.opened !== source.opened)) {
      const scan = scans.get(source.symbol)
      const { unavailable } = homeCoverage.get(scan) ?? scan
      homeCoverage.set(scan, { at: scan.at, unavailable: [...new Set([...unavailable, source.venue])] })
    }
    const changed = current && !sameTerms(source, next)
    if (
      !current ||
      (changed && source.venue !== 'Hyperliquid') ||
      next.opened !== source.opened ||
      next.usd < homeWhaleUsd ||
      exitEvidence(next) != null
    ) {
      home.delete(k)
      return
    }
    // A verified resize of the same Hyperliquid net position is a new
    // display sample. Never issue or refresh a Copy Trade version here.
    home.set(k, { id: changed ? id() : sample.id, source: { ...next } })
  }
  let renewing,
    nextRenewal = 0
  async function refreshHomePositions(ids) {
    const now = Date.now()
    if (renewing) return renewing
    if (!Array.isArray(ids) || !ids.length || now < nextRenewal) return
    const wanted = new Set(ids)
    // At most eight Phoenix and 32 Hyperliquid checks per rolling minute.
    // Both use discovery capacity, leaving the review reserve untouched.
    const slots = { Phoenix: 2, Hyperliquid: 8 }
    const due = [...home]
      .filter(
        ([, { id, source }]) =>
          wanted.has(id) &&
          source.usd >= homeWhaleUsd &&
          !assets[source.symbol] &&
          now - source.observed >= 60000 &&
          fresh(source.observed) &&
          !pending.has(source.symbol) &&
          exitEvidence(source) == null,
      )
      .sort((a, b) => a[1].source.observed - b[1].source.observed)
      .filter(([, { source }]) => slots[source.venue]-- > 0)
    if (!due.length) return
    nextRenewal = now + 15000
    renewing = Promise.allSettled(due.map(([k, sample]) => renew(k, sample))).finally(() => {
      renewing = null
    })
    return renewing
  }
  function includeShared(symbol, market) {
    // Shared app positions stay discoverable even after falling out of the recent fills sample.
    if (!positive(market?.mark) || Math.abs(Date.now() - market.markTime) >= 20000) return
    const shared = store.all(
      `SELECT p.body,u.address FROM position p JOIN users u ON u.id=p.uid
      WHERE p.symbol=? AND u.address IS NOT NULL AND json_extract(p.body,'$.mode')='phoenix'
        AND json_extract(p.body,'$.closed')=0 AND json_extract(p.body,'$.verifiedAt')>?
      ORDER BY json_extract(p.body,'$.size') DESC LIMIT 8`,
      symbol,
      Date.now() - maxAge,
    )
    for (const row of shared) {
      const p = JSON.parse(row.body)
      const src = {
        venue: 'Phoenix',
        wallet: row.address,
        symbol,
        origin: p.origin,
        side: p.side,
        entry: p.entry,
        usd: p.size * market.mark,
        size: Number(p.size.toPrecision(15)),
        opened: p.opened,
        observed: p.verifiedAt,
      }
      if (validRaw(src, symbol) && (byKey(keyFor(src))?.observed || 0) < p.verifiedAt) remember(src)
    }
  }
  function attribution(src) {
    if (src.venue !== 'Phoenix') return {}
    const row = store.one(
      `SELECT t.body thesis, u.name authorName, u.id authorId
      FROM position p JOIN users u ON u.id=p.uid JOIN posts t ON t.link=p.id AND t.uid=p.uid AND t.symbol=p.symbol
      WHERE p.symbol=? AND u.address=? AND json_extract(p.body,'$.origin')=?
        AND json_extract(p.body,'$.mode')='phoenix' AND json_extract(p.body,'$.side')=? AND json_extract(p.body,'$.closed')=0
      ORDER BY t.ts,t.rowid LIMIT 1`,
      src.symbol,
      src.wallet,
      src.origin,
      src.side,
    )
    return row || {}
  }
  async function list(symbol, viewer) {
    validSymbol(symbol)
    const [data, prices, history] = await Promise.all([
      scan(symbol),
      feed.list().catch(() => null),
      feed.series(symbol, 30).catch(() => null),
    ])
    const market = prices && !prices.stale && prices.markets.find((m) => m.symbol === symbol && freshQuote(m))
    if (!data.unavailable.includes('Phoenix')) includeShared(symbol, market)
    const watched = new Set(
      store.all('SELECT key FROM copy_watch WHERE uid=?', viewer?.id || '').map((x) => x.key),
    )
    // Reconcile all watched positions, even if a different visitor triggered this scan.
    // Only the viewer's own watches are exposed when data is stale.
    const rows = store.all(
      'SELECT * FROM copy_source WHERE symbol=? AND (observed>? OR EXISTS (SELECT 1 FROM copy_watch w WHERE w.key=copy_source.key))',
      symbol,
      Date.now() - maxAge,
    )
    const items = []
    for (const row of rows) {
      const following = watched.has(row.key)
      const src = JSON.parse(row.raw)
      if (retired(row, src)) continue
      if (!following && (!fresh(src.observed) || data.unavailable.includes(src.venue))) continue
      const { venue, wallet, side, entry, usd, opened, observed } = src
      items.push({
        id: row.version,
        venue,
        wallet,
        side,
        symbol,
        entry,
        usd,
        opened,
        observed,
        change: row.changeLabel,
        context: marketContext(src.opened, history?.data || [], market, symbol),
        following,
        ...attribution(src),
      })
    }
    items.sort((a, b) => Number(b.following) - Number(a.following) || b.usd - a.usd)
    const counts = new Map()
    return {
      symbol,
      updated: data.at,
      unavailable: data.unavailable,
      items: items.filter((i) => {
        if (i.following) return true
        const n = (counts.get(i.venue) || 0) + 1
        counts.set(i.venue, n)
        return n <= 8
      }),
    }
  }
  function finish(row, src, at = Date.now()) {
    store.transaction(() => {
      const latest = byKey(row.key)
      if (!latest || latest.version !== row.version || latest.observed > row.observed) return
      for (const { uid } of store.all('SELECT uid FROM copy_watch WHERE key=?', row.key)) {
        const alertId = store.alert(
          uid,
          row.symbol,
          src.venue +
            ' · ' +
            abbreviated(src.wallet) +
            ' no longer shows the watched ' +
            row.symbol +
            ' ' +
            src.side.toLowerCase() +
            '. Check your own position.',
        )
        store.exec('INSERT INTO alert_copy VALUES(?)', alertId)
      }
      store.exec('DELETE FROM copy_watch WHERE key=?', row.key)
      store.exec('DELETE FROM copy_source WHERE key=?', row.key)
      home.delete(row.key)
      closedAt.set(row.key, at)
    })
  }
  async function confirm(row) {
    // De-duplicate concurrent reads, never reuse a completed lookup for a second approval.
    if (confirmations.has(row.version)) return confirmations.get(row.version)
    const work = (async () => {
      const src = JSON.parse(row.raw)
      if (retired(row, src)) return null
      let now
      try {
        now = await sources.lookup(src)
      } catch {
        check(false, unavailable, 503)
      }
      if (now === null) {
        finish(row, src)
        return null
      }
      check(validRaw(now, row.symbol) && keyFor(now) === row.key, unavailable, 503)
      const latest = byKey(row.key)
      if (!latest || latest.version !== row.version || retired(latest)) return null
      if (now.observed < latest.observed && !sameTerms(now, JSON.parse(latest.raw))) return null
      return remember(now)
    })()
    confirmations.set(row.version, work)
    try {
      return await work
    } finally {
      confirmations.delete(row.version)
    }
  }
  async function verify({ symbol, side, copyId, setupId, signalId }, checkOnly = false) {
    const row = current(symbol, copyId)
    const src = JSON.parse(row.raw)
    requireSource((checkOnly || src.side === side) && setupId === undefined && signalId === undefined)
    const [updated, quote] = await Promise.all([confirm(row), feed.list().catch(() => null)])
    requireSource(
      updated && updated.version === copyId && Math.abs(Date.now() - updated.observed) < confirmationWindow,
    )
    current(symbol, copyId)
    const market = quote?.markets.find((m) => m.symbol === symbol)
    check(!quote?.stale && freshQuote(market), 'Fresh reference price unavailable.', 503)
    return {
      src: JSON.parse(updated.raw),
      market,
      id: copyId,
      verifiedAt: Date.now(),
      expires: updated.observed + confirmationWindow,
    }
  }
  function watch(user, { symbol, copyId, enable }) {
    check(typeof enable === 'boolean', 'Choose whether to follow this position.')
    const row = current(symbol, copyId, !enable)
    if (enable) {
      const already = store.one('SELECT uid FROM copy_watch WHERE key=? AND uid=?', row.key, user.id)
      check(
        already || store.one('SELECT count(*) n FROM copy_watch WHERE uid=?', user.id).n < 20,
        'You can follow 20 positions. Stop a watch first.',
        409,
      )
      store.exec('INSERT OR IGNORE INTO copy_watch VALUES(?,?)', user.id, row.key)
    } else store.exec('DELETE FROM copy_watch WHERE uid=? AND key=?', user.id, row.key)
    return { following: enable }
  }
  function paper(user, b, ref, sizing) {
    const row = current(b.symbol, b.copyId)
    requireSource(
      ref.id === b.copyId &&
        ref.src.side === b.side &&
        row.key === keyFor(ref.src) &&
        Date.now() - ref.verifiedAt < 10000,
    )
    return store.write('paper', user, b, [ref.market], [], { copiedSource: ref.src, sizing })
  }
  let busy = false
  async function monitor() {
    if (busy) return
    busy = true
    try {
      const batch = store.all(
        'SELECT s.* FROM copy_source s WHERE EXISTS (SELECT 1 FROM copy_watch w WHERE w.key=s.key) ORDER BY checked,observed LIMIT 6',
      )
      await Promise.allSettled(
        batch.map(async (row) => {
          store.exec('UPDATE copy_source SET checked=? WHERE key=?', Date.now(), row.key)
          await confirm(row)
        }),
      )
    } finally {
      busy = false
    }
  }
  return { list, verify, watch, paper, monitor, scan, observations, refreshHomePositions }
}
