import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import bs58 from 'bs58'
import { Social } from './social.js'
import { replay, strategies } from './markets.js'
import { normalizeOrder, syncWallet } from './phoenix.js'
import { thesisAttachments } from '../desktop/model.ts'

const store = () => new Social(':memory:')
const quote = (price = 60) => [{ price, updated: Date.now(), symbol: 'SOL', mark: price }]
const paper = { symbol: 'SOL', side: 'Long', usd: 120 }

test('wallet session requires a fresh valid signature and cannot be replayed', () => {
  const s = store()
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const address = bs58.encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
  const { message } = s.challenge({ address })
  const payload = {
    message,
    address,
    signature: sign(null, Buffer.from(message), privateKey).toString('base64'),
  }
  assert.throws(() => s.login({ ...payload, message: 'Sign this instead' }))
  const session = s.login(payload)
  assert.equal(s.session(session.token).address, address)
  assert.throws(() => s.login(payload))
  const bad = s.challenge({ address })
  assert.throws(() => s.login({ ...payload, message: bad.message }), /signature/)
  assert.equal(s.session('none'), null)
})

test('public paper ledger keeps ownership, timestamp, PnL and thesis links', () => {
  const s = store(),
    a = s.issue().user,
    b = s.issue().user
  const { id } = s.write('paper', a, paper, quote())
  assert.throws(() => s.write('close', b, { id }, quote(1)))
  assert.throws(() => s.write('post', b, { ...paper, text: 'Claim', positionId: id }))
  s.write('post', a, { ...paper, text: 'If SOL crosses the range', positionId: id })
  const before = s.profile(a.id, b, quote(62))
  assert.equal(before.posts[0].positionId, id)
  assert.equal(before.positions[0].pnl, 4)
  assert.equal(before.positions[0].mode, 'paper')
  s.write('close', a, { id }, quote(57))
  assert.throws(() => s.write('close', a, { id }, quote()))
  const done = s.profile(a.id, b, quote(100)).positions[0]
  assert.equal(done.pnl, -6)
  assert.equal(done.events.length, 2)
  assert.equal(done.status, 'Closed')
})

test('desktop flags a missing or closed draft attachment until the author removes or replaces it', () => {
  const first = { id: 'one', side: 'Long', closed: 0 }
  const another = { ...first, id: 'two' }
  const closed = { ...first, closed: Date.now() }
  assert.equal(thesisAttachments([first], 'Long', first.id).expired, false)
  assert.equal(thesisAttachments([], 'Long', first.id).expired, true)
  assert.equal(thesisAttachments([closed], 'Long', first.id).expired, true)
  assert.deepEqual(thesisAttachments([closed, another], 'Long', first.id), {
    available: [another],
    expired: true,
  })
  assert.equal(thesisAttachments([closed, another], 'Long', another.id).expired, false)
  assert.equal(thesisAttachments([closed], 'Long', '').expired, false)
  assert.equal(thesisAttachments([first], 'Short', first.id).expired, true)
})

test('short, stale and invalid orders', () => {
  const s = store(),
    a = s.issue().user
  s.write('paper', a, { ...paper, side: 'Short' }, quote())
  assert.equal(s.profile(a.id, a, quote(55)).positions[0].pnl, 10)
  assert.throws(() => s.write('paper', a, { ...paper, usd: -1 }, quote()))
  assert.throws(() => s.write('paper', a, paper, [{ ...quote()[0], updated: 0 }]), /Fresh/)
})

