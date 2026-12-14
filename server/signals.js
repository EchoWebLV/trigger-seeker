import { randomBytes } from 'node:crypto'
import { guidePlans } from './leverage-guide.js'
export const schema = `
  CREATE TABLE IF NOT EXISTS signals(id TEXT PRIMARY KEY, symbol TEXT, setup TEXT, started INTEGER, ended INTEGER, body TEXT);
  CREATE INDEX IF NOT EXISTS signal_history ON signals(symbol,started DESC);
  CREATE TABLE IF NOT EXISTS current_signal(setup TEXT PRIMARY KEY, side TEXT, active TEXT, observed INTEGER);
  CREATE TABLE IF NOT EXISTS alert_signal(alert TEXT PRIMARY KEY, setupId TEXT, signalId TEXT);
`
export const verifyWindow = 180000
const H = 3600000
const empty = () => ({ phoenix: 0, paper: 0 })
const inactive = (s) => ({
  ...s,
  status: 'Watching',
  signalId: '',
  started: 0,
  expires: 0,
  conviction: empty(),
})
export function conviction(db, signal, now) {
  const n = empty()
  for (const { mode, people } of db.all(
    `SELECT json_extract(body,'$.mode') mode,count(DISTINCT uid) people
       FROM position WHERE symbol=? AND json_extract(body,'$.signalId')=?
       AND json_extract(body,'$.closed')=0 AND
       (json_extract(body,'$.mode')='paper' OR (json_extract(body,'$.mode')='phoenix' AND json_extract(body,'$.verifiedAt')>=?))
       GROUP BY mode`,
    signal.symbol,
    signal.id,
    now - verifyWindow,
  ))
    n[mode] = people
  return n
}
export function history(db, symbol) {
  return db
    .all('SELECT body FROM signals WHERE symbol=? ORDER BY started DESC LIMIT 100', symbol)
    .map((r) => JSON.parse(r.body))
}
// The spot feed can still reach a reference exit when the hourly lookback is unavailable.
// Only an observed strategy can clear or reverse its last known direction.
export function settleReferences(db, markets, updated, now, strategies = []) {
  for (const row of db.all(
    'SELECT s.symbol,s.body,c.observed FROM current_signal c JOIN signals s ON s.id=c.active WHERE c.observed<=?',
    updated,
  )) {
    const price = markets.find((m) => m.symbol === row.symbol)?.price
    if (!Number.isFinite(price) || price <= 0) continue
    const signal = JSON.parse(row.body)
    const plan = strategies.find((s) => s.id === signal.setupId)
    const d = signal.side === 'Long' ? 1 : -1
    const status =
      now >= signal.expires
        ? 'Expired'
        : (price - signal.target) * d >= 0
          ? 'Target'
          : (price - signal.stop) * d <= 0
            ? 'Stopped'
            : plan && (plan.status !== 'Triggered' || plan.side !== signal.side)
              ? 'Ended'
              : ''
    if (status) {
      Object.assign(signal, { ended: now, exit: price, status })
      db.exec(
        'UPDATE signals SET ended=?,body=? WHERE id=? AND ended=0',
        now,
        JSON.stringify(signal),
        signal.id,
      )
    }
    if (status || row.observed !== updated)
      db.exec(
        'UPDATE current_signal SET active=?,observed=? WHERE setup=?',
        status ? '' : signal.id,
        updated,
        signal.setupId,
      )
  }
}
// A trigger keeps its identity until the condition clears, reverses or the original plan ends.
// Even after a stop or target, a continuous condition cannot keep minting fresh signals.
export function evaluate(db, data, now = Date.now()) {
  const { market, strategies, stale } = data
  const { symbol, price } = market
  if (stale || !Number.isFinite(price) || price <= 0) return strategies.map(inactive)
  settleReferences(db, [market], data.updated, now, strategies)
  return strategies.map((s) => {
    const prev = db.one('SELECT * FROM current_signal WHERE setup=?', s.id)
    if (prev && prev.observed > data.updated) return inactive(s)
    const side = s.status === 'Triggered' ? s.side : ''
    let signal = prev?.active
      ? JSON.parse(db.one('SELECT body FROM signals WHERE id=?', prev.active).body)
      : null
    if (side && prev?.side !== side) {
      signal = {
        id: randomBytes(12).toString('hex'),
        setupId: s.id,
        symbol,
        name: s.name,
        side,
        entry: s.entry,
        stop: s.stop,
        target: s.target,
        started: now,
        expires: now + 12 * H,
        ended: 0,
        exit: 0,
        status: 'Active',
        ta: s.ta,
      }
      db.exec(
        'INSERT INTO signals VALUES(?,?,?,?,?,?)',
        signal.id,
        symbol,
        s.id,
        now,
        0,
        JSON.stringify(signal),
      )
    }
    if (!prev || prev.active !== (signal?.id || '') || prev.side !== side || prev.observed !== data.updated)
      db.exec(
        'INSERT OR REPLACE INTO current_signal VALUES(?,?,?,?)',
        s.id,
        side,
        signal?.id || '',
        data.updated,
      )
    const setup = signal
      ? {
          ...s,
          signalId: signal.id,
          started: signal.started,
          expires: signal.expires,
          conviction: conviction(db, signal, now),
        }
      : inactive(s)
    if (db.one('SELECT 1 FROM watching WHERE target=?', s.id)) db.observe(setup, symbol)
    return setup
  })
}
export function rank(items, watching) {
  return items
    .slice()
    .sort(
      (a, b) =>
        Number(watching.has(b.setup.id)) - Number(watching.has(a.setup.id)) ||
        b.setup.started - a.setup.started ||
        a.setup.id.localeCompare(b.setup.id),
    )
    .map((item, i) => ({ ...item, rank: i + 1 }))
}
// Deduplicate concurrent scans. Return partial coverage while slow upstream requests finish.
export function scanner(feed, db, symbols, timeout = 9000) {
  let current = null
  function start() {
    const queue = symbols.slice(),
      rooms = []
    async function worker() {
      while (queue.length) {
        const symbol = queue.shift()
        try {
          const room = await feed.room(symbol, '1M')
          if (!room.stale) rooms.push(room)
        } catch {
          /* Failed symbols are excluded and coverage is displayed. */
        }
      }
    }
    const job = { rooms, done: Promise.all(Array.from({ length: 4 }, worker)) }
    current = job
    job.done.finally(() => {
      current = null
    })
    return job
  }
  return async (viewer) => {
    const { rooms, done } = current || start()
    let timer
    await Promise.race([
      done,
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeout)
      }),
    ])
    clearTimeout(timer)
    const watching = new Set(
      db.all('SELECT target FROM watching WHERE uid=?', viewer?.id || '').map((r) => r.target),
    )
    const items = []
    let scanned = 0,
      updated = Date.now()
    for (const room of rooms) {
      if (Date.now() - room.updated > 150000 || Date.now() - room.market.updated > 360000) continue
      const plans = guidePlans(feed, room, db.evaluate(room))
      if (!plans.length) continue
      scanned++
      updated = Math.min(updated, room.updated)
      for (const setup of plans) {
        if (!setup.signalId) continue
        items.push({
          symbol: room.market.symbol,
          price: room.market.price,
          setup: { ...setup, comments: [], reactions: [] },
        })
      }
    }
    return { items: rank(items, watching), scanned, total: symbols.length, updated }
  }
}
export function reputation(positions, posts) {
  const now = Date.now()
  const confirmed = (p) => !p.closed && (p.mode === 'paper' || Math.abs(now - p.verifiedAt) <= verifyWindow)
  function record(mode) {
    const shared = positions.filter((p) => p.mode === mode)
    const closed = shared.filter((p) => p.closed),
      wins = closed.filter((p) => p.pnl > 0).length
    return {
      closed: closed.length,
      open: shared.filter(confirmed).length,
      wins,
      winRate: closed.length ? (100 * wins) / closed.length : 0,
      netPnl: closed.reduce((v, p) => v + p.pnl, 0),
    }
  }
  const linked = new Map(positions.map((p) => [p.id, p]))
  let completedTheses = 0,
    openTheses = 0
  for (const post of posts) {
    const p = linked.get(post.link)
    if (p) {
      if (confirmed(p)) openTheses++
      else if (p.closed && post.ts <= p.closed) completedTheses++
    }
  }
  return { paper: record('paper'), phoenix: record('phoenix'), completedTheses, openTheses }
}
