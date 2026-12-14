import test from 'node:test'
import assert from 'node:assert/strict'
import bs58 from 'bs58'
import { createCopySources } from './copy-sources.js'
import { program } from './phoenix.js'
import markets from '../desktop/phoenix-markets.json' with { type: 'json' }

const key = (n, length = 32) => bs58.encode(new Uint8Array(length).fill(n))
const signature = key(3, 64),
  trader = key(1),
  wallet = key(2)
const buyer = '0x' + 'b'.repeat(40),
  seller = '0x' + 'a'.repeat(40)
function setup() {
  const clock = { at: 1700000000000 }
  const px = {
    userPubkey: wallet,
    marketSymbol: 'SOL',
    status: 'open',
    complete: true,
    positionId: '1-1234-5678',
    traderPdaIndex: 0,
    openedAt: new Date(clock.at - 3600000).toISOString(),
    closedAt: null,
    side: 'short',
    entrySize: '23.75',
    exitSize: '3.25',
    avgEntryPrice: '55.25',
  }
  const tx = {
    transaction: {
      signatures: [signature],
      message: {
        instructions: [
          {
            programId: program,
            accounts: [
              program,
              key(4),
              key(5),
              key(6),
              trader,
              key(7),
              key(8),
              key(9),
              markets.SOL.marketPubkey,
            ],
          },
        ],
      },
    },
    meta: { err: null },
  }
  const state = {
    clock,
    tx,
    px,
    mark: 60,
    failure: null,
    rateLimit: false,
    historical: false,
    calls: [],
    hl: {
      time: clock.at,
      assetPositions: [{ position: { coin: 'SOL', szi: '-100', entryPx: '59.5', positionValue: '6000' } }],
    },
    recent: [
      { coin: 'SOL', sz: '123', px: '60', users: [buyer, seller] },
      { coin: 'SOL', sz: '12', px: '61', users: [buyer, seller] },
    ],
  }
  async function request(url, params) {
    const body = params.body && JSON.parse(params.body)
    const key = body?.type || body?.method || new URL(url).pathname
    state.calls.push(key)
    assert.equal(params.cache, 'no-store')
    assert.ok(params.signal instanceof AbortSignal)
    if (state.failure === key) throw Error('unreachable provider')
    if (state.rateLimit && body?.type === 'clearinghouseState')
      return Response.json({}, { status: 429, headers: { 'Retry-After': '12' } })
    if (key === 'recentTrades') return Response.json(state.recent)
    if (key === 'clearinghouseState')
      return Response.json(body.user === buyer ? state.hl : { time: clock.at, assetPositions: [] })
    if (key === 'getTransaction') {
      assert.equal(body.params[0], signature)
      return Response.json({ result: tx })
    }
    if (key === '/v1/trades/SOL/fills')
      return Response.json({
        data: Array(5).fill({
          instructionType: 'PlaceLimitOrder',
          quoteQty: '-510',
          marketSymbol: 'SOL',
          transactionSignature: signature,
        }),
      })
    if (key === '/v1/view/trader/' + trader)
      return Response.json({ traderKey: trader, traderPdaIndex: 0, authority: wallet })
    if (key === '/v1/market/SOL/stats/latest')
      return Response.json({
        symbol: 'SOL',
        timestamp_ms: String(clock.at - (state.historical ? 60000 : 5000)),
        mark_price: 62,
      })
    if (key === '/v1/users/' + wallet + '/positions') {
      assert.equal(new URL(url).searchParams.get('status'), 'open')
      return Response.json({ data: [px, { ...px, complete: false, positionId: 'unverified' }] })
    }
    if (key === '/v1/users/' + wallet + '/positions/1-1234-5678') return Response.json(px)
    throw Error('unexpected path')
  }
  const feed = {
    async list() {
      return { markets: [{ symbol: 'SOL', markTime: clock.at - 1000, mark: state.mark }] }
    },
  }
  const sources = createCopySources(feed, { request, now: () => clock.at })
  return { ...sources, state }
}