test('two sessions can follow, comment and toggle reactions independently', () => {
  const s = store(),
    a = s.issue().user,
    b = s.issue().user
  s.write('follow', b, { userId: a.id })
  const { id } = s.write('post', a, { ...paper, text: 'Check the spot range' })
  assert.equal(s.profile(a.id, b, quote()).followers, 1)
  assert.equal(s.one('select count(*) n from alerts where uid=?', b.id).n, 1)
  for (const thread of [id, 'SOL-pullback']) {
    s.write('comment', b, { thread, text: 'Is there enough volume?' })
    for (const user of [a, b]) s.write('react', user, { thread, emoji: '🔥' })
    assert.equal(s.thread(thread, a.id).reactions[0].count, 2)
    s.write('react', b, { thread, emoji: '🔥' })
    assert.equal(s.thread(thread, b.id).reactions[0].mine, false)
    assert.equal(s.thread(thread, a.id).comments[0].author.id, b.id)
  }
  assert.throws(() => s.write('comment', a, { thread: 'orphan', text: 'Hi' }))
  s.write('watch', a, { thread: 'SOL-breakout' })
  assert.equal(s.one('SELECT target FROM watching WHERE uid=?', a.id).target, 'SOL-breakout')
  s.write('watch', a, { thread: 'SOL-breakout' })
  assert.equal(s.one('SELECT COUNT(*) n FROM watching').n, 0)
})
test('strategy levels use only prior hourly observations and the marked signal', () => {
  const h = 3600000,
    series = Array.from({ length: 96 }, (_, i) => [i * h, 100 + i, i % 20 === 4 ? 130 : 100])
  const levels = strategies('SOL', series, 124, 24 * h, 0, 130)
  assert.equal(levels.length, 4)
  assert.equal(levels[0].entry, 124)
  assert.equal(levels[0].status, 'Triggered')
  assert.equal(levels[2].side, 'Short')
  assert.equal(strategies('SOL', [], 0).length, 0)
  const trades = replay('SOL', series, 'SOL-breakout')
  assert.ok(trades.length > 1)
  assert.ok(trades[0].net > 0)
  assert.ok(trades[0].net < (trades[0].exit / trades[0].px - 1) * 100)
  assert.ok(trades.slice(1).every((t, i) => t.ts >= trades[i].end))
})
test('Phoenix rounds lots down, rejects crossing and reversed targets', () => {
  const market = { tickSize: 100, baseLotsDecimals: 2, takerFee: 0.00035 }
  const b = { ...paper, entry: 53.218, stop: 51, target: 57, usd: 200 }
  const p = normalizeOrder(b, market, 54)
  assert.equal(p.entry, 53.21)
  assert.equal(p.size, 3.75)
  assert.ok(p.usd <= 200)
  assert.throws(() => normalizeOrder(b, market, 50))
  assert.throws(() => normalizeOrder({ ...b, target: 49 }, market, 54))
  assert.equal(normalizeOrder({ ...b, side: 'Short', target: 51, stop: 57 }, market, 52).entry, 53.22)
})
test('Phoenix verification imports only signed-in positions and refreshes closed state', async () => {
  const s = store(),
    a = s.issue('example-authority').user
  const record = {
    positionId: 'mock',
    userPubkey: a.address,
    marketSymbol: 'SOL',
    entrySize: '2',
    avgEntryPrice: '60',
    netPnl: '-0.1',
    exitSize: '0',
    openedAt: new Date().toISOString(),
    side: 'long',
    status: 'open',
    complete: true,
  }
  const px = {
    async getUserPositions() {
      return { data: [record, { ...record, userPubkey: 'not-ours', positionId: 'other' }] }
    },
    async getUserPositionEvents() {
      return { data: [] }
    },
    async getUserPosition() {
      return {
        ...record,
        status: 'closed',
        closedAt: new Date().toISOString(),
        exitSize: '2',
        avgExitPrice: '62',
        netPnl: '3.8',
        peakSize: '2',
      }
    },
  }
  const client = { api: { positions: () => px } }
  await assert.rejects(syncWallet(client, s, s.issue().user, 'SOL'), /wallet/)
  assert.equal((await syncWallet(client, s, a, 'SOL')).count, 1)
  const pos = s.positions('symbol', 'SOL', quote(65))
  assert.equal(pos[0].pnl, 9.9)
  assert.throws(() => s.write('close', a, { id: pos[0].id }, quote()))
  const follower = s.issue().user
  s.write('follow', follower, { userId: a.id })
  await Promise.all([
    syncWallet(client, s, a, 'SOL', { refresh: true }),
    syncWallet(client, s, a, 'SOL', { refresh: true }),
  ])
  const alerts = s.inbox(follower.id, 0)
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].positionId, pos[0].id)
  assert.equal(alerts[0].authorId, a.id)
  assert.match(alerts[0].text, /Phoenix SOL long/)
  const closed = s.positions('symbol', 'SOL', quote(100))
  assert.equal(closed.length, 1)
  assert.equal(closed[0].status, 'Closed')
  assert.equal(closed[0].pnl, 3.8)
})
test('a Phoenix thesis requires a new successful check of the selected shared position', async () => {
  const s = store()
  const { user } = s.issue('example-authority')
  const raw = {
    positionId: 'chosen',
    userPubkey: user.address,
    marketSymbol: 'SOL',
    entrySize: '2',
    avgEntryPrice: '60',
    netPnl: '0',
    exitSize: '0',
    openedAt: new Date(Date.now() - 60000).toISOString(),
    side: 'long',
    status: 'open',
    complete: true,
  }
  let lists = 0
  let result = raw
  const px = {
    async getUserPositions() {
      lists++
      return { data: [raw, { ...raw, positionId: 'other' }] }
    },
    async getUserPosition(address, id) {
      assert.equal(address, user.address)
      assert.equal(id, raw.positionId)
      return result
    },
    async getUserPositionEvents() {
      return { data: [] }
    },
  }
  const client = { api: { positions: () => px } }
  await syncWallet(client, s, user, 'SOL')
  const chosen = s.positions('uid', user.id, []).find((p) => p.origin === 'chosen')
  const body = { ...paper, text: 'Watching SOL', positionId: chosen.id }
  const publish = async () => {
    const verified = new Set()
    await syncWallet(client, s, user, 'SOL', { refresh: true, positionId: chosen.id, verified })
    return s.post(user, body, verified)
  }
  assert.throws(() => s.write('post', user, body), /verify/)
  assert.throws(() => s.attachment(s.issue('other').user, body))
  assert.throws(() => s.attachment(user, { ...body, side: 'Short' }))
  assert.throws(() => s.attachment(user, { ...body, symbol: 'BTC' }))
  s.savePosition(user.id, { ...chosen, verifiedAt: Date.now() - 180001 })
  assert.throws(() => s.post(user, body, new Set([chosen.id])), /verify/)
  for (result of [
    null,
    { ...raw, complete: false },
    { ...raw, userPubkey: 'other' },
    { ...raw, positionId: 'other' },
  ]) {
    await assert.rejects(publish(), /verify/)
  }
  result = raw
  const { id } = await publish()
  assert.equal(s.profile(user.id, user, []).reputation.openTheses, 1)
  result = {
    ...raw,
    status: 'closed',
    closedAt: new Date().toISOString(),
    exitSize: '2',
    avgExitPrice: '62',
    peakSize: '2',
  }
  await assert.rejects(publish(), /open matching/)
  assert.equal(lists, 1)
  assert.equal(s.profile(user.id, user, []).reputation.completedTheses, 1)
  s.exec('UPDATE posts SET ts=? WHERE id=?', Date.parse(result.closedAt) + 1, id)
  s.write('comment', user, { thread: id, text: 'Historical discussion' })
  const profile = s.profile(user.id, user, [])
  assert.equal(profile.reputation.completedTheses, 0)
  assert.equal(profile.reputation.openTheses, 0)
  assert.equal(profile.posts.length, 1)
  assert.equal(profile.posts[0].comments[0].text, 'Historical discussion')
})
test('signing out keeps the other device signed in', () => {
  const s = store(),
    first = s.issue('a'),
    second = s.issue('a')
  s.logout(first.token)
  assert.equal(s.session(first.token), null)
  assert.equal(s.session(second.token).id, first.user.id)
})
test('signal alerts fire once per change and skip stale state after unwatch', () => {
  const s = store(),
    a = s.issue().user,
    b = s.issue().user
  const setup = { id: 'SOL-breakout', name: 'Breakout' }
  const watch = { thread: setup.id }
  const tick = (status) => s.observe({ ...setup, status }, 'SOL')
  s.write('watch', a, watch)
  tick('Watching')
  tick('Triggered')
  tick('Triggered')
  assert.equal(s.all('SELECT uid FROM alerts WHERE uid=?', a.id).length, 1)
  assert.equal(s.all('SELECT uid FROM alerts WHERE uid=?', b.id).length, 0)
  tick('Watching')
  s.write('watch', a, watch)
  s.write('watch', b, watch)
  tick('Triggered')
  assert.equal(s.all('SELECT uid FROM alerts').length, 1)
})
test('changes in size after partial exits use combined cash flows for open PnL', async () => {
  const s = store(),
    a = s.issue('example-authority').user
  // Buy two at 50, reduce one at 60, buy another at 65. At 70, value is 140+60-165-0.25.
  const open = {
    positionId: 'mock',
    userPubkey: a.address,
    marketSymbol: 'SOL',
    entrySize: '3',
    avgEntryPrice: '55',
    netPnl: '9.75',
    realizedPnl: '10',
    exitSize: '1',
    avgExitPrice: '60',
    openedAt: new Date().toISOString(),
    side: 'long',
    status: 'open',
    complete: true,
  }
  const px = {
    async getUserPositions() {
      return { data: [open] }
    },
    async getUserPositionEvents() {
      return { data: [] }
    },
  }
  await syncWallet({ api: { positions: () => px } }, s, a, 'SOL')
  assert.equal(s.positions('symbol', 'SOL', quote(70))[0].pnl, 34.75)
})
test('CoinGecko observations select one, two or three distinct actionable plans and respect flat data', () => {
  const h = 3600000,
    at = 24 * h
  const cases = [
    [
      101, 102, 102, 103, 103, 104, 104, 104, 104, 106, 106, 105, 106, 107, 106, 108, 109, 109, 108, 107, 107,
      106, 108, 108, 109,
    ],
    [
      100, 102, 103, 102, 103, 103, 106, 105, 105, 105, 105, 107, 108, 107, 107, 107, 106, 107, 106, 108, 107,
      108, 108, 106, 107,
    ],
    [
      100, 101.5, 102.7, 103.3, 104.4, 105.2, 107, 107.5, 108.5, 109.3, 110.1, 110.8, 110.9, 110.5, 110.2,
      110.2, 110.2, 110.3, 110.1, 110.8, 110.5, 110.8, 110.7, 110.1, 111.1,
    ],
  ]
  cases.forEach((xs, n) => {
    const points = xs.map((x, i) => [i * h, x, 100])
    const price = xs.at(-1),
      mark = price * 0.9999
    const plans = strategies('SOL', points, price, at, mark, 108)
    const active = plans.filter((s) => s.status === 'Triggered')
    assert.equal(active.length, n + 1)
    assert.equal(new Set(active.map((s) => s.side)).size, 1)
    assert.deepEqual(
      plans,
      strategies(
        'SOL',
        points.slice(0, -1).concat([
          [at, 0.01, 2],
          [at + h, 999, 1],
        ]),
        price,
        at,
        mark,
        108,
      ),
    )
    for (const p of active) {
      const d = p.side === 'Long' ? 1 : -1
      assert.equal(p.indicators.volumeRatio, 1.08)
      assert.ok(p.ta.length > 12)
      assert.equal(p.entry, price)
      assert.ok((p.entry - p.stop) * d > 0 && (p.target - p.entry) * d > 0)
      assert.ok((p.limit - mark) * d <= 0)
      assert.ok(Math.abs((p.target - p.entry) / (p.entry - p.stop) - 2) < 0.0001)
    }
    assert.ok(strategies('SOL', points, price, at, mark).every((s) => s.status === 'Watching'))
    assert.ok(
      strategies(
        'SOL',
        points.map(([t]) => [t, 110, 100]),
        110,
        at,
        110,
        200,
      ).every((s) => s.status === 'Watching'),
    )
    assert.deepEqual(strategies('SOL', points.slice(1), price, at, mark, 108), [])
  })
})
test('a selected paper plan validates current levels and settles on the first sampled TP or SL, including gaps', () => {
  for (const side of ['Long', 'Short'])
    for (const result of ['Take profit', 'Stop loss']) {
      const s = store(),
        a = s.issue().user,
        d = side === 'Long' ? 1 : -1
      const plan = {
        id: 'SOL-momentum',
        name: 'Momentum',
        status: 'Triggered',
        signalId: 'signal',
        expires: Date.now() + 10000,
        entry: 60,
        side,
        stop: 60 - d,
        target: 60 + d * 2,
      }
      const ticket = {
        ...paper,
        side,
        setupId: plan.id,
        signalId: 'signal',
        originalEntry: 60,
        originalStop: plan.stop,
        originalTarget: plan.target,
        stop: plan.stop,
        target: plan.target,
      }
      const order = (fields, plans = [plan]) =>
        s.write('paper', a, { ...ticket, ...fields }, quote(60), plans)
      assert.throws(() => order({ originalStop: plan.stop + 0.1 }), /setup changed/)
      assert.throws(() => order({ setupId: 'BTC-momentum' }), /setup changed/)
      assert.throws(() => order({}, [{ ...plan, status: 'Watching' }]), /setup changed/)
      const { id } = order({})
      const manual = s.write('paper', a, paper, quote())
      assert.equal(s.monitored().length, 1)
      s.settlePaper(quote(60.2))
      s.settlePaper([{ ...quote(65)[0], updated: Date.now() - 400000 }])
      assert.equal(s.monitored().length, 1)
      const exit = result === 'Take profit' ? 60 + 2.2 * d : 60 - 1.6 * d
      s.settlePaper(quote(exit))
      s.settlePaper(quote(65))
      const pos = s.positions('symbol', 'SOL', quote(65))
      const closed = pos.find((p) => p.id === id)
      assert.equal(s.monitored().length, 0)
      assert.equal(closed.closeReason, result)
      assert.equal(closed.mark, exit)
      assert.equal(closed.pnl, (exit - 60) * d * 2)
      assert.equal(pos.find((p) => p.id === manual.id).closed, 0)
      assert.equal(s.all('SELECT * FROM alerts').length, 1)
    }
})

