import test from 'node:test'
import assert from 'node:assert/strict'
import { copyService } from './copy.js'
import { createAccountSample } from './account-sample.js'
import { Social } from './social.js'

function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const store = new Social(':memory:')
  t.after(() => store.db.close())
  const sample = createAccountSample()
  const wallet = (n) => '0x' + n.toString(16).padStart(40, '0')
  const sources = {
    scan: async () => ({
      unavailable: [],
      items: [
        {
          venue: 'Hyperliquid',
          symbol: 'XRP',
          side: 'Long',
          wallet: wallet(1),
          entry: 1,
          size: 50000,
          usd: 50000,
          opened: 0,
          observed: Date.now(),
          origin: [wallet(1), 'XRP', 'Long'].join(':'),
        },
      ],
    }),
    lookup: async () => {
      throw Error('unreachable')
    },
  }
  const service = copyService(store, { list: async () => ({ markets: [] }) }, sources, sample)
  function observe(n, qty, value = Math.abs(qty), time = Date.now()) {
    sample.observeHyper(wallet(n), '', {
      time,
      assetPositions: qty ? [{ position: { coin: 'XRP', szi: qty, entryPx: 1, positionValue: value } }] : [],
    })
  }
  const rows = () => service.observations(25000).items
  return { store, service, rows, observe, sources }
}

test('XRP whale leaders across the full sample stay display-only and expire even when the ratio is still available', async (t) => {
  const { store, service, rows, observe } = setup(t)
  observe(1, 27000)
  observe(2, 45000)
  observe(3, -25000)
  observe(4, -100)
  const [big, small] = rows()
  assert.equal(rows().length, 2)
  assert.deepEqual(
    rows().map((w) => [w.side, w.usd]),
    [
      ['Long', 45000],
      ['Short', 25000],
    ],
  )
  assert.equal(JSON.stringify(rows()).includes('wallet'), false)
  for (const w of [big, small]) {
    assert.match(w.id, /^[a-f0-9]{24}$/)
    await assert.rejects(service.verify({ symbol: w.symbol, side: w.side, copyId: w.id }), { status: 409 })
    assert.throws(() => service.watch(store.issue().user, { symbol: w.symbol, copyId: w.id, enable: true }), {
      status: 409,
    })
  }
  t.mock.timers.tick(1000)
  observe(2, 45000, 44000)
  assert.equal(rows()[0].id, big.id)
  observe(3, 0)
  assert.equal(rows().length, 1)
  t.mock.timers.tick(1000)
  observe(2, -26000)
  assert.equal(rows()[0].usd, 27000)
  assert.notEqual(rows()[1].id, big.id)
  assert.notEqual(rows()[1].id, small.id)
  t.mock.timers.tick(120000)
  assert.deepEqual(rows(), [])
  assert.deepEqual(store.all('SELECT * FROM copy_source'), [])
})
test('new checks can reprice and retire stale Home leaders without changing the Copy Trade review or watch', async (t) => {
  const { store, service, rows, observe } = setup(t)
  await service.scan('XRP')
  const [original] = rows()
  const viewer = store.issue().user
  service.watch(viewer, { symbol: 'XRP', copyId: original.id, enable: true })
  const before = store.all('SELECT * FROM copy_source')
  observe(1, 100000, 100000, Date.now() - 1000)
  assert.deepEqual(rows(), [original])
  t.mock.timers.tick(5000)
  observe(1, 50000, 53000)
  assert.deepEqual(rows(), [{ ...original, observed: Date.now(), usd: 53000 }])
  t.mock.timers.tick(5000)
  observe(1, -37000)
  const [next] = rows()
  assert.equal(rows().length, 1)
  assert.equal(next.side, 'Short')
  assert.notEqual(next.id, original.id)
  t.mock.timers.tick(5000)
  observe(1, 0)
  assert.deepEqual(rows(), [])
  assert.deepEqual(store.all('SELECT * FROM copy_source'), before)
  assert.equal(store.all('SELECT * FROM copy_watch').length, 1)
  assert.equal(store.inbox(viewer.id, 0).length, 0)
})
test('a failed renewal or confirmed exit suppresses earlier broad-sample data', async (t) => {
  const { service, sources, observe, rows } = setup(t)
  await service.scan('XRP')
  observe(1, 50000)
  const [w] = rows()
  t.mock.timers.tick(61000)
  await service.refreshHomePositions([w.id])
  assert.deepEqual(rows(), [])
  t.mock.timers.tick(500)
  observe(1, 50000)
  assert.equal(rows().length, 1)
  sources.lookup = async () => null
  t.mock.timers.tick(1000)
  await assert.rejects(service.verify({ symbol: 'XRP', side: 'Long', copyId: w.id }), { status: 409 })
  assert.deepEqual(rows(), [])
})
