import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createPhoenixIxClient,
  createPhoenixPdaClient,
  getPlaceMarketOrderDecoder,
  getPlacePositionConditionalOrderDecoder,
  getCreateConditionalOrdersAccountDecoder,
  SelfTradeBehavior,
  StopLossOrderKind,
  Direction,
  Side,
  OrderFlags,
} from '@ellipsis-labs/rise'
import {
  createSolanaRpcFromTransport,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from '@solana/kit'
import { normalizeOrder, preview, program } from './phoenix.js'
import { requirePlan, checkLeverage } from './social.js'
import { checkExecution } from './market-order.js'
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }
import fixture from './fixtures/unsigned-sol.json' with { type: 'json' }

function unpack(transaction) {
  const bytes = Buffer.from(transaction, 'base64')
  assert.ok(bytes.length <= 1232)
  assert.equal(bytes[0], 1)
  assert.deepEqual(bytes.subarray(1, 65), Buffer.alloc(64))
  const wire = getTransactionDecoder().decode(bytes)
  const compiled = getCompiledTransactionMessageDecoder().decode(wire.messageBytes)
  assert.equal(compiled.version, 'legacy')
  assert.equal(compiled.staticAccounts[0], fixture.address)
  return decompileTransactionMessage(compiled)
}

// Reuse public exchange keys, an expired blockhash and a dummy address. SDK instruction
// generation is real. Only in-memory fixtures can answer metadata, snapshot and RPC reads.
const reference = unpack(fixture.transaction)
const keys = reference.instructions[1].accounts.map((a) => a.address)
const long = {
  execution: 'market',
  symbol: 'SOL',
  side: 'Long',
  entry: 53.214,
  usd: 200,
  stop: 51,
  target: 57,
}
const short = { ...long, side: 'Short', stop: 57, target: 51 }
const amount = (value) => ({ value, decimals: 6, ui: String(value / 1e6) })
const wallet = { address: fixture.address }

function setup({ create = true, net = 0, simulationSlot = 1005 } = {}) {
  const now = Date.now()
  const exchange = {
    globalConfig: keys[2],
    perpAssetMap: keys[5],
    globalTraderIndex: [keys[6]],
    activeTraderBuffer: [keys[7]],
  }
  const venue = {
    ...pins.SOL,
    assetId: 0,
    symbol: 'SOL',
    splinePubkey: keys[9],
    marketStatus: 'active',
    isolatedOnly: false,
    takerFee: 0.00035,
    leverageTiers: [{ maxSizeBaseLots: 400, maxLeverage: 20 }],
  }
  const metadata = { ...venue }
  const snapshot = { exchange, markets: [metadata] }
  const ixs = createPhoenixIxClient({
    pda: createPhoenixPdaClient(),
    exchange: {
      ready: async () => snapshot,
      snapshot: () => snapshot,
      instructionContext: (symbol) => symbol === metadata.symbol && { market: metadata },
    },
  })
  const cross = {
    subaccountIndex: 0,
    positions: net ? [{ symbol: 'SOL', basePositionLots: String(net) }] : [],
    margin: {
      effectiveCollateral: amount(500000000),
      positions: net ? { SOL: { positionValue: amount(532100 * net) } } : {},
    },
  }
  const state = {
    authority: wallet.address,
    traderPdaIndex: 0,
    slot: 1000,
    slotIndex: 0,
    snapshot: { subaccounts: [cross] },
  }
  const calls = []
  const client = {
    ixs,
    api: {
      traders: () => ({
        async getTraderStateSnapshot(address, options) {
          calls.push({ address, options })
          return state
        },
      }),
      markets: () => ({ getMarket: async () => venue }),
    },
  }
  const current = {
    symbol: 'SOL',
    price: 53.2,
    updated: now,
    mark: long.entry,
    markTime: now,
    liveEnabled: true,
  }
  const feed = { client, list: async () => ({ markets: [current] }) }
  const simulate = { err: null }
  const accounts = { conditional: create ? null : { owner: program, executable: false } }
  const rpc = createSolanaRpcFromTransport(async ({ payload }) => {
    calls.push(payload)
    const { method, id, jsonrpc, params } = payload
    const context = { slot: 1002 }
    let value
    if (method === 'getAccountInfo' && params[0] === 'SysvarC1ock11111111111111111111111111111111') {
      const info = { slot: context.slot, unixTimestamp: Math.floor(now / 1000) }
      value = { data: { parsed: { type: 'clock', info } } }
    } else if (method === 'getAccountInfo' && params[0] === keys[11]) value = accounts.conditional
    else if (method === 'getLatestBlockhash') value = reference.lifetimeConstraint
    else if (method === 'simulateTransaction') {
      context.slot = simulationSlot
      value = simulate
    } else throw Error('Unexpected RPC request')
    return { id, jsonrpc, result: { context, value } }
  })
  const review = (body = long, recheck) => preview(feed, wallet, body, rpc, recheck)
  return { review, ixs, calls, state, cross, current, feed, venue, metadata, accounts, simulate }
}

