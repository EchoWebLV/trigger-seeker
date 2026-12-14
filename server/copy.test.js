import test from 'node:test'
import assert from 'node:assert/strict'
import { Social } from './social.js'
import { copyService, marketContext } from './copy.js'

const hour = 3600000
function setup(t) {
  const store = new Social(':memory:')
  t.after(() => store.db.close())
  const owner = store.issue('A'.repeat(44)).user
  const viewer = store.issue().user
  const other = store.issue().user
  const state = {
    item: {
      venue: 'Phoenix',
      wallet: owner.address,
      symbol: 'SOL',
      origin: 'position-123',
      side: 'Long',
      size: 10,
      entry: 100,
      usd: 1050,
      observed: Date.now(),
      opened: Date.now() - hour,
    },
    stale: false,
    missing: false,
    broken: false,
  }
  const sources = {
    async scan() {
      return { items: state.missing ? [] : [state.item], unavailable: state.broken ? ['Phoenix'] : [] }
    },
    async lookup() {
      if (state.broken) throw Error('provider failed')
      return state.item && { ...state.item, observed: Date.now() }
    },
  }
  const feed = {
    async series() {
      return { data: [] }
    },
    async list() {
      return {
        stale: state.stale,
        markets: [{ symbol: 'SOL', price: 105, change: 1.55, updated: Date.now() }],
      }
    },
  }
  const service = copyService(store, feed, sources)
  const list = async (v = viewer) => (await service.list('SOL', v)).items
  const submit = (item) => ({ symbol: 'SOL', side: 'Long', copyId: item.id, usd: 50 })
  return { state, store, sources, owner, viewer, other, service, list, submit }
}
test('entry context uses only pre-entry samples, rolling volume and no claimed motive', () => {
  const prices = Array.from({ length: 25 }, (_, i) => [(i + 1) * hour, 100 + i, 1000])
  prices[24][2] = 2000
  const context = marketContext(25 * hour + 15000, prices)
  assert.match(context, /Before entry/)
  assert.match(context, /24[.]0+%/)
  assert.match(context, /2[.]0+×/)
  assert.equal(context, marketContext(25 * hour + 15000, [...prices, [26 * hour, 550, 100000]]))
  assert.doesNotMatch(
    marketContext(
      25 * hour + 5,
      prices.filter((_, i) => i !== 10),
    ),
    /Before entry/,
  )
  assert.match(marketContext(0, prices, { change: -3.5 }), /Last 24h/)
  assert.equal(marketContext(0, prices), 'Market context unavailable.')
})
test('actual thesis requires the matching shared Phoenix position, wallet and author', async (t) => {
  const { state, store, owner, other, list } = setup(t)
  store.savePosition(owner.id, {
    id: 'legit',
    symbol: 'SOL',
    origin: state.item.origin,
    mode: 'phoenix',
    closed: 0,
    side: 'Long',
  })
  store.exec(
    'INSERT INTO posts VALUES(?,?,?,?,?,?,?)',
    'bad',
    other.id,
    'SOL',
    'unrelated',
    'Long',
    'legit',
    Date.now(),
  )
  assert.equal((await list())[0].thesis, undefined)
  store.exec(
    'INSERT INTO posts VALUES(?,?,?,?,?,?,?)',
    'ok',
    owner.id,
    'SOL',
    'My own view',
    'Long',
    'legit',
    Date.now(),
  )
  const [item] = await list()
  assert.equal(item.thesis, 'My own view')
  assert.equal(item.authorId, owner.id)
  assert.equal(item.origin, undefined)
})
test('copy is a reviewed snapshot, never maps whale size to user amount, and binds direction and market', async (t) => {
  const { store, service, viewer, list, submit, state } = setup(t)
  const [item] = await list()
  const b = submit(item)
  const ref = await service.verify(b)
  const { id } = service.paper(viewer, b, ref)
  const paper = JSON.parse(store.one('SELECT body FROM position WHERE id=?', id).body)
  assert.equal(paper.size, 50 / 105)
  assert.equal(paper.entry, 105)
  assert.equal(paper.mode, 'paper')
  assert.match(paper.events.at(-1).text, /Phoenix/)
  assert.equal((await list())[0].following, false)
  for (const override of [
    { symbol: 'BTC' },
    { side: 'Short' },
    { copyId: 'bad' },
    { side: undefined },
    { setupId: 'SOL-breakout' },
    { signalId: 'fake' },
  ])
    await assert.rejects(service.verify({ ...b, ...override }))
  state.stale = true
  await assert.rejects(service.verify(b), { status: 503 })
  state.stale = false
  state.item.size = 5
  await assert.rejects(service.verify(b), { status: 409 })
  const [changed] = await list()
  assert.notEqual(changed.id, item.id)
  assert.match(changed.change, /50%/)
  assert.throws(() => service.paper(viewer, b, ref), { status: 409 })
  assert.equal(store.all('SELECT * FROM position').length, 1)
})
test('a leveraged paper copy uses the viewer’s total and still requires a current matching source', async (t) => {
  const { store, service, viewer, list, submit, state } = setup(t)
  const order = { ...submit((await list())[0]), leverage: 10, sizingUsd: 5 }
  const sizing = {
    symbol: 'SOL',
    asOf: Date.now(),
    baseLotsDecimals: 2,
    tiers: [{ maxSizeBaseLots: 48, maxLeverage: 10 }],
  }
  const ref = await service.verify(order)
  assert.throws(() => service.paper(viewer, order, ref), { status: 503 })
  assert.throws(() => service.paper(viewer, { ...order, sizingUsd: 4 }, ref, sizing))
  assert.throws(() => service.paper(viewer, { ...order, riskUsd: 2 }, ref, sizing))
  assert.throws(() => service.paper(viewer, { ...order, sizingUsd: 6, usd: 60 }, ref, sizing), /limit/)
  const opened = service.paper(viewer, order, ref, sizing)
  assert.deepEqual(opened, { id: opened.id, leverage: 10, sizingUsd: 5 })
  const [p] = store.profile(viewer.id, null, [ref.market]).positions
  assert.equal(p.size, 50 / 105)
  assert.equal(p.leverage, 10)
  assert.equal(p.copiedFrom.venue, 'Phoenix')
  assert.match(p.events.at(-1).text, /Close manually/)
  state.item.size = 5
  await assert.rejects(service.verify(order), { status: 409 })
  assert.throws(() => service.paper(viewer, order, ref, sizing), { status: 409 })
  assert.equal(store.all('SELECT id FROM position').length, 1)
})
test('a provider outage or disappearance from discovery never fakes an exit. Actual flat produces one alert for that follower only', async (t) => {
  const { store, service, viewer, other, list, submit, state } = setup(t)
  const [item] = await list()
  const body = { ...submit(item), enable: true }
  service.watch(viewer, body)
  service.watch(viewer, body)
  assert.equal((await list())[0].following, true)
  assert.equal((await list(other))[0].following, false)
  state.broken = true
  state.missing = true
  await service.monitor()
  await assert.rejects(service.verify(body), { status: 503 })
  assert.equal(store.inbox(viewer.id, 0).length, 0)
  assert.equal((await list())[0].following, true)
  state.broken = false
  state.item = null
  await service.monitor()
  await service.monitor()
  const alerts = store.inbox(viewer.id, 0)
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].copyExit, true)
  assert.equal(alerts[0].symbol, 'SOL')
  assert.equal(store.inbox(other.id, 0).length, 0)
  assert.deepEqual(await list(), [])
  await assert.rejects(service.verify(body), { status: 409 })
})
test('watch follows resized versions but not subsequent re-entry, and unsubscribe is explicit', async (t) => {
  const { store, service, viewer, other, list, submit, state } = setup(t)
  const [item] = await list()
  const body = { ...submit(item), enable: true }
  service.watch(viewer, body)
  service.watch(other, body)
  service.watch(viewer, { ...body, enable: false })
  state.item = { ...state.item, size: 12 }
  await service.monitor()
  const [next] = await list(other)
  assert.notEqual(next.id, item.id)
  assert.equal(next.following, true)
  assert.equal((await list())[0].following, false)
  const saved = state.item
  state.item = null
  await service.monitor()
  assert.equal(store.inbox(viewer.id, 0).length, 0)
  assert.equal(store.inbox(other.id, 0).length, 1)
  state.item = { ...saved, observed: Date.now() + 1 }
  await service.monitor()
  await assert.rejects(service.verify(submit(next)), { status: 409 })
})
test('no stale or mismatched sources, and the last quote must still be valid at submit', async (t) => {
  const { service, sources, list, state, submit, viewer } = setup(t)
  sources.scan = async () => ({
    items: [
      { ...state.item, side: 'Other' },
      { ...state.item, entry: NaN },
      { ...state.item, symbol: 'ETH' },
      { ...state.item, observed: Date.now() - 130000 },
    ],
    unavailable: [],
  })
  assert.deepEqual(await list(), [])
  const alt = setup(t)
  const [item] = await alt.list()
  const b = submit(item)
  alt.sources.lookup = async () => ({ ...state.item, observed: Date.now() - 180000 })
  await assert.rejects(alt.service.verify(b), { status: 503 })
  assert.throws(() => service.watch(viewer, { ...b, enable: true }))
  await assert.rejects(alt.service.verify({ ...b, copyId: [] }))
})
test('a shared fresh Phoenix position remains visible without a recent fill, and a confirmed exit wins over an older sync', async (t) => {
  const { store, owner, state, viewer, sources } = setup(t)
  const feed = {
    async list() {
      return { markets: [{ symbol: 'SOL', price: 100, mark: 98, markTime: Date.now(), updated: Date.now() }] }
    },
    async series() {
      return { data: [] }
    },
  }
  const service = copyService(store, feed, sources)
  const position = {
    ...state.item,
    mode: 'phoenix',
    id: 'shared-position',
    closed: 0,
    verifiedAt: Date.now() - 5000,
  }
  store.savePosition(owner.id, position)
  store.savePosition(owner.id, {
    ...position,
    id: 'expired-position',
    origin: 'old',
    verifiedAt: Date.now() - 180000,
  })
  store.savePosition(owner.id, { ...position, id: 'paper-position', origin: 'paper', mode: 'paper' })
  state.missing = true
  const screen = async () => (await service.list('SOL', viewer)).items
  const items = await screen()
  assert.equal(items.length, 1)
  assert.equal(items[0].usd, 980)
  state.item = null
  await assert.rejects(service.verify({ symbol: 'SOL', side: 'Long', copyId: items[0].id }), { status: 409 })
  assert.deepEqual(await screen(), [])
})
test('a later Hyperliquid side retires the previous watch, ignores older scans and permits real re-entry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { store, viewer, service, state, list, submit, sources } = setup(t)
  const wallet = '0x' + 'a'.repeat(40)
  const position = (side, observed) => ({
    ...state.item,
    venue: 'Hyperliquid',
    wallet,
    side,
    origin: [wallet, 'SOL', side].join(':'),
    opened: 0,
    observed,
  })
  state.item = position('Long', Date.now())
  const [before] = await list()
  service.watch(viewer, { ...submit(before), enable: true })
  const delayed = Promise.withResolvers()
  sources.lookup = () => delayed.promise
  const inflight = service.verify(submit(before))
  t.mock.timers.tick(21000)
  const flipAt = Date.now()
  state.item = position('Short', flipAt)
  const first = await list()
  assert.deepEqual(
    first.map((x) => [x.side, x.following]),
    [['Short', false]],
  )
  assert.equal(store.inbox(viewer.id, 0).length, 1)
  assert.equal(store.inbox(viewer.id, 0)[0].copyExit, true)
  delayed.resolve(position('Long', flipAt - 1))
  await assert.rejects(inflight, { status: 409 })
  const current = { ...submit(first[0]), side: 'Short', enable: true }
  service.watch(viewer, current)
  for (const observed of [flipAt - 1, flipAt]) {
    t.mock.timers.tick(21000)
    state.item = position('Long', observed)
    const result = await list()
    assert.deepEqual(
      result.map((x) => [x.id, x.side, x.following]),
      [[first[0].id, 'Short', true]],
    )
    assert.equal(store.inbox(viewer.id, 0).length, 1)
  }
  t.mock.timers.tick(21000)
  state.missing = true
  assert.equal((await list())[0].id, first[0].id)
  assert.equal(store.inbox(viewer.id, 0).length, 1)
  t.mock.timers.tick(21000)
  state.missing = false
  state.item = position('Long', Date.now())
  const again = await list()
  assert.deepEqual(
    again.map((x) => [x.side, x.following]),
    [['Long', false]],
  )
  assert.notEqual(again[0].id, before.id)
  assert.equal(store.inbox(viewer.id, 0).length, 2)
})

