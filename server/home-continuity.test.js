import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { createHome } from './home.js'
import { coinSymbols } from './markets.js'
import { createCopySources } from './copy-sources.js'
import { copyService } from './copy.js'
import { Social } from './social.js'

test('Home keeps a secondary whale position through the discovery rotation only while verified', async (t) => {
  const start = Date.parse('2026-12-14T18:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const store = new Social(':memory:')
  t.after(() => store.db.close())
  const feed = {
    crypto: async () => ({
      updated: Date.now(),
      markets: coinSymbols.map((symbol) => ({
        category: 'Crypto',
        symbol,
        price: 2,
        change: 3,
        volume: 1000000,
        updated: Date.now(),
        fetchedAt: Date.now(),
      })),
    }),
  }
  const wallet = '0x' + 'a'.repeat(40)
  const smaller = '0x' + 'b'.repeat(40)
  const reads = []
  let discoveries = 0
  let flat = false
  const sources = createCopySources(feed, {
    request: async (_, options) => {
      if (!options.body) return Response.json({ data: [] })
      const req = JSON.parse(options.body)
      if (req.type === 'recentTrades') {
        if (req.coin !== 'XRP') return Response.json([])
        discoveries++
        return Response.json([{ coin: 'XRP', sz: '50000', px: '2', users: [wallet, smaller] }])
      }
      reads.push(req.user)
      const size = req.user === wallet ? 50000 : 25000
      const position = { coin: 'XRP', szi: String(size), entryPx: '2', positionValue: String(size * 2) }
      return Response.json({ time: Date.now(), assetPositions: flat ? [] : [{ position }] })
    },
  })
  const copy = copyService(store, feed, sources)
  await copy.scan('XRP')
  const home = createHome({
    feed,
    copy,
    news: { headlines: async () => ({ items: [], cached: [], unavailable: [] }) },
    opportunities: async () => ({ updated: Date.now(), scanned: 20, total: 20, items: [] }),
    activeSignals: () => new Set(),
  })
  async function poll(seconds) {
    t.mock.timers.tick(start + seconds * 1000 - Date.now())
    const responses = await Promise.all([home(), home(), home()])
    await tick()
    assert.equal(responses[0], responses[1])
    return responses[0].coins.find((c) => c.symbol === 'XRP').whales
  }
  for (const s of [0, 5, 20, 35, 50, 65, 80, 95, 110, 125, 140, 155, 170]) {
    const whales = await poll(s)
    assert.equal(whales.length, 1, 'XRP at ' + s + 's')
    assert.equal(whales[0].usd, 100000)
    assert.ok(Date.now() - whales[0].observed < 120000)
    assert.equal('wallet' in whales[0], false)
  }
  assert.equal(discoveries, 1)
  assert.equal(reads.filter((a) => a === smaller).length, 1)
  assert.ok(reads.filter((a) => a === wallet).length >= 2)
  flat = true
  for (const s of [185, 200, 215, 230, 245]) await poll(s)
  assert.deepEqual(await poll(260), [])
  assert.equal(discoveries, 1)
})
