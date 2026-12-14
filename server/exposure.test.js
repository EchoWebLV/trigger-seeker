import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createSolanaRpcFromTransport,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from '@solana/kit'
import { MarginType } from '@ellipsis-labs/rise'
import { readExposure, requireFreshExposure } from './exposure.js'
import { preview } from './phoenix.js'
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }
import fixture from './fixtures/unsigned-sol.json' with { type: 'json' }

const user = { address: fixture.address }
const total = { symbol: 'SOL', side: 'Long', entry: 53.21, target: 57, stop: 51, usd: 200 }
const order = { ...total, sizingUsd: 10, leverage: 20 }
const token = (value) => ({ value, decimals: 6, ui: String(value / 1e6) })
const wire = getTransactionDecoder().decode(Buffer.from(fixture.transaction, 'base64'))
const unsigned = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(wire.messageBytes))

// All upstream calls terminate here. Only the pre-existing unsigned wire
// fixture is used, without a wallet, signer, HTTP transport or network.
function setup(onSimulation) {
  const at = Date.now()
  const cross = {
    subaccountIndex: 0,
    collateral: '20000000',
    positions: [
      { symbol: 'SOL', basePositionLots: '-100' },
      { symbol: 'OTHER', basePositionLots: '5' },
    ],
    margin: {
      effectiveCollateral: token(10000000),
      positions: {
        SOL: { positionValue: token(-54000000) },
        OTHER: { positionValue: token(5000001) },
        BTC: { positionValue: token(0) },
      },
    },
  }
  const state = {
    authority: user.address,
    traderPdaIndex: 0,
    slot: 1000,
    slotIndex: 3,
    snapshot: { subaccounts: [{ subaccountIndex: 1, marginError: 'unavailable' }, cross] },
  }
  const venue = {
    symbol: 'SOL',
    ...pins.SOL,
    marketStatus: 'active',
    isolatedOnly: false,
    takerFee: 0.00035,
    leverageTiers: [
      { maxSizeBaseLots: 275, maxLeverage: 20 },
      { maxSizeBaseLots: 500, maxLeverage: 10 },
    ],
  }
  const market = { symbol: 'SOL', price: 54, updated: at, mark: 54, markTime: at, liveEnabled: true }
  const calls = []
  const client = {
    api: {
      traders: () => ({
        async getTraderStateSnapshot(authority, options) {
          calls.push({ authority, options })
          return state
        },
      }),
      markets: () => ({ getMarket: async () => venue }),
    },
    ixs: {
      async buildPlaceLimitOrderWithConditionalsFlow(request) {
        calls.push(request)
        return { instructions: unsigned.instructions, named: { createConditionalOrdersAccount: true } }
      },
    },
  }
  const feed = { client, list: async () => ({ markets: [market] }) }
  const clock = { slot: 1002, unixTimestamp: Math.floor(at / 1000) }
  const simulation = { err: null }
  const rpc = createSolanaRpcFromTransport(async ({ payload }) => {
    calls.push(payload)
    const { method, id, jsonrpc } = payload
    const context = { slot: clock.slot }
    let value
    if (method === 'getAccountInfo') value = { data: { parsed: { type: 'clock', info: clock } } }
    else if (method === 'getLatestBlockhash') value = unsigned.lifetimeConstraint
    else if (method === 'simulateTransaction') {
      onSimulation?.()
      value = simulation
    } else throw Error('Unexpected RPC method')
    return { id, jsonrpc, result: { context, value } }
  })
  const read = (who = user, symbol = 'SOL') => readExposure(client, who, symbol, rpc)
  const review = (body = order) => preview(feed, user, body, rpc)
  return { read, review, calls, state, cross, clock, venue, client, market, simulation }
}

