import test from 'node:test'
import assert from 'node:assert/strict'
import { createCallouts } from './callouts.js'

const now = Date.parse('2026-12-14T08:30:00Z')
function example(id = 'one', coinMint = 'SOL') {
  return {
    coinMint,
    chain_id: 'hlcore:mainnet',
    symbol: 'SOL',
    position: {
      userName: 'example',
      userId: 'private-id',
      walletAddress: 'omit-this-wallet',
      callout: {
        calloutId: id,
        assetClass: 'ASSET_CLASS_PERPETUAL',
        chain: 'hlcore:mainnet',
        thesis: 'Watching the range',
        calloutTimestamp: new Date(now - 30000).toISOString(),
        perp: { side: 'long', entryPx: 100, closedAt: null, closePx: null, openedAt: null },
      },
    },
  }
}
function mock(rows) {
  const calls = []
  let at = now
  const get = createCallouts({
    key: 'test-server-key',
    now: () => at,
    request: async (url, options) => {
      calls.push({ url, options })
      return Response.json({ coins: rows })
    },
  })
  return {
    calls,
    get,
    advance: (ms) => {
      at += ms
    },
  }
}
test('without an approved Pump key no network requests or placeholder posts are made', async () => {
  let called = false
  const get = createCallouts({
    request: async () => {
      called = true
    },
  })
  assert.deepEqual(await get(), { calls: [], pumpStatus: 'unconfigured' })
  assert.equal(called, false)
})
test('new callouts require agreement on the exact HyperCore instrument and contain no wallet or order fields', async () => {
  const equity = example('equity', 'xyz:NVDA')
  Object.assign(equity.position.callout.perp, { side: 'short', entryPx: null })
  const { get, calls } = mock([
    example(),
    equity,
    example(),
    example('incorrect', 'NVDA'),
    example('index', 'xyz:XYZ100'),
  ])
  const [all, only] = await Promise.all([get(), get('NVDA')])
  assert.equal(calls.length, 1)
  const { url, options } = calls[0]
  assert.equal(new URL(url).origin, 'https://api.pump.fun')
  assert.equal(new URL(url).pathname, '/v1/home-feed/new')
  assert.equal(new URL(url).searchParams.get('assetClasses'), 'perp')
  assert.equal(options.headers.Authorization, 'Bearer test-server-key')
  assert.ok(!url.includes('test-server-key'))
  assert.equal(options.redirect, 'error')
  assert.ok(options.signal instanceof AbortSignal)
  assert.equal(all.pumpStatus, 'ready')
  assert.equal(all.calls.length, 2)
  assert.equal(only.calls.length, 1)
  assert.deepEqual(only.calls[0], {
    id: 'pump-equity',
    symbol: 'NVDA',
    side: 'Short',
    entry: null,
    author: 'example',
    at: now - 30000,
    text: 'Watching the range',
    url: 'https://pump.fun/',
  })
  assert.equal((await get('SOL')).calls[0].entry, 100)
  assert.ok(!JSON.stringify(all).includes('omit-this-wallet'))
  assert.equal((await get('QQQ')).calls.length, 0)
})
test('rejects spot, other chains, future, stale, malformed, unverified and closed rows even when the upstream filter fails', async () => {
  const rows = Array.from({ length: 11 }, (_, i) => example('example' + i))
  rows[0].chain_id = 'solana'
  rows[1].position.callout.assetClass = 'ASSET_CLASS_TOKEN'
  rows[2].position.callout.chain = null
  rows[3].position.callout.calloutTimestamp = 'yesterday'
  rows[4].position.callout.calloutTimestamp = new Date(now + 60000).toISOString()
  rows[5].position.callout.calloutTimestamp = new Date(now - 86400000).toISOString()
  rows[6].position.callout.perp.closedAt = new Date(now).toISOString()
  rows[7].position.callout.perp.side = 'guess'
  rows[8].position.callout.perp.closePx = 3
  rows[9].position.callout.perp = null
  rows[10].position = null
  const { get } = mock([...rows, null])
  assert.deepEqual((await get()).calls, [])
})
test('does not persist social data or continue displaying it after removal, rate limit or a failed refresh', async () => {
  const rows = [example()]
  const { get, advance, calls } = mock(rows)
  assert.equal((await get()).calls.length, 1)
  rows.length = 0
  advance(61000)
  assert.equal((await get()).calls.length, 0)
  assert.equal(calls.length, 2)
  for (const respond of [
    () => Response.json({}, { status: 429 }),
    () => Response.json({ unrelated: [] }),
    () => {
      throw Error('offline')
    },
  ]) {
    let attempts = 0
    const read = createCallouts({
      key: 'server-only',
      request: async () => {
        attempts++
        return respond()
      },
    })
    for (let i = 0; i < 2; i++) assert.deepEqual(await read(), { pumpStatus: 'unavailable', calls: [] })
    assert.equal(attempts, 1)
  }
})