test('exit alerts identify the exact closed paper trade and preserve the follower’s separate trade', () => {
  const s = store(),
    a = s.issue().user,
    b = s.issue().user,
    c = s.issue().user
  const trade = s.write('paper', a, paper, quote())
  const mine = s.write('paper', b, paper, quote())
  s.write('post', a, { ...paper, text: 'My thesis', positionId: trade.id })
  s.write('follow', b, { userId: a.id })
  s.write('close', a, trade, quote(59))
  const [alert] = s.inbox(b.id, 0)
  assert.match(alert.text, /simulated/i)
  assert.equal(alert.positionId, trade.id)
  assert.equal(alert.authorId, a.id)
  assert.equal(s.profile(alert.authorId, b, quote()).posts[0].positionId, alert.positionId)
  assert.equal(s.profile(b.id, b, quote()).positions.find((p) => p.id === mine.id).closed, 0)
  assert.deepEqual(s.inbox(c.id, 0), [])
  assert.deepEqual(s.inbox(b.id, alert.time), [])
  assert.throws(() => s.write('close', a, trade, quote(59)))
  assert.equal(s.inbox(b.id, 0).length, 1)
})

test('profile preserves the earliest linked thesis even after the room feed has moved on', () => {
  const s = store(),
    owner = s.issue().user
  const p = s.write('paper', owner, paper, quote())
  const publish = (text) => s.write('post', owner, { ...paper, positionId: p.id, text })
  const original = publish('Original reason')
  s.exec('UPDATE posts SET ts=ts-1000 WHERE id=?', original.id)
  for (let i = 0; i < 151; i++) s.write('post', owner, { ...paper, text: 'Other ' + i })
  publish('Later update')
  s.write('close', owner, p, quote(59))
  const posts = s.profile(owner.id, owner, quote()).posts
  assert.equal(posts.filter((v) => v.id === original.id).length, 1)
  assert.equal(
    posts.filter((v) => v.positionId === p.id).sort((a, b) => a.created - b.created)[0].text,
    'Original reason',
  )
  assert.equal(s.posts('symbol', 'SOL', owner.id).length, 150)
})