test('exposure is wallet-only, queries PDA zero on each read and returns only cross aggregates', async () => {
  const { read, calls, clock, cross } = setup()
  await assert.rejects(read(null), { status: 401 })
  await assert.rejects(read({ address: '' }), { status: 403 })
  await assert.rejects(read(user, 'bad-symbol'), { status: 400 })
  assert.deepEqual(calls, [])
  assert.deepEqual(await read(), {
    symbol: 'SOL',
    asOf: clock.unixTimestamp * 1000,
    collateralUsd: 10,
    grossUsd: 59.000001,
    netUsd: -54,
    netBaseLots: -100,
  })
  assert.deepEqual(calls[0], { authority: user.address, options: { traderPdaIndex: 0 } })
  assert.deepEqual(calls[1].params, [
    'SysvarC1ock11111111111111111111111111111111',
    { commitment: 'processed', encoding: 'jsonParsed' },
  ])
  cross.positions[0].basePositionLots = '100'
  cross.margin.positions.SOL.positionValue = token(54000000)
  assert.equal((await read()).netUsd, 54)
  const absent = await read(user, 'ETH')
  assert.equal(absent.netBaseLots, 0)
  assert.equal(absent.grossUsd, 59.000001)
  cross.positions = []
  cross.margin.positions = {}
  assert.equal((await read()).grossUsd, 0)
  assert.equal(calls.filter((call) => call.authority).length, 4)
})

test('wrong authorities, account confusion, inconsistent lots or incomplete margin never imply a smaller position', async () => {
  for (const change of [
    ({ state }) => (state.authority = 'other'),
    ({ state }) => (state.traderPdaIndex = 1),
    ({ state }) => (state.snapshot.subaccounts = []),
    ({ state, cross }) => state.snapshot.subaccounts.push(cross),
    ({ state }) => (state.snapshot.subaccounts[0].subaccountIndex = '0'),
    ({ cross }) => (cross.subaccountIndex = 1),
    ({ cross }) => (cross.marginError = 'margin_unavailable'),
    ({ cross }) => delete cross.margin,
    ({ cross }) => delete cross.margin.effectiveCollateral,
    ({ cross }) => (cross.margin.effectiveCollateral = token(0)),
    ({ cross }) => (cross.margin.effectiveCollateral = token(-1)),
    ({ cross }) => (cross.margin.effectiveCollateral.decimals = 2),
    ({ cross }) => (cross.margin.effectiveCollateral.ui = '1000'),
    ({ cross }) => (cross.margin.effectiveCollateral.value = '10000000'),
    ({ cross }) => delete cross.positions,
    ({ cross }) => cross.positions.push(cross.positions[1]),
    ({ cross }) => cross.positions.pop(),
    ({ cross }) => (cross.positions[0].basePositionLots = '-1.5'),
    ({ cross }) => (cross.positions[0].basePositionLots = '-9007199254740992'),
    ({ cross }) => (cross.positions[0].basePositionLots = '100'),
    ({ cross }) => {
      cross.positions[0].symbol = 'sol'
      cross.margin.positions.sol = cross.margin.positions.SOL
      delete cross.margin.positions.SOL
    },
    ({ cross }) => delete cross.margin.positions,
    ({ cross }) => delete cross.margin.positions.OTHER,
    ({ cross }) => (cross.margin.positions.SOL.positionValue = token(0)),
    ({ cross }) => (cross.margin.positions.OTHER.positionValue = token(0.1)),
    ({ cross }) => (cross.margin.positions.BTC.positionValue = token(1)),
    ({ cross }) => (cross.margin.positions.OTHER.positionValue = token(Number.MAX_SAFE_INTEGER)),
  ]) {
    const refs = setup()
    change(refs)
    await assert.rejects(refs.read(), { status: 503 }, String(change))
  }
})

test('snapshot and network clock must agree and provider errors never expose account details', async () => {
  for (const change of [
    ({ state }) => (state.slot = 981),
    ({ state }) => (state.slot = 1003),
    ({ state }) => (state.slot = '1000'),
    ({ state }) => (state.slotIndex = null),
    ({ clock }) => (clock.unixTimestamp -= 10),
    ({ clock }) => (clock.unixTimestamp += 7),
    ({ clock }) => delete clock.slot,
    ({ client }) =>
      (client.api.traders = () => {
        throw Object.assign(Error('private'), { status: 404 })
      }),
  ]) {
    const refs = setup()
    change(refs)
    await assert.rejects(refs.read(), (e) => e.status === 503 && !e.message.includes('private'))
  }
  const now = Date.now()
  assert.throws(() => requireFreshExposure({ asOf: now - 20000 }, now))
  assert.throws(() => requireFreshExposure({ asOf: now + 5001 }, now))
})

