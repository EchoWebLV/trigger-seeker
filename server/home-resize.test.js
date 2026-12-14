import test from 'node:test'
import assert from 'node:assert/strict'
import { copyService } from './copy.js'
import { createCopySources } from './copy-sources.js'
import { Social } from './social.js'

async function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const store = new Social(':memory:')
  t.after(() => store.db.close())
  const wallets = ['0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40)]
  const state = { size: 400, entry: 100, usd: 40000, calls: [], lag: 0 }
  const feed = { list: async () => ({ markets: [{ symbol: 'ZEC', price: 100, updated: Date.now() }] }) }
  const sources = createCopySources(feed, {
    request: async (_, { body }) => {
      if (!body) return Response.json({ data: [] })
      const { type, user } = JSON.parse(body)
      state.calls.push(type)
      if (type === 'recentTrades')
        return Response.json([{ coin: 'ZEC', sz: '400', px: '100', users: wallets }])
      const quantity = user === wallets[0] ? state.size : -state.size
      const position = {
        coin: 'ZEC',
        szi: String(quantity),
        entryPx: String(state.entry),
        positionValue: String(state.usd),
      }
      const snapshot = { time: Date.now() - state.lag, assetPositions: [{ position }] }
      if (state.delay) await state.delay
      return Response.json(snapshot)
    },
  })
  const service = copyService(store, feed, sources)
  await service.scan('ZEC')
  const visible = () => service.observations(25000).items.sort((a, b) => a.side.localeCompare(b.side))
  const ids = () => visible().map((w) => w.id)
  const renew = async (ms = 60000) => {
    t.mock.timers.tick(ms)
    const keys = ids()
    await Promise.all([service.refreshHomePositions(keys), service.refreshHomePositions(keys)])
  }
  return { store, service, state, visible, ids, renew }
}

test('verified ZEC resizes and entry changes get Home-only IDs without updating Copy Trade or watches', async (t) => {
  const { store, service, state, visible, ids, renew } = await setup(t)
  const viewer = store.issue().user
  const original = ids()
  assert.equal(original.length, 2)
  service.watch(viewer, { symbol: 'ZEC', copyId: original[0], enable: true })
  const persisted = () => [
    store.all('SELECT * FROM copy_source'),
    store.all('SELECT * FROM copy_watch'),
    store.inbox(viewer.id, 0),
  ]
  const before = persisted()
  state.size = 350
  state.usd = 35000
  await renew()
  const resized = ids()
  assert.equal(resized.length, 2)
  for (const [i, side] of ['Long', 'Short'].entries()) {
    const copyId = resized[i]
    assert.match(copyId, /^[0-9a-f]{24}$/)
    assert.ok(!original.includes(copyId))
    assert.deepEqual(visible()[i], {
      id: copyId,
      symbol: 'ZEC',
      venue: 'Hyperliquid',
      side,
      usd: 35000,
      observed: Date.now(),
    })
    await assert.rejects(service.verify({ symbol: 'ZEC', side, copyId }), { status: 409 })
    assert.throws(() => service.watch(viewer, { symbol: 'ZEC', copyId, enable: true }), { status: 409 })
  }
  state.usd = 35500
  await renew()
  assert.deepEqual(ids(), resized)
  assert.ok(visible().every((w) => w.usd === 35500))
  state.entry = 101
  await renew()
  const repriced = ids()
  assert.equal(new Set([...original, ...resized, ...repriced]).size, 6)
  assert.equal(state.calls.filter((type) => type === 'recentTrades').length, 1)
  assert.equal(state.calls.filter((type) => type === 'clearinghouseState').length, 8)
  assert.deepEqual(persisted(), before)
  state.size = -200
  await renew()
  assert.deepEqual(visible(), [])
  assert.deepEqual(persisted(), before)
})

test('an explicit review rechecks the old version even after a Home resize', async (t) => {
  const { store, service, state, ids, renew, visible } = await setup(t)
  const [copyId] = ids()
  state.size = 250
  state.usd = 25000
  await renew()
  const [homeId] = ids()
  assert.ok(homeId && homeId !== copyId)
  t.mock.timers.tick(1000)
  await assert.rejects(service.verify({ symbol: 'ZEC', copyId, side: 'Long' }), { status: 409 })
  assert.equal(state.calls.filter((type) => type === 'clearinghouseState').length, 5)
  assert.equal(store.one('SELECT version FROM copy_source WHERE version IN (?,?)', copyId, homeId), undefined)
  assert.equal(visible().length, 2)
  state.size = 300
  state.lag = 45000
  await renew()
  assert.deepEqual(visible(), [])
})

test('late resizes cannot restore ZEC after a newer discovery reports both wallets flat', async (t) => {
  const { state, service, ids, visible } = await setup(t)
  const pending = Promise.withResolvers()
  t.mock.timers.tick(60000)
  state.size = 350
  state.usd = 35000
  state.delay = pending.promise
  const inflight = service.refreshHomePositions(ids())
  state.delay = undefined
  state.size = 0
  t.mock.timers.tick(1000)
  await service.scan('ZEC')
  assert.deepEqual(visible(), [])
  pending.resolve()
  await inflight
  assert.deepEqual(visible(), [])
})