test('an exact Phoenix sync close retires the source and its watch even with cached discovery or provider outage', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { store, viewer, owner, service, state, list, submit } = setup(t)
  const [source] = await list()
  const b = submit(source)
  service.watch(viewer, { ...b, enable: true })
  const ref = await service.verify(b)
  const closed = { ...state.item, id: 'exact', mode: 'phoenix', closed: Date.now(), verifiedAt: Date.now() }
  store.savePosition(owner.id, { ...closed, id: 'another', origin: 'different' })
  store.savePosition(owner.id, { ...closed, id: 'paper', mode: 'paper' })
  assert.equal((await list())[0].id, source.id)
  store.savePosition(owner.id, closed)
  assert.deepEqual(await list(), [])
  assert.throws(() => service.paper(viewer, b, ref), { status: 409 })
  await assert.rejects(service.verify(b), { status: 409 })
  t.mock.timers.tick(21000)
  state.item.observed = Date.now()
  assert.deepEqual(await list(), [])
  state.broken = true
  await service.monitor()
  assert.equal(store.inbox(viewer.id, 0).length, 1)
  assert.equal(store.inbox(viewer.id, 0)[0].copyExit, true)
  assert.equal(store.all('SELECT * FROM copy_watch').length, 0)
})

test('the watch monitor honors a recorded Phoenix close without needing discovery or a successful lookup', async (t) => {
  const { store, viewer, owner, service, state, list, submit, sources } = setup(t)
  const [item] = await list()
  service.watch(viewer, { ...submit(item), enable: true })
  let lookups = 0
  sources.lookup = async () => {
    lookups++
    throw Error('provider failed')
  }
  store.savePosition(owner.id, {
    ...state.item,
    mode: 'phoenix',
    id: 'closed',
    closed: Date.now(),
    verifiedAt: Date.now(),
  })
  await service.monitor()
  await service.monitor()
  assert.equal(lookups, 0)
  assert.equal(store.inbox(viewer.id, 0).length, 1)
  assert.equal(store.inbox(viewer.id, 0)[0].copyExit, true)
  assert.deepEqual(await list(), [])
})