test('desktop status distinguishes old Phoenix observations from confirmed open shares', async () => {
  const { syncDelayed } = await import('../desktop/model.ts')
  const share = { mode: 'phoenix', verifiedAt: 1000, closed: 0 }
  assert.equal(syncDelayed(share, 181000), false)
  assert.equal(syncDelayed(share, 181001), true)
  assert.equal(syncDelayed({ ...share, closed: 180000 }, 181001), false)
  assert.equal(syncDelayed({ ...share, mode: 'paper' }, 181001), false)
})

test('unverified Phoenix records are excluded from profile open counts and new thesis attachments', () => {
  const s = store(),
    owner = s.issue('test-trader').user
  const p = {
    id: 'delayed',
    mode: 'phoenix',
    verifiedAt: Date.now() - 190000,
    symbol: 'SOL',
    side: 'Long',
    status: 'Open',
    closed: 0,
    opened: 100,
    entry: 60,
    size: 1,
  }
  s.savePosition(owner.id, p)
  s.exec('INSERT INTO posts VALUES(?,?,?,?,?,?,?)', 'note', owner.id, 'SOL', 'Original', 'Long', p.id, 101)
  const { reputation: r } = s.profile(owner.id, owner, quote())
  assert.equal(r.phoenix.open, 0)
  assert.equal(r.phoenix.closed, 0)
  assert.equal(r.openTheses, 0)
  assert.equal(r.completedTheses, 0)
  assert.equal(thesisAttachments([p], 'Long', p.id).expired, true)
})

