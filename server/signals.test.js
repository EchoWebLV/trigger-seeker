import test from 'node:test'
import assert from 'node:assert/strict'
import { Social, requirePlan } from './social.js'
import { normalizeOrder, syncWallet } from './phoenix.js'
import { scorecard, backtest, strategies } from './analysis.js'
import { history, rank, scanner } from './signals.js'
const store = () => new Social(':memory:')
const now = Date.now()
const base = {
  id: 'SOL-breakout',
  name: 'Breakout',
  entry: 50,
  limit: 49.9,
  target: 54,
  stop: 48,
  status: 'Triggered',
  side: 'Long',
  ta: 'example',
}
const room = (plan = {}, price = 50, updated = now) => ({
  market: { symbol: 'SOL', price, updated },
  markets: [{ price, updated, symbol: 'SOL' }],
  strategies: [{ ...base, ...plan }],
  updated,
})
const ticket = (s) => ({
  symbol: 'SOL',
  side: s.side,
  usd: 100,
  setupId: s.id,
  signalId: s.signalId,
  originalEntry: s.entry,
  originalStop: s.stop,
  originalTarget: s.target,
  stop: s.stop,
  target: s.target,
})

test('one observation cycle retains original levels, ends once and rearms only on a fresh trigger', () => {
  const db = store(),
    user = db.issue().user
  db.write('watch', user, { thread: base.id })
  db.evaluate({ ...room(), stale: true })
  assert.deepEqual(history(db, 'SOL'), [])
  db.evaluate(room({ status: 'Watching' }))
  const first = db.evaluate(room())[0]
  assert.ok(first.signalId)
  assert.equal(db.evaluate(room({ entry: 51, stop: 49, target: 55 }, 51))[0].signalId, first.signalId)
  assert.equal(history(db, 'SOL')[0].entry, 50)
  assert.equal(db.evaluate(room({}, 54))[0].signalId, '')
  db.evaluate(room({}, 52))
  assert.equal(history(db, 'SOL').length, 1)
  assert.equal(history(db, 'SOL')[0].status, 'Target')
  assert.equal(history(db, 'SOL')[0].exit, 54)
  db.evaluate(room({ status: 'Watching' }))
  const next = db.evaluate(room())[0]
  const opposite = db.evaluate(room({ side: 'Short', target: 46, stop: 52 }))[0]
  assert.notEqual(first.signalId, next.signalId)
  assert.notEqual(next.signalId, opposite.signalId)
  assert.equal(db.all('SELECT * FROM alert_signal').length, 3)
  assert.ok(db.one('SELECT * FROM alert_signal WHERE signalId=?', opposite.signalId))
  db.evaluate(room({ side: 'Short', target: 46, stop: 52 }), opposite.expires + 1)
  assert.ok(history(db, 'SOL').some((s) => s.id === opposite.signalId && s.status === 'Expired'))
  assert.equal(db.evaluate(room({}, 50, now - 1))[0].signalId, '')
})
test('fresh spot exits and expiry survive a gap in hourly history without rearming', async () => {
  const h = 3600000
  const missing = Array.from({ length: 24 }, (_, i) => [i * h, 100 + i, 100]).filter((_, i) => i !== 10)
  const gap = (price, updated) => ({
    ...room({}, price, updated),
    strategies: strategies('SOL', missing, price, 24 * h),
  })
  for (const [price, status] of [
    [55, 'Target'],
    [47, 'Stopped'],
    [50, 'Expired'],
  ]) {
    const db = store()
    const first = db.evaluate(room(), now)[0]
    const at = status === 'Expired' ? first.expires : now + 10
    const observation = gap(price, at)
    assert.deepEqual(observation.strategies, [])
    db.evaluate(gap(47, now - 1), now)
    db.evaluate({ ...gap(47, now), stale: true }, now)
    db.evaluate(gap(51, now + 1), now + 1)
    assert.equal(history(db, 'SOL')[0].status, 'Active')
    if (status === 'Stopped') {
      const scan = scanner({ room: async () => observation }, db, ['SOL'])
      assert.equal((await scan()).scanned, 0)
    } else db.evaluate(observation, at)
    const [exit] = history(db, 'SOL')
    assert.equal(exit.id, first.signalId)
    assert.equal(exit.status, status)
    assert.equal(exit.exit, price)
    assert.equal(db.evaluate(room({}, 50, at + 1), at + 1)[0].signalId, '')
    assert.deepEqual(history(db, 'SOL'), [exit])
  }
})
test('a fresh spot snapshot settles active references even when chart loading fails', () => {
  const db = store()
  db.evaluate(room(), now)
  db.settleSpot(room({}, 55, now - 360001).markets, now, now)
  assert.equal(history(db, 'SOL')[0].status, 'Active')
  db.settleSpot(room({}, 55, now + 1).markets, now + 1, now + 1)
  assert.equal(history(db, 'SOL')[0].status, 'Target')
  assert.equal(db.evaluate(room({}, 51, now + 2), now + 2)[0].signalId, '')
})
test('risk and custom levels validated against fresh signal, counts distinct open participants and linked outcomes', () => {
  const db = store(),
    a = db.issue().user,
    b = db.issue().user
  const data = room(),
    plan = db.evaluate(data)[0],
    body = { ...ticket(plan), stop: 49, target: 55, riskUsd: 2 }
  const open = (fields = {}, who = a) => db.write('paper', who, { ...body, ...fields }, data.markets, [plan])
  for (const change of [
    { signalId: 'old' },
    { originalEntry: 51 },
    { side: 'Short' },
    { originalTarget: 51 },
    { originalStop: 47 },
    { stop: -1 },
    { target: 40 },
    { stop: NaN },
    { riskUsd: 1.99 },
    { usd: 110 },
    { riskUsd: 0 },
  ]) {
    assert.throws(() => open(change))
  }
  assert.ok(requirePlan(body, [plan], 49.9, true))
  assert.throws(() => requirePlan(body, [plan], 51, true))
  const { id } = open()
  open()
  open({}, b)
  const totals = () => db.room(data, a).strategies[0].conviction
  assert.deepEqual(totals(), { paper: 2, phoenix: 0 })
  db.write('post', a, { ...body, positionId: id, text: 'Waiting for the break' })
  assert.equal(db.profile(a.id, b, data.markets).reputation.openTheses, 1)
  db.settlePaper(room({}, 54).markets)
  assert.equal(totals().paper, 2)
  db.settlePaper(room({}, 55).markets)
  assert.equal(totals().paper, 0)
  const result = db.profile(a.id, b, data.markets)
  assert.equal(result.positions[0].custom, true)
  assert.equal(result.reputation.completedTheses, 1)
  assert.deepEqual(result.reputation.paper, { closed: 2, wins: 2, open: 0, netPnl: 20, winRate: 100 })
  assert.equal(result.reputation.phoenix.closed, 0)
  assert.throws(() => db.write('post', a, { ...body, positionId: id, text: 'Claim win' }))
  assert.equal(history(db, 'SOL')[0].stop, 48)
})
test('Phoenix association requires same wallet, fresh verification, same side and time. Sync preserves it.', async () => {
  const db = store(),
    a = db.issue('trader').user,
    b = db.issue('other').user
  const data = room(),
    plan = db.evaluate(data, now - 100)[0]
  const raw = {
    positionId: '1',
    userPubkey: a.address,
    marketSymbol: 'SOL',
    entrySize: '2',
    avgEntryPrice: '50',
    netPnl: '0',
    exitSize: '0',
    openedAt: new Date(now).toISOString(),
    side: 'long',
    status: 'open',
    complete: true,
  }
  const px = {
    getUserPositions: async () => ({ data: [raw] }),
    getUserPosition: async () => raw,
    getUserPositionEvents: async () => ({ data: [] }),
  }
  const client = { api: { positions: () => px } },
    verified = new Set()
  await syncWallet(client, db, a, 'SOL', { verified })
  const [positionId] = verified
  const body = { positionId, ...ticket(plan) }
  assert.throws(() => db.link(b, body, [plan], verified))
  assert.throws(() => db.link(a, body, [plan], new Set()))
  assert.throws(() => db.link(a, body, [{ ...plan, started: now + 1 }], verified))
  assert.throws(() => db.link(a, body, [{ ...plan, side: 'Short' }], verified))
  db.link(a, body, [plan], verified)
  for (const delta of [
    { positionId: 'unrelated' },
    { complete: false },
    { side: 'short' },
    { entrySize: 'bad' },
  ]) {
    const ids = new Set()
    const invalid = {
      api: { positions: () => ({ ...px, getUserPosition: async () => ({ ...raw, ...delta }) }) },
    }
    assert.equal((await syncWallet(invalid, db, a, 'SOL', { refresh: true, verified: ids })).count, 0)
    assert.equal(ids.size, 0)
    assert.equal(db.positions('uid', a.id, []).length, 1)
  }
  assert.throws(() => db.link(a, body, [plan], verified))
  await syncWallet(client, db, a, 'SOL', { refresh: true })
  assert.deepEqual(db.room(data, b).strategies[0].conviction, { phoenix: 1, paper: 0 })
  assert.equal(db.evaluate(data, Date.now() + 181000)[0].conviction.phoenix, 0)
  Object.assign(raw, {
    status: 'closed',
    closedAt: new Date().toISOString(),
    avgExitPrice: '51',
    exitSize: '2',
    netPnl: '1.9',
    peakSize: '2',
  })
  await syncWallet(client, db, a, 'SOL', { refresh: true })
  assert.equal(db.room(data, b).strategies[0].conviction.phoenix, 0)
  assert.equal(db.profile(a.id, b, []).reputation.phoenix.netPnl, 1.9)
  assert.equal(db.positions('uid', a.id, [])[0].signalId, plan.signalId)
})
test('risk after tick rounding cannot exceed budget', () => {
  const m = { tickSize: 100, baseLotsDecimals: 2, takerFee: 0.00035 }
  const order = { side: 'Short', entry: 49.991, stop: 50.996, target: 47, usd: 100 }
  assert.throws(() => normalizeOrder({ ...order, riskUsd: 1.99 }, m, 49), /risk budget/)
  assert.equal(normalizeOrder({ ...order, riskUsd: 2 }, m, 49).size, 2)
})
test('rank follows user watches then recency. Scanner excludes stale rooms and deduplicates concurrent scans.', async () => {
  const sample = [1, 3, 2].map((n) => ({ setup: { id: String(n), started: n } }))
  assert.deepEqual(
    rank(sample, new Set(['1'])).map((s) => s.setup.id),
    ['1', '3', '2'],
  )
  const db = store()
  let calls = 0
  const scan = scanner(
    {
      room: async (symbol) => {
        calls++
        return { ...room(), stale: symbol !== 'SOL' }
      },
    },
    db,
    ['BTC', 'SOL'],
  )
  const [a, b] = await Promise.all([scan(), scan()])
  assert.equal(calls, 2)
  assert.equal(a.scanned, 1)
  assert.equal(a.total, 2)
  assert.equal(a.items[0].symbol, 'SOL')
  assert.equal(a.items[0].rank, 1)
  assert.equal(b.items[0].setup.signalId, a.items[0].setup.signalId)
})
test('scorecard includes losses and compounds drawdown. A continuous trigger is never counted repeatedly.', () => {
  const s = scorecard([10, -10, -20, 1].map((net) => ({ net })))
  assert.equal(s.losses, 2)
  assert.equal(s.winRate, 50)
  assert.equal(s.mean, -4.75)
  assert.ok(Math.abs(s.drawdown - 28) < 1e-8)
  assert.equal(scorecard([]).trades, 0)
  assert.equal(scorecard([]).losses, 0)
  const withFlat = scorecard([{ net: -1 }, { net: 0 }, { net: 0 }, { net: 1 }])
  assert.equal(withFlat.losses, 1)
  assert.equal(withFlat.winRate, 25)
  const xs = Array.from({ length: 80 }, (_, i) => [i * 3600000, 100 + i, 100 * 1.01 ** i])
  const report = backtest('SOL', xs)['SOL-breakout']
  assert.equal(report.score.trades, 1)
  assert.equal(report.trades[0].ts, 24 * 3600000)
  assert.equal(backtest('SOL', xs.slice(0, 36))['SOL-breakout'].score.trades, 0)
})
