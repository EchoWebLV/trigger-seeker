import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { accountSnapshot, createAccountSample, participants } from './account-sample.js'
import { createCopySources } from './copy-sources.js'
import { coinSymbols } from './markets.js'
const start = 1797334831091
const addr = (i) => '0x' + i.toString(16).padStart(40, '0')
const raw = (coin = 'XRP', szi = '3') => ({
  position: {
    coin,
    szi,
    entryPx: '3.2',
    positionValue: '9.0',
    unrealizedPnl: '-0.60',
    leverage: { value: 5 },
  },
})
const state = (time, ...assetPositions) => ({ time, assetPositions })
const post = (i, mint = 'XRP') => ({ wallet: addr(i), mint })
function fixture() {
  const f = { at: start, requests: [], state: state(start, raw()) }
  const sample = createAccountSample({ now: () => f.at, discover: async () => new Map() })
  sample.connect({
    accountState: (...q) => {
      f.requests.push(q)
      return f.state
    },
  })
  return Object.assign(f, { sample })
}

test('reads signed exposure and current P&L, validates complete responses, and never swaps HIP-3 identities', () => {
  let h = accountSnapshot(state(start, raw('XRP', '-5')), '', start)
  assert.deepEqual(h.positions.get('XRP'), {
    status: 'open',
    side: 'Short',
    size: 5,
    entry: 3.2,
    usd: 9,
    leverage: 5,
    pnl: -0.6,
  })
  for (const bad of [
    {},
    state(start + 5001),
    state(start - 45000),
    state(start, raw(), raw()),
    state(start, raw('xyz:XRP')),
    state(start, null),
    state(start, raw('XRP', '')),
    state(start, { position: { coin: 'XRP', szi: '1', entryPx: 0 } }),
  ])
    assert.equal(accountSnapshot(bad, '', start), undefined)
  assert.equal(accountSnapshot(state(start, raw('XRP', '0')), '', start).positions.size, 0)
  assert.equal(
    accountSnapshot(state(start, raw('xyz:GOLD')), 'xyz', start).positions.get('xyz:GOLD').side,
    'Long',
  )
})
test('concurrent readers share one check per account and dex, refreshing open, reversal, flat, timeout and expiry', async () => {
  const f = fixture(),
    s = f.sample
  const requests = Array.from({ length: 50 }, () =>
    s.callers([post(1), post(1, 'BTC'), post(1, 'ETH'), post(1, 'xyz:NVDA')]),
  )
  assert.equal(s.position(addr(1), 'XRP').status, 'checking')
  await Promise.all(requests)
  assert.equal(f.requests.length, 2)
  assert.equal(s.position(addr(1), 'XRP').side, 'Long')
  assert.equal(s.position(addr(1), 'BTC').status, 'flat')
  assert.equal(s.position(addr(1), 'xyz:NVDA').status, 'unavailable')
  f.at += 20000
  await s.callers([post(1)])
  assert.equal(f.requests.length, 2)
  f.at += 10000
  f.state = state(f.at, raw('XRP', '-7'))
  await s.callers([post(1)])
  assert.equal(s.position(addr(1), 'XRP').side, 'Short')
  f.at += 30000
  f.state = state(f.at)
  await s.callers([post(1)])
  assert.deepEqual(s.position(addr(1), 'XRP'), { status: 'flat', observed: f.at, expiresAt: f.at + 90000 })
  f.at += 30000
  f.state = null
  await s.callers([post(1)])
  assert.deepEqual(s.position(addr(1), 'XRP'), { status: 'unavailable' })
  f.at += 20000
  f.state = state(f.at, raw())
  await s.callers([post(1)])
  f.at += 90000
  assert.equal(s.position(addr(1), 'XRP').status, 'unavailable')
})
test('same wallet in different posts counts once, superseded and flat observations clear both side and count', async () => {
  const f = fixture(),
    s = f.sample
  await s.callers([post(10), { wallet: addr(10).toUpperCase(), mint: 'XRP' }, post(11)])
  assert.ok(!s.split('XRP').split)
  s.observePhoenix('maker', 'XRP', start, [{ wallet: 'maker', symbol: 'XRP', side: 'Short', size: 0.0001 }])
  assert.deepEqual(s.split('XRP').split, {
    long: 2,
    short: 1,
    hyperliquid: 2,
    phoenix: 1,
    observed: start,
    expiresAt: start + 300000,
  })
  f.at += 1000
  s.observeHyper(addr(10), '', state(f.at, raw('XRP', '-1')))
  assert.equal(s.split('XRP').split.short, 2)
  const account = { traderPdaIndex: 0, traderSubaccountIndex: 0, authority: 'maker', positions: [] }
  s.observeTrader({ ...account, traderSubaccountIndex: 1 }, f.at)
  assert.equal(s.split('XRP').split.short, 2)
  s.observeTrader(account, f.at)
  assert.equal(s.split('XRP').split, undefined)
  f.at += 1000
  s.observeTrader({ ...account, positions: [{ symbol: 'XRP', positionSize: { ui: '1' } }] }, f.at)
  assert.equal(s.split('XRP').split.long, 2)
  f.at += 300000
  assert.equal(s.split('XRP').split, undefined)
})
test('a late read or timeout cannot resurrect a position or erase a newer exchange check', async () => {
  for (const failed of [false, true]) {
    const f = fixture(),
      s = f.sample
    let finish
    f.state = new Promise((r) => {
      finish = r
    })
    const first = s.callers([post(1)])
    await tick()
    f.at += 500
    s.observeHyper(addr(1), '', state(f.at))
    finish(failed ? null : state(start, raw()))
    await first
    assert.equal(s.position(addr(1), 'XRP').status, 'flat')
    s.observeHyper(addr(1), '', state(f.at, raw()))
    assert.equal(s.position(addr(1), 'XRP').status, 'flat')
  }
})
test('a complete Phoenix view supersedes an older single-market result even on the first observation', async () => {
  const f = fixture(),
    s = f.sample
  await s.callers([post(1), post(2)])
  f.at += 2000
  s.observeTrader({ traderPdaIndex: 0, traderSubaccountIndex: 0, authority: 'm', positions: [] }, f.at)
  const buy = [{ wallet: 'm', symbol: 'XRP', size: 2, side: 'Long' }]
  s.observePhoenix('m', 'XRP', start, buy)
  assert.equal(s.split('XRP').split, undefined)
  f.at += 500
  s.observePhoenix('m', 'XRP', f.at, buy)
  assert.equal(s.split('XRP').split.long, 3)
})
test('a refresh returning older data cannot erase an already cached flat or undo a failed check', async () => {
  const f = fixture(),
    s = f.sample
  s.observeHyper(addr(1), '', state(start))
  f.at += 30000
  f.state = state(start - 7000, raw())
  await s.callers([post(1)])
  assert.equal(s.position(addr(1), 'XRP').status, 'flat')
  s.observeHyper(addr(1), '', state(start - 6000, raw()))
  assert.equal(s.position(addr(1), 'XRP').status, 'flat')
  f.state = null
  await s.callers([post(1)])
  s.observeHyper(addr(1), '', state(start - 5000, raw()))
  assert.equal(s.position(addr(1), 'XRP').status, 'unavailable')
})
test('one market cannot imply coverage for unrelated or failed markets', async () => {
  const s = createAccountSample({ now: () => start, discover: async () => new Map([['BTC', [addr(1)]]]) })
  s.connect({
    accountState: () => state(start, raw('BTC')),
    phoenixSample: async () => {
      throw Error('offline')
    },
  })
  await s.warm()
  await tick()
  assert.equal(s.split('BTC').splitStatus, 'limited')
  for (const symbol of ['ORCA', 'RAY', 'ZEC']) assert.equal(s.split(symbol).splitStatus, 'unavailable')
})
test('one public subscription takes candidates from both sides with deduplication and no side inference', async () => {
  class Mock extends EventTarget {
    constructor() {
      super()
      queueMicrotask(() => this.dispatchEvent(new Event('open')))
    }
    send(body) {
      assert.deepEqual(JSON.parse(body), {
        method: 'subscribe',
        subscription: { type: 'trades', coin: 'XRP' },
      })
      for (const data of [
        'null',
        'bad',
        JSON.stringify({
          channel: 'trades',
          data: [
            { coin: 'XRP', sz: 1, px: 1, users: [addr(1), addr(2)] },
            { coin: 'XRP', sz: 1, px: 1, users: [addr(1), 'oops'] },
          ],
        }),
      ])
        this.dispatchEvent(new MessageEvent('message', { data }))
    }
    close() {}
  }
  assert.deepEqual(await participants(Mock, ['XRP']), new Map([['XRP', [addr(1), addr(2)]]]))
})
test('many viewers share one balanced scan, no token volume bias, bounded workers and no address on wire', async () => {
  let runs = 0,
    at = start,
    active = 0,
    max = 0,
    checks = 0,
    px = 0
  const discover = async () => {
    runs++
    return new Map(coinSymbols.map((s, i) => [s, Array.from({ length: 30 }, (_, j) => addr(i * 50 + j))]))
  }
  const sample = createAccountSample({ now: () => at, discover })
  sample.connect({
    phoenixSample: async () => {
      px++
    },
    accountState: async () => {
      checks++
      active++
      max = Math.max(max, active)
      await tick()
      active--
      return state(at, raw())
    },
  })
  await Promise.all(Array.from({ length: 20 }, () => sample.warm()))
  assert.equal(runs, 1)
  assert.equal(px, 2)
  assert.equal(checks, 98)
  assert.equal(max, 5)
  assert.equal(sample.split('XRP').split.long, 98)
  assert.equal(JSON.stringify(sample.split('XRP')).includes('0x'), false)
  at += 61000
  await sample.warm()
  assert.equal(runs, 1)
  at += 30000
  await sample.warm()
  assert.equal(runs, 2)
})
test('upstream cooldown covers aggregate requests and does not report a flat account', async () => {
  const s = createAccountSample({ now: () => start })
  let n = 0
  s.connect(
    createCopySources(
      {},
      {
        sample: s,
        now: () => start,
        request: async (url, params) => {
          assert.equal(url, 'https://api.hyperliquid.xyz/info')
          assert.deepEqual(JSON.parse(params.body), { type: 'clearinghouseState', user: addr(3) })
          n++
          return Response.json({}, { status: 429, headers: { 'retry-after': '60' } })
        },
      },
    ),
  )
  await s.callers([post(3)])
  await s.callers([post(4)])
  assert.equal(n, 1)
  assert.equal(s.position(addr(3), 'XRP').status, 'unavailable')
  assert.equal(s.position(addr(4), 'XRP').status, 'unavailable')
})