test('mobile can fetch a nonce before switching apps and sign only the canonical single-use wallet message', () => {
  const s = store()
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const address = bs58.encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
  const { nonce } = s.nonce()
  assert.match(nonce, /^[a-f0-9]{48}$/)
  const payload = (value = nonce, account = address, suffix = '') => {
    const message =
      'Sign in to Trigger\nWallet: ' +
      account +
      '\nNonce: ' +
      value +
      '\nThis verifies your wallet. No transaction or transfer.' +
      suffix
    return { address, message, signature: sign(null, Buffer.from(message), privateKey).toString('base64') }
  }
  assert.throws(() => s.login(payload(nonce, address, '\nMore')), /expired/)
  assert.throws(() => s.login(payload(nonce, 'other')), /expired/)
  assert.throws(() => s.login(payload('a'.repeat(48))), /expired/)
  const session = s.login(payload())
  assert.equal(s.session(session.token).address, address)
  assert.throws(() => s.login(payload()), /expired/)
  const bad = payload(s.nonce().nonce)
  assert.throws(() => s.login({ ...bad, signature: Buffer.alloc(64).toString('base64') }), /signature/)
  const expired = payload(s.nonce().nonce)
  s.exec('UPDATE challenges SET until=0')
  assert.throws(() => s.login(expired), /expired/)
})