test('Copy sources rank verified open positions, resolve the Phoenix owner and share bounded discovery', async () => {
  const { scan, state } = setup()
  const [a, b] = await Promise.all([scan('SOL'), scan('SOL')])
  assert.equal(a, b)
  assert.equal(await scan('SOL'), a)
  assert.deepEqual(a.unavailable, [])
  assert.deepEqual(a.items, [
    {
      venue: 'Hyperliquid',
      symbol: 'SOL',
      wallet: buyer,
      side: 'Short',
      entry: 59.5,
      size: 100,
      usd: 6000,
      observed: state.clock.at,
      opened: 0,
      origin: buyer + ':SOL:Short',
    },
    {
      venue: 'Phoenix',
      symbol: 'SOL',
      wallet,
      side: 'Short',
      entry: 55.25,
      size: 20.5,
      usd: 1230,
      observed: state.clock.at,
      opened: state.clock.at - 3600000,
      origin: '1-1234-5678',
    },
  ])
  assert.equal(state.calls.filter((k) => k === 'recentTrades').length, 1)
  assert.equal(state.calls.filter((k) => k === 'clearinghouseState').length, 2)
  assert.equal(state.calls.filter((k) => k === 'getTransaction').length, 1)
  assert.equal(state.calls.filter((k) => k === '/v1/market/SOL/stats/latest').length, 0)
  await assert.rejects(scan('../../invalid'))
})

test('Hyperliquid review bypasses scans and distinguishes flat or reversed from invalid/stale data', async () => {
  const { scan, lookup, state } = setup()
  const [hl] = (await scan('SOL')).items
  const p = state.hl.assetPositions[0].position
  p.szi = '-80'
  assert.equal((await lookup(hl)).size, 80)
  p.szi = '80'
  assert.equal(await lookup(hl), null)
  p.szi = ''
  await assert.rejects(lookup(hl))
  state.hl.assetPositions = [{}]
  await assert.rejects(lookup(hl))
  state.hl.assetPositions = []
  assert.equal(await lookup(hl), null)
  state.hl.time -= 1000
  await assert.rejects(lookup(hl))
  state.clock.at += 90000
  await assert.rejects(lookup(hl))
  await assert.rejects(lookup({ ...hl, wallet: seller }))
})

test('Phoenix review checks exact identity and complete position history before recording exits', async () => {
  const { scan, lookup, state } = setup()
  const [, px] = (await scan('SOL')).items
  state.px.exitSize = '4.25'
  assert.equal((await lookup(px)).size, 19.5)
  state.px.status = 'closed'
  await assert.rejects(lookup(px))
  state.px.closedAt = new Date(state.clock.at).toISOString()
  assert.equal(await lookup(px), null)
  state.px.complete = false
  await assert.rejects(lookup(px))
  state.px.complete = true
  state.px.positionId = 'other'
  await assert.rejects(lookup(px))
  state.px.positionId = px.origin
  state.px.userPubkey = trader
  await assert.rejects(lookup(px))
  const count = state.calls.length
  await assert.rejects(lookup({ ...px, origin: '../../trader' }))
  assert.equal(state.calls.length, count)
})

test('A provider outage leaves the other venue available and no signature alone establishes an open position', async () => {
  const { scan, state } = setup()
  state.failure = 'recentTrades'
  state.mark = 0
  const first = await scan('SOL')
  assert.deepEqual(first.unavailable, ['Hyperliquid'])
  assert.equal(first.items.length, 1)
  assert.equal(first.items[0].usd, 20.5 * 62)
  state.clock.at += 25000
  state.historical = true
  const result = await scan('SOL')
  assert.deepEqual(result.unavailable, ['Phoenix', 'Hyperliquid'])
  assert.equal(result.items.length, 0)
  const next = setup()
  next.state.tx.meta.err = { custom: 1 }
  const failed = await next.scan('SOL')
  assert.deepEqual(failed.unavailable, ['Phoenix'])
  assert.deepEqual(
    failed.items.map((x) => x.venue),
    ['Hyperliquid'],
  )
  assert.ok(!next.state.calls.some((path) => path.startsWith('/v1/view/trader/')))
})