test('market entry compiles a full-fill IOC and both exact-lot position exits in one simulated packet', async () => {
  for (const body of [long, short])
    for (const create of [false, true]) {
      const { review, calls } = setup({ create })
      const bid = body === long
      const p = await review(body)
      assert.equal(p.execution, 'market')
      assert.equal(p.receiptSlot, 1005)
      assert.equal(p.createsAccount, create)
      assert.equal(p.entry, bid ? 53.21 : 53.22)
      assert.equal(p.entryTicks, bid ? '5321' : '5322')
      assert.equal(p.limitTicks, bid ? '5336' : '5307')
      assert.equal(p.limit, bid ? 53.36 : 53.07)
      assert.equal(p.baseLots, '375')
      assert.equal(p.size, 3.75)
      assert.equal(p.usd, p.size * p.entry)
      assert.equal(p.fee, p.usd * 0.00035)
      assert.equal(p.expires, p.exposure.asOf + 20000)
      assert.equal(p.exposure.netBaseLots, 0)
      assert.deepEqual(calls[0], { address: wallet.address, options: { traderPdaIndex: 0 } })
      assert.deepEqual(
        calls.filter((c) => c.method === 'simulateTransaction').map((c) => c.params),
        [[p.transaction, { encoding: 'base64', commitment: 'confirmed', sigVerify: false }]],
      )
      const { instructions } = unpack(p.transaction)
      assert.equal(instructions.length, create ? 3 : 2)
      assert.ok(instructions.every((ix) => ix.programAddress === program))
      if (create) assert.equal(getCreateConditionalOrdersAccountDecoder().decode(instructions[0].data), 32)
      const entry = instructions.at(-2)
      const exits = instructions.at(-1)
      assert.deepEqual(
        entry.accounts.map((a) => a.address),
        keys.slice(0, 10),
      )
      assert.deepEqual(
        exits.accounts.map((a) => a.address),
        keys,
      )
      assert.deepEqual(getPlaceMarketOrderDecoder().decode(entry.data), {
        side: bid ? Side.Bid : Side.Ask,
        priceInTicks: BigInt(p.limitTicks),
        numBaseLots: 375n,
        numQuoteLots: null,
        minBaseLotsToFill: 375n,
        minQuoteLotsToFill: 1n,
        selfTradeBehavior: SelfTradeBehavior.Abort,
        matchLimit: null,
        clientOrderId: 0n,
        lastValidSlot: null,
        orderFlags: OrderFlags.None,
        cancelExisting: false,
      })
      const side = bid ? Side.Ask : Side.Bid
      const stop = {
        triggerDirection: bid ? Direction.LessThan : Direction.GreaterThan,
        tradeSide: side,
        orderKind: StopLossOrderKind.IOC,
        triggerPrice: bid ? 5100n : 5700n,
        executionPrice: bid ? 5049n : 5757n,
      }
      const target = {
        triggerDirection: bid ? Direction.GreaterThan : Direction.LessThan,
        tradeSide: side,
        orderKind: StopLossOrderKind.Limit,
        triggerPrice: bid ? 5700n : 5100n,
        executionPrice: bid ? 5700n : 5100n,
      }
      assert.deepEqual(getPlacePositionConditionalOrderDecoder().decode(exits.data), {
        assetId: 0,
        greaterTriggerOrder: bid ? target : stop,
        lessTriggerOrder: bid ? stop : target,
        sizeBaseLots: 375n,
        sizePercent: null,
      })
    }
})