const exposure = (symbol = 'XRP', size = '-10000', usd = '25000') => ({
  position: { ...raw(symbol, size).position, positionValue: usd },
})

test('Home whales are exact cached crypto exposures, with an independent two-minute deadline', () => {
  const { sample: s, requests } = fixture()
  const wallet = addr(0xa1)
  s.observeHyper(wallet.toUpperCase(), '', state(start, exposure(), exposure('SOL', '450', '24999.99')))
  const expected = {
    venue: 'Hyperliquid',
    wallet,
    symbol: 'XRP',
    observed: start,
    side: 'Short',
    size: 10000,
    usd: 25000,
    entry: 3.2,
  }
  const rows = s.whales(start)
  assert.deepEqual(rows, [expected])
  assert.deepEqual(s.latestHyper(wallet, 'SOL'), {
    observed: start,
    position: { side: 'Long', size: 450, usd: 24999.99, entry: 3.2 },
  })
  rows[0].usd = 1
  s.latestHyper(wallet, 'XRP').position.side = 'Long'
  assert.deepEqual(s.whales(start + 119999), [expected])
  assert.equal(s.latestHyper(wallet.toUpperCase(), 'XRP', start + 119999).position.side, 'Short')
  for (const at of [start - 1, start + 120000, NaN]) {
    assert.deepEqual(s.whales(at), [])
    assert.equal(s.latestHyper(wallet, 'XRP', at), undefined)
  }
  assert.equal(s.position(wallet, 'XRP', start + 90000).status, 'unavailable')
  assert.deepEqual(requests, [])
})