test('leveraged preview counts the net offset at rounded lots and simulates the same unsigned order', async () => {
  const { review, calls } = setup()
  const result = await review()
  assert.equal(Object.hasOwn(result, 'receiptSlot'), false)
  assert.equal(result.exposure.netBaseLots, -100)
  assert.equal(result.exposure.collateralUsd, 10)
  assert.equal(result.expires, result.exposure.asOf + 20000)
  assert.equal(result.transaction, fixture.transaction)
  assert.equal(result.leverage, 20)
  assert.equal(result.sizingUsd, 10)
  assert.equal(result.baseLots, '375')
  assert.equal(result.usd, 199.5375)
  const flow = calls.find((c) => c.marginType !== undefined)
  assert.equal(flow.numBaseLots, 375n)
  assert.equal(flow.marginType, MarginType.Cross)
  assert.equal(flow.pdaIndex, 0)
  assert.equal(flow.subaccountIndex, 0)
  assert.equal(calls.at(-1).method, 'simulateTransaction')
  assert.deepEqual(calls.at(-1).params, [
    fixture.transaction,
    { encoding: 'base64', commitment: 'confirmed', sigVerify: false },
  ])
})

test('preview blocks insufficient cross collateral, tier breaches and stale data before preparing the order', async () => {
  for (const change of [
    ({ cross }) => (cross.margin.effectiveCollateral = token(9999999)),
    ({ cross }) => (cross.positions[0].basePositionLots = '-99'),
    ({ cross }) => (cross.positions[0].basePositionLots = '-651'),
    ({ venue }) => (venue.leverageTiers[0].maxLeverage = 19),
    ({ venue }) => (venue.leverageTiers = []),
    ({ venue }) => (venue.symbol = 'BTC'),
    ({ venue }) => (venue.isolatedOnly = true),
    ({ market }) => (market.stale = true),
    ({ market }) => (market.markTime -= 20000),
    ({ state }) => (state.authority = 'somebody else'),
    ({ state }) => (state.slot = 900),
  ]) {
    const refs = setup()
    change(refs)
    await assert.rejects(refs.review(), String(change))
    assert.ok(!refs.calls.some((c) => c.numBaseLots || c.method === 'simulateTransaction'))
  }
})

test('a passive tick that adds a lot or a same-direction short can exceed the tier after netting', async () => {
  const { review, calls } = setup()
  // 375 lots estimated at 53.192, 376 when the bid rounds down to 53.19.
  // The account is short 100 lots and the first tier ends at 275.
  await assert.rejects(review({ ...order, entry: 53.192 }), /limit/)
  await assert.rejects(review({ ...order, entry: 54, side: 'Short', stop: 57, target: 51 }), /limit/)
  assert.ok(!calls.some((c) => c.numBaseLots || c.method === 'simulateTransaction'))
})

test('a slow simulation cannot return expired exposure even if the mark is still current', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { review, market } = setup(() => {
    t.mock.timers.tick(20000)
    market.markTime = Date.now()
  })
  await assert.rejects(review(), /cross-margin exposure/)
})

test('preview always requires a successful simulation, while 1x and risk orders need no exposure provider', async () => {
  const { review, calls, simulation, venue, cross } = setup()
  simulation.err = 'rejected'
  await assert.rejects(review(), { status: 422 })
  delete simulation.err
  await assert.rejects(review(), { status: 422 })
  simulation.err = null
  calls.length = 0
  delete venue.leverageTiers
  delete cross.margin
  for (const body of [total, { ...total, riskUsd: 9 }]) {
    const result = await review(body)
    assert.equal(result.transaction, fixture.transaction)
    assert.equal(result.leverage, undefined)
    assert.equal(result.exposure, undefined)
    assert.equal(Object.hasOwn(result, 'receiptSlot'), false)
  }
  assert.equal(calls.filter((c) => c.method === 'simulateTransaction').length, 2)
  assert.ok(!calls.some((c) => c.options || c.method === 'getAccountInfo'))
  await assert.rejects(review({ ...total, riskUsd: 1 }), /risk budget/)
})