test('only an explicit market request can reach live market execution', async () => {
  for (const route of ['paper', 'close', 'phoenix-intent', 'phoenix-register', 'link']) {
    assert.throws(() => checkExecution(long, route), { status: 400 })
  }
  const { calls, review } = setup()
  for (const patch of [
    ...[null, 'limit', 'Market', 'market ', ['market'], 1, false].map((execution) => ({ execution })),
    { riskUsd: 99 },
    { riskUsd: null },
    { newsScope: '' },
    { newsStoryId: 'item' },
    { action: 'deposit' },
    { transferAmount: 100 },
    { limitTicks: '99999' },
    { address: 'other' },
    { exposure: { collateralUsd: 9999 } },
    { originalEntry: 53.2 },
    { setupId: 'SOL-breakout' },
    { usd: 200.001 },
    { usd: 100000.01 },
    { usd: 0.99 },
    { leverage: 1, sizingUsd: 200 },
    { leverage: 2, sizingUsd: 25 },
    { leverage: 4 },
    { sizingUsd: 50 },
  ])
    await assert.rejects(review({ ...long, ...patch }), JSON.stringify(patch))
  assert.deepEqual(calls, [])
})

test('an unavailable simulation slot leaves market receipt recovery disabled', async () => {
  for (const simulationSlot of [null, 0, -1, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(Object.hasOwn(await setup({ simulationSlot }).review(), 'receiptSlot'), false)
})

test('precise market caps, raw and tick-rounded brackets and bidirectional drift are enforced', () => {
  const quote = (b, mark = b.entry) => normalizeOrder(b, pins.SOL, mark)
  for (const [b, price] of [
    [long, 53.36],
    [short, 53.07],
  ]) {
    assert.equal(quote(b, price).limit, price)
    const d = b === long ? 1 : -1
    assert.throws(() => quote(b, price + d * 0.0001), { status: 409 })
    assert.throws(() => quote(b, b.entry * (1 - 0.0031 * d)), { status: 409 })
    assert.throws(() => quote({ ...b, target: price }), /worst entry/)
    assert.throws(() => quote({ ...b, target: price + d * 0.004 }), /worst entry/)
    assert.throws(() => quote({ ...b, stop: b.entry - d * 0.004 }), /distinct/)
    assert.throws(() => quote({ ...b, stop: b.entry - d * 0.05 }, b.entry - d * 0.06), { status: 409 })
  }
  const atBoundary = { ...long, entry: 100, stop: 95, target: 110 }
  assert.equal(quote(atBoundary, 100.3).limitTicks, '10030')
  assert.equal(quote(atBoundary, 99.7).limitTicks, '10030')
  assert.throws(() => quote(atBoundary, 99.6999), { status: 409 })
  assert.throws(() => quote({ ...atBoundary, stop: 99.999 }), /distinct/)
  const cheap = { ...long, entry: 2.001, target: 2.2, stop: 1.95 }
  assert.throws(() => quote(cheap, 2), /worst entry/)
  // Exact cents divided by quote lots avoids losing a lot to binary division.
  assert.equal(quote({ ...long, entry: 5, usd: 1.15, stop: 4, target: 6 }).baseLots, '23')
  const pump = { ...long, symbol: 'PUMP', entry: 0.00200009, stop: 0.00195, target: 0.0021, usd: 1 }
  const result = normalizeOrder(pump, pins.PUMP, pump.entry)
  assert.equal(result.entryTicks, '20000')
  assert.equal(result.limitTicks, '20060')
  assert.equal(result.baseLots, '5')
  assert.equal(result.size, 500)
})

test('the market mark replaces only the passive offset on a strategy ticket', () => {
  const plan = {
    id: 'SOL-breakout',
    status: 'Triggered',
    signalId: 'current',
    entry: 53,
    side: 'Long',
    expires: Date.now() + 20000,
    stop: 51,
    target: 57,
  }
  const body = {
    ...long,
    setupId: plan.id,
    signalId: plan.signalId,
    originalEntry: plan.entry,
    originalStop: plan.stop,
    originalTarget: plan.target,
  }
  const verify = (fields) => requirePlan({ ...body, ...fields }, [plan], body.entry, true)
  assert.equal(verify({}), plan)
  for (const field of [
    { execution: undefined },
    { originalStop: 52 },
    { signalId: 'old' },
    { side: 'Short' },
  ])
    assert.throws(() => verify(field), { status: 409 })
  assert.throws(() => verify({ stop: 55 }), { status: 400 })
  plan.expires = Date.now()
  assert.throws(() => verify({}), { status: 409 })
})

test('a market ticket always needs current exposure, collateral, trading session and leverage tiers', async () => {
  for (const body of [long, { ...long, leverage: 20, sizingUsd: 10 }]) {
    const good = setup({ net: 25 })
    const p = await good.review(body)
    assert.equal(p.leverage, body.leverage)
    assert.equal(p.sizingUsd, body.sizingUsd)
    assert.equal(p.exposure.netBaseLots, 25)
    const exits = unpack(p.transaction).instructions.at(-1)
    assert.equal(getPlacePositionConditionalOrderDecoder().decode(exits.data).sizeBaseLots, 375n)
    for (const change of [
      ({ venue }) => (venue.assetId = 1),
      ({ venue }) => (venue.marketPubkey = pins.ETH.marketPubkey),
      ({ venue }) => (venue.marketStatus = 'halted'),
      ({ venue }) => (venue.isolatedOnly = true),
      ({ venue }) => (venue.takerFee = NaN),
      ({ venue }) => (venue.leverageTiers = []),
      ({ state }) => (state.slot = 950),
      ({ state }) => (state.authority = 'other'),
      ({ cross }) => delete cross.margin,
      ({ cross }) => (cross.margin.effectiveCollateral = amount((body.sizingUsd ?? body.usd) * 1e6 - 1)),
      ({ current }) => (current.stale = true),
      ({ current }) => (current.markTime -= 20000),
      ({ current }) => (current.markTime += 10000),
      ({ current }) => (current.liveEnabled = false),
    ]) {
      const fx = setup()
      change(fx)
      await assert.rejects(fx.review(body), String(change))
      assert.ok(!fx.calls.some((c) => c.method === 'simulateTransaction'))
    }
    await assert.rejects(setup({ net: -1 }).review(body), /opposite/)
    await assert.rejects(setup({ net: 1000 }).review({ ...body, ...short }), /opposite/)
  }
  await assert.rejects(setup({ net: 26 }).review({ ...long, leverage: 20, sizingUsd: 10 }), /limit/)
})

test('no unsigned preview survives a failed simulation or stale data during final source checks', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const failed = setup()
  failed.simulate.err = 'unfilled'
  await assert.rejects(failed.review(), {
    status: 422,
    message: /^No order sent\. Phoenix could not verify a full fill/,
  })
  assert.equal(failed.calls.filter((c) => c.method === 'simulateTransaction').length, 1)
  for (const change of [{ mark: 53.361 }, { liveEnabled: false }, { stale: true }, { markTime: 0 }]) {
    const { current, feed, calls, review } = setup()
    await assert.rejects(
      review(long, async () => {
        assert.equal(calls.at(-1).method, 'simulateTransaction')
        feed.list = async () => ({ markets: [{ ...current, ...change }] })
      }),
    )
  }
  const copy = { ...long, copyId: '0123456789abcdef01234567' }
  const shortLived = setup()
  const expires = Date.now() + 1000
  assert.equal((await shortLived.review(copy, async () => ({ expires }))).expires, expires)
  await assert.rejects(
    shortLived.review(copy, async () => {
      shortLived.feed.list = async () => {
        t.mock.timers.tick(1000)
        return { markets: [shortLived.current] }
      }
      return { expires }
    }),
    { status: 409 },
  )
  const { current, review } = setup()
  await assert.rejects(
    review(long, async () => {
      throw Object.assign(Error('Changed setup'), { status: 409 })
    }),
    { status: 409 },
  )
  await assert.rejects(
    review(long, async () => {
      t.mock.timers.tick(20000)
      current.markTime = Date.now()
    }),
    /cross-margin exposure/,
  )
})

test('rejects altered instructions, wrong account ownership or untrusted SDK metadata before simulation', async () => {
  for (const change of [
    ({ accounts }) => (accounts.conditional = { owner: keys[12], executable: false }),
    ({ metadata }) => (metadata.assetId = 1),
    ({ metadata }) => (metadata.splinePubkey = keys[4]),
    ({ metadata }) => (metadata.marketPubkey = pins.BTC.marketPubkey),
    ({ ixs }) => {
      const build = ixs.buildPlaceMarketOrderFlow
      ixs.buildPlaceMarketOrderFlow = (params) => build({ ...params, minBaseLotsToFill: 1n })
    },
    ({ ixs }) => {
      const build = ixs.buildPlaceMarketOrderFlow
      ixs.buildPlaceMarketOrderFlow = async (params) => {
        const flow = await build(params)
        return { ...flow, instructions: [...flow.instructions, ...flow.instructions] }
      }
    },
    ({ ixs }) => {
      const build = ixs.buildPlacePositionConditionalOrder
      ixs.buildPlacePositionConditionalOrder = (params) =>
        build({ ...params, sizeBaseLots: null, sizePercent: 100 })
    },
    ({ ixs }) => {
      const build = ixs.buildCreateConditionalOrdersAccount
      ixs.buildCreateConditionalOrdersAccount = async (params) => ({
        ...(await build(params)),
        programAddress: keys[12],
      })
    },
  ]) {
    const fx = setup()
    change(fx)
    await assert.rejects(fx.review(), { status: 503 }, String(change))
    assert.ok(!fx.calls.some((c) => c.method === 'simulateTransaction'))
  }
})

test('market eligibility uses the rounded BTC packet for minimum size and tier at every leverage', () => {
  const market = { ...pins.BTC, takerFee: 0.00035 }
  const config = {
    symbol: 'BTC',
    asOf: Date.now(),
    baseLotsDecimals: market.baseLotsDecimals,
    tiers: [
      { maxSizeBaseLots: 1, maxLeverage: 10 },
      { maxSizeBaseLots: 2, maxLeverage: 1 },
    ],
  }
  const exposure = { netBaseLots: 0, collateralUsd: 100 }
  for (const leverage of [1, 2, 3]) {
    const order = {
      ...long,
      symbol: 'BTC',
      entry: 60000.5,
      usd: 6,
      stop: 59000,
      target: 62000,
      ...(leverage > 1 ? { leverage, sizingUsd: 6 / leverage } : {}),
    }
    const quote = normalizeOrder(order, market, order.entry)
    assert.equal(quote.entry, 60000)
    assert.equal(quote.baseLots, '1')
    const sizing = { ...order, leverage, sizingUsd: 6 / leverage }
    checkLeverage(sizing, config, order.entry, exposure, Number(quote.baseLots))
    if (leverage > 1)
      assert.throws(
        () => checkLeverage(sizing, config, order.entry, { ...exposure, netBaseLots: 1 }, 1),
        /limit/,
      )
    assert.throws(() => checkLeverage(sizing, config, order.entry, exposure, 0))
  }
  assert.throws(
    () =>
      normalizeOrder(
        { ...long, symbol: 'BTC', entry: 60000.5, usd: 6, side: 'Short', stop: 62000, target: 59000 },
        market,
        60000.5,
      ),
    /minimum lot/,
  )
})