test('A venue rate limit pauses lookups and never reports a trader exit', async () => {
  const { scan, lookup, state } = setup()
  const [hl, px] = (await scan('SOL')).items
  state.rateLimit = true
  await assert.rejects(lookup(hl))
  const count = state.calls.length
  state.rateLimit = false
  state.clock.at += 11000
  await assert.rejects(lookup(hl))
  assert.equal(state.calls.length, count)
  assert.equal((await lookup(px)).wallet, wallet)
  state.clock.at += 1001
  assert.equal((await lookup(hl)).wallet, buyer)
})

test('Refresh verifies remembered wallets again, even if discovery no longer sees their trades', async () => {
  const { scan, state } = setup()
  const initial = await scan('SOL')
  state.clock.at += 23000
  state.hl.time = state.clock.at
  state.recent = []
  state.hl.assetPositions[0].position.szi = '-40'
  state.px.exitSize = '10'
  const next = await scan('SOL')
  assert.notEqual(initial, next)
  assert.deepEqual(
    next.items.map((p) => p.size),
    [40, 13.75],
  )
  assert.equal(state.calls.filter((k) => k === 'getTransaction').length, 1)
  state.clock.at += 23000
  state.hl.time = state.clock.at
  state.hl.assetPositions = []
  state.px.status = 'closed'
  assert.deepEqual((await scan('SOL')).items, [])
})

test('Bound review fan-out and reject malformed origin, stale timestamps and reversed Phoenix quantities', async () => {
  const { scan, lookup, state } = setup()
  const [hl, px] = (await scan('SOL')).items
  const requests = await Promise.allSettled(Array.from({ length: 35 }, () => lookup(hl)))
  assert.equal(requests.filter((r) => r.status === 'fulfilled').length, 24)
  state.hl.time += 90000
  await assert.rejects(lookup(hl))
  state.px.exitSize = '32.25'
  await assert.rejects(lookup(px))
  await assert.rejects(lookup({ ...px, origin: '../invalid' }))
})

test('Home lookups leave concurrency reserved for explicit reviews at each venue', async () => {
  const { scan, lookup } = setup()
  const { items } = await scan('SOL')
  for (const [item, cap] of [
    [items[0], 20],
    [items[1], 8],
  ]) {
    const results = await Promise.allSettled([
      ...Array.from({ length: cap + 1 }, () => lookup(item, false)),
      lookup(item),
    ])
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, cap + 1)
    assert.equal(results[cap].status, 'rejected')
    assert.equal(results.at(-1).status, 'fulfilled')
  }
})

test('both largest directions survive discovery rotation with five slots for new wallets', async () => {
  const wallets = Array.from({ length: 9 }, (_, i) => '0x' + String(i).repeat(40))
  let now = Date.now()
  let recent = wallets.slice(0, 4)
  const { scan } = createCopySources(
    {},
    {
      now: () => now,
      request: async (_, { body }) => {
        if (!body) return Response.json({ data: [] })
        const { type, user } = JSON.parse(body)
        if (type === 'recentTrades') return Response.json([{ coin: 'XRP', sz: '1', px: '1', users: recent }])
        const i = wallets.indexOf(user)
        const position = { coin: 'XRP', szi: i === 3 ? '-5' : '5', entryPx: '10', positionValue: 99000 - i }
        return Response.json({ time: now, assetPositions: [{ position }] })
      },
    },
  )
  await scan('XRP')
  now += 21000
  recent = wallets.slice(4)
  const { items } = await scan('XRP')
  assert.deepEqual(
    items.map((item) => wallets.indexOf(item.wallet)),
    [0, 1, 3, 4, 5, 6, 7, 8],
  )
})