test('newer account checks supersede whale reversals, reductions and confirmed exits', () => {
  const f = fixture(),
    s = f.sample,
    wallet = addr(10)
  s.observeHyper(wallet, '', state(f.at, exposure()))
  s.observeHyper(wallet, '', state(++f.at, exposure('XRP', '15000', '37500')))
  assert.equal(s.whales().length, 1)
  assert.equal(s.whales()[0].side, 'Long')
  assert.equal(s.latestHyper(wallet, 'XRP').position.usd, 37500)
  s.observeHyper(wallet, '', state(++f.at, raw()))
  assert.deepEqual(s.whales(), [])
  assert.equal(s.latestHyper(wallet, 'XRP').position.usd, 9)
  s.observeHyper(wallet, '', state(++f.at))
  s.observeHyper(wallet, '', state(start, exposure()))
  assert.deepEqual(s.latestHyper(wallet, 'XRP'), { observed: f.at })
  assert.deepEqual(s.whales(), [])
  assert.deepEqual(f.requests, [])
})

test('unverified, unsupported, flat and failed observations never create whales', async () => {
  const f = fixture(),
    s = f.sample,
    wallet = addr(1)
  s.observeHyper(wallet, 'xyz', state(start, exposure('xyz:XRP')))
  s.observeHyper(addr(2), '', state(start, exposure('XRP', '0'), exposure('UNKNOWN'), exposure('TSLA')))
  s.observeHyper(addr(3), '', state(start, exposure(), exposure()))
  s.observePhoenix('maker', 'XRP', start, [{ wallet: 'maker', symbol: 'XRP', size: 50000, side: 'Long' }])
  assert.deepEqual(s.whales(), [])
  assert.equal(s.latestHyper(wallet, 'XRP'), undefined)
  assert.equal(s.latestHyper(addr(2), 'TSLA'), undefined)
  assert.equal(s.latestHyper(addr(3), 'XRP'), undefined)
  assert.deepEqual(s.latestHyper(addr(2), 'XRP'), { observed: start })
  s.observeHyper(wallet, '', state(start, exposure()))
  f.at += 30000
  f.state = null
  await s.callers([post(1)])
  assert.deepEqual(s.whales(), [])
  assert.equal(s.latestHyper(wallet, 'XRP'), undefined)
  assert.equal(f.requests.length, 1)
})