test('Pings and legacy clients use the same account but cannot exchange wallet challenges', () => {
  const s = store()
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const address = bs58.encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
  function signed(brand, nonce) {
    const message = `Sign in to ${brand}\nWallet: ${address}\nNonce: ${nonce}\nThis verifies your wallet. No transaction or transfer.`
    return { address, message, signature: sign(null, Buffer.from(message), privateKey).toString('base64') }
  }
  let account
  for (const brand of ['Pings', 'Trigger']) {
    const options = brand === 'Pings' ? { brand } : {}
    const desktop = s.challenge({ address, ...options })
    const mobile = s.nonce(options)
    for (const nonce of [desktop.message.split('\n')[2].slice(7), mobile.nonce]) {
      assert.match(nonce, /^[0-9a-f]{48}$/)
      const payload = signed(brand, nonce)
      if (nonce !== mobile.nonce) assert.equal(desktop.message, payload.message)
      const swapped = signed(brand === 'Pings' ? 'Trigger' : 'Pings', nonce)
      assert.throws(() => s.login(swapped), /expired/)
      assert.throws(() => s.login(signed(brand + ' ', nonce)), /expired/)
      const { token } = s.login(payload)
      assert.equal(s.session(token).address, address)
      account ??= s.session(token).id
      assert.equal(s.session(token).id, account)
      assert.throws(() => s.login(payload), /expired/)
    }
  }
  for (const brand of ['Pings\nMore', 'pings', null, ['Pings']]) {
    assert.throws(() => s.challenge({ address, brand }))
    assert.throws(() => s.nonce({ brand }))
  }
})
