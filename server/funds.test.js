import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import bs58 from 'bs58'
import {
  createSolanaRpcFromTransport,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from '@solana/kit'
import {
  ACCOUNT_DISCRIMINANTS,
  getPhoenixTraderSubaccountAddress,
  getPhoenixTraderTokenAccountAddress,
  MarginType,
  Side,
  SPL_TOKEN_PROGRAM_ADDRESS,
  USDC_MINT_ADDRESS,
} from '@ellipsis-labs/rise'
import wires from '../seeker/app/src/test/resources/funds-wire.json' with { type: 'json' }
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }
import { program } from './phoenix.js'
import { createFunds } from './funds.js'
import { phoenixMint } from './funds-account.js'

// Offline test doubles only. Registration uses a throwaway key and a fixture
// blockhash. No private keys, signed bytes or network transports in fixtures.
const [registration, activation, deposit, withdraw, long, short] = wires
const quote = (value) => ({ value, ui: String(value / 1e6), decimals: 6 })
const bank = (owner, bytes) => ({ owner, executable: false, data: [bytes.toString('base64'), 'base64'] })
const signature = bs58.encode(Buffer.alloc(64, 5))
function message(wire) {
  const tx = getTransactionDecoder().decode(Buffer.from(wire.preview.transaction, 'base64'))
  return decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(tx.messageBytes))
}
function token(owner, mint, amount, delegated = 0n) {
  const bytes = Buffer.alloc(165)
  bytes.set(bs58.decode(mint))
  bytes.set(bs58.decode(owner), 32)
  bytes.writeBigUInt64LE(amount, 64)
  bytes[108] = 1
  if (delegated) {
    bytes[72] = 1
    bytes.writeBigUInt64LE(delegated, 121)
  }
  return bank(SPL_TOKEN_PROGRAM_ADDRESS, bytes)
}

async function setup(wire = deposit) {
  const pair = generateKeyPairSync('ed25519')
  const onboard = wire.request.action === 'register'
  const address = onboard
    ? bs58.encode(pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
    : wire.preview.address
  const pda = await getPhoenixTraderSubaccountAddress({
    authority: address,
    traderPdaIndex: 0,
    subaccountIndex: 0,
  })
  const ata = await getPhoenixTraderTokenAccountAddress(address, USDC_MINT_ADDRESS)
  const ph = await getPhoenixTraderTokenAccountAddress(address, phoenixMint)
  const user = { id: 'u', address }
  const sessions = new Map([
    ['main', user],
    ['other', user],
    ['guest', { id: 'g', address: '' }],
  ])
  const calls = []
  const now = Date.now()
  const clock = { unixTimestamp: Math.floor(now / 1000), slot: 1111 }
  const time = Buffer.alloc(40)
  time.writeBigUInt64LE(BigInt(clock.slot))
  time.writeBigInt64LE(BigInt(clock.unixTimestamp), 32)
  const queue = Buffer.alloc(144)
  queue.set(ACCOUNT_DISCRIMINANTS.WITHDRAW_QUEUE_HEADER)
  queue.writeBigUInt64LE(500000n, 64)
  queue.writeBigUInt64LE(500000n, 72)
  const trader = Buffer.alloc(5500)
  trader.set(ACCOUNT_DISCRIMINANTS.TRADER)
  trader.set(bs58.decode(pda), 24)
  trader.set(bs58.decode(address), 56)
  trader[96] = onboard ? 0 : 16
  const accounts = [
    bank('Sysvar1111111111111111111111111111111111111', time),
    { lamports: 1e9 },
    token(address, USDC_MINT_ADDRESS, 10_000_000n),
    wire === registration ? null : bank(program, trader),
    bank(program, queue),
    null,
  ]
  const cross = {
    subaccountIndex: 0,
    collateral: '20000000',
    positions: [],
    orders: [],
    margin: {
      effectiveCollateral: quote(20000000),
      initialMargin: quote(0),
      withdrawableQuoteCollateral: quote(20000000),
      effectiveCollateralForWithdrawals: quote(20000000),
      unsettledFundingOwed: quote(0),
      positions: {},
    },
  }
  if (onboard) {
    cross.collateral = '0'
    for (const k of Object.keys(cross.margin)) if (k !== 'positions') cross.margin[k] = quote(0)
  }
  const state = {
    slot: 1110,
    slotIndex: 1,
    traderPdaIndex: 0,
    authority: address,
    snapshot: {
      capabilities: { state: onboard ? 'uninitialized' : 'active' },
      subaccounts: [{ subaccountIndex: 1 }, cross],
    },
  }
  const { symbol = 'SOL', mark = 60, netBaseLots } = wire.request
  if (netBaseLots) {
    cross.positions.push({ symbol, basePositionLots: String(netBaseLots) })
    cross.margin.positions[symbol] = {
      positionValue: quote(Math.round((netBaseLots * mark * 1e6) / 10 ** pins[symbol].baseLotsDecimals)),
    }
  }
  const market = { symbol, ...pins[symbol], marketStatus: 'active', isolatedOnly: false, takerFee: 0.00035 }
  const stats = { symbol, timestamp_ms: BigInt(now), mark_price: mark }
  const { instructions, lifetimeConstraint } = message(wire)
  const flow = async (input) => {
    calls.push(input)
    if (input.priceInTicksLimit)
      new DataView(instructions[0].data.buffer, instructions[0].data.byteOffset).setBigUint64(
        11,
        input.priceInTicksLimit,
        true,
      )
    return { instructions }
  }
  const metadata = {
    traderPda: pda,
    txFeePayer: address,
    traderOnboarder: 'EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z',
    includeRegisterTrader: wire === registration,
    maxPositions: 128,
  }
  const client = {
    api: {
      traders: () => ({
        getTraderStateSnapshot: async (owner, options) => {
          calls.push({ owner, options })
          return state
        },
      }),
      markets: () => ({
        getMarket: async () => market,
        getMarkets: async () => [{ symbol: 'UNKNOWN', baseLotsDecimals: 1, tickSize: 10 }],
        getLatestMarketStats: async () => stats,
      }),
      exchange: () => ({
        buildRegisterIxs: async (input) => {
          calls.push(input)
          const oldPda = instructions.at(-1).accounts[5].address
          return {
            ...metadata,
            instructions: instructions.map((ix) => ({
              programId: ix.programAddress,
              data: [...ix.data],
              keys: ix.accounts.map((a) => ({
                pubkey: a.address === oldPda ? pda : a.address === wire.preview.address ? address : a.address,
                isSigner: a.role >= 2,
                isWritable: a.role % 2 === 1,
              })),
            })),
          }
        },
      }),
    },
    ixs: { buildDepositIxs: flow, buildWithdrawIxs: flow, buildPlaceMarketOrderFlow: flow },
  }
  const fee = onboard ? 10000 : 5000
  const rent = wire === registration ? 30000000 : wire === deposit ? 2039280 : 0
  const simulation = {
    err: null,
    fee,
    preBalances: [1e9, 20000],
    postBalances: [1e9 - fee - rent, 20000],
    accounts: [
      token(address, USDC_MINT_ADDRESS, wire === deposit ? 0n : 14543210n),
      token(address, phoenixMint, 0n),
    ],
  }
  const options = { status: null }
  const rpc = createSolanaRpcFromTransport(async ({ payload }) => {
    const { id, jsonrpc, method } = payload
    calls.push(payload)
    const context = { slot: clock.slot }
    let value
    if (method === 'getMultipleAccounts') value = accounts
    else if (method === 'getAccountInfo') value = { data: { parsed: { type: 'clock', info: clock } } }
    else if (method === 'getLatestBlockhash') value = lifetimeConstraint
    else if (method === 'simulateTransaction') {
      options.onSimulate?.()
      value = simulation
    } else if (method === 'getSignatureStatuses') value = [options.status]
    else throw Error('Unexpected RPC method')
    return { id, jsonrpc, result: { context, value } }
  })
  const submissions = []
  const request = async (url, init) => {
    const payload = JSON.parse(init.body)
    const signature = bs58.encode(Buffer.from(payload.transaction, 'base64').subarray(1, 65))
    submissions.push({ url, redirect: init.redirect, payload })
    return { ok: true, json: async () => ({ ...metadata, signature, ...options.response }) }
  }
  const funds = createFunds({ client, rpc, store: { session: (key) => sessions.get(key) }, request })
  const read = () => funds('phoenix-account', 'main')
  const review = (req = wire.request) => funds('phoenix-intent', 'main', req)
  const submit = (transaction, session = 'main') => funds('phoenix-register', session, { transaction })
  const signed = async () => {
    const data = Buffer.from((await review()).transaction, 'base64')
    data.set(sign(null, data.subarray(129), pair.privateKey), 1)
    return data
  }
  return {
    funds,
    read,
    review,
    submit,
    signed,
    address,
    pda,
    ata,
    ph,
    clock,
    accounts,
    queue,
    state,
    cross,
    market,
    stats,
    options,
    simulation,
    sessions,
    calls,
    submissions,
    client,
    metadata,
    instructions,
  }
}

test('wallet session required for every route, including receipt and registration forwarding', async () => {
  const { funds, calls, submissions } = await setup()
  for (const name of ['account', 'receipt', 'intent', 'register']) {
    await assert.rejects(funds('phoenix-' + name, 'invalid'), { status: 401 })
    await assert.rejects(funds('phoenix-' + name, 'guest'), { status: 403 })
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(submissions, [])
})

test('a missing wallet, USDC ATA and trader resolve to empty only on a fresh confirmed bank', async () => {
  const { read, review, accounts, calls, address, ata, pda, ph, clock } = await setup(registration)
  accounts[1] = accounts[2] = null
  assert.deepEqual(await read(), {
    address,
    asOf: clock.unixTimestamp * 1000,
    registered: false,
    walletSol: 0,
    walletUsd: 0,
    collateralUsd: 0,
    availableUsd: 0,
    withdrawableUsd: 0,
    positions: [],
    openOrders: 0,
  })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].params[0].slice(1), [
    address,
    ata,
    pda,
    '3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K',
    ph,
  ])
  assert.equal(calls[0].params[1].commitment, 'confirmed')
  await assert.rejects(review(), /Add SOL/)
  accounts[1] = { lamports: 1e9 }
  await assert.rejects(review(deposit.request), { status: 409 })
  accounts[3] = undefined
  await assert.rejects(read(), { status: 503 })
})

test('private account retains positions even without surplus and bounds withdrawal by settled quote', async () => {
  const { read, cross, clock, address } = await setup(long)
  cross.orders = [{ orders: [{}, {}] }]
  cross.positions.push({ symbol: 'UNKNOWN', basePositionLots: '-1' })
  cross.margin.positions.UNKNOWN = { positionValue: quote(-3e6) }
  cross.margin.initialMargin = quote(5000000)
  cross.collateral = '10000000'
  cross.margin.unsettledFundingOwed = quote(-1e6)
  assert.deepEqual(await read(), {
    address,
    asOf: clock.unixTimestamp * 1000,
    registered: true,
    walletSol: 1,
    walletUsd: 10,
    collateralUsd: 20,
    availableUsd: 15,
    withdrawableUsd: 9,
    withdrawFeeUsd: 0.5,
    openOrders: 2,
    positions: [
      { symbol: 'SOL', size: 0.56, netBaseLots: 56, mark: 60 },
      { symbol: 'UNKNOWN', size: 0.1, netBaseLots: -1, mark: 30 },
    ],
  })
  for (const effective of [0, -5]) {
    cross.margin.effectiveCollateral = quote(effective)
    cross.margin.withdrawableQuoteCollateral = quote(0)
    const account = await read()
    assert.equal(account.positions.length, 2)
    assert.equal(account.availableUsd, 0)
    assert.equal(account.collateralUsd, 0)
  }
})

test('private holdings use signed quote basis per market at the snapshot mark, even between ticks', async () => {
  const { read, cross, calls, client } = await setup(short)
  client.api.markets = () => assert.fail('Unexpected market lookup')
  cross.positions[0].virtualQuotePositionLots = '26000000'
  cross.positions.push({
    symbol: 'SOL',
    basePositionLots: '43',
    virtualQuotePositionLots: '-25797900',
    entryPriceTicks: '6000',
    entryPriceUsd: '60',
  })
  cross.margin.positions.SOL = { positionValue: quote(25800000) }
  cross.margin.unrealizedPnl = quote(-397900)
  cross.margin.unsettledFundingOwed = quote(-1000000)
  assert.deepEqual((await read()).positions, [
    { symbol: 'BTC', netBaseLots: -4, size: 0.0004, mark: 66000, entryUsd: 65000, unrealizedPnlUsd: -0.4 },
    {
      symbol: 'SOL',
      netBaseLots: 43,
      size: 0.43,
      mark: 60,
      entryUsd: 25.7979 / 0.43,
      unrealizedPnlUsd: 0.0021,
    },
  ])
  assert.deepEqual(
    calls.map((c) => c.method ?? c.options),
    ['getMultipleAccounts', { traderPdaIndex: 0 }, 'getAccountInfo'],
  )
  cross.margin.positions.SOL.positionValue = quote(25795700)
  cross.margin.unrealizedPnl = quote(-402200)
  const sol = (await read()).positions[1]
  assert.equal(sol.mark, 59.99)
  assert.equal(sol.entryUsd, 25.7979 / 0.43)
  assert.equal(sol.unrealizedPnlUsd, -0.0022)
})

test('small gains, losses and breakeven refresh across size and side changes, flat positions disappear', async () => {
  const { read, cross } = await setup()
  for (const [netBaseLots, basis, entryUsd, unrealizedPnlUsd] of [
    [1, -119999, 0.119999, 0.000001],
    [2, -240000, 0.12, 0],
    [-1, 119999, 0.119999, -0.000001],
    [-1, 120001, 0.120001, 0.000001],
  ]) {
    cross.positions = [
      { symbol: 'DOGE', basePositionLots: String(netBaseLots), virtualQuotePositionLots: String(basis) },
    ]
    cross.margin.positions.DOGE = { positionValue: quote(netBaseLots * 120000) }
    assert.deepEqual((await read()).positions, [
      { symbol: 'DOGE', netBaseLots, size: Math.abs(netBaseLots), mark: 0.12, entryUsd, unrealizedPnlUsd },
    ])
  }
  cross.positions = [{ symbol: 'DOGE', basePositionLots: '0', virtualQuotePositionLots: '0' }]
  cross.margin.positions.DOGE = { positionValue: quote(0) }
  assert.deepEqual((await read()).positions, [])
})

test('entry uses base units for negative lot decimals and read-only markets', async () => {
  const { read, cross } = await setup()
  cross.positions = [
    { symbol: 'PUMP', basePositionLots: '1', virtualQuotePositionLots: '-125000' },
    { symbol: 'UNKNOWN', basePositionLots: '-1', virtualQuotePositionLots: '3100000' },
  ]
  cross.margin.positions.PUMP = { positionValue: quote(123400) }
  cross.margin.positions.UNKNOWN = { positionValue: quote(-3000000) }
  assert.deepEqual((await read()).positions, [
    {
      symbol: 'PUMP',
      netBaseLots: 1,
      size: 100,
      mark: 0.001234,
      entryUsd: 0.00125,
      unrealizedPnlUsd: -0.0016,
    },
    { symbol: 'UNKNOWN', netBaseLots: -1, size: 0.1, mark: 30, entryUsd: 31, unrealizedPnlUsd: 0.1 },
  ])
})

test('missing or malformed basis leaves a usable holding and never enters a close review', async () => {
  const { read, cross, review, sessions } = await setup(long)
  cross.margin.unrealizedPnl = quote(0)
  for (const basis of [undefined, null, -33600000, '0', '33600000', '-1.5', '-2e7', '-9007199254740992']) {
    cross.positions[0].virtualQuotePositionLots = basis
    assert.deepEqual((await read()).positions, [{ symbol: 'SOL', size: 0.56, netBaseLots: 56, mark: 60 }])
  }
  const withoutBasis = await review()
  cross.positions[0].virtualQuotePositionLots = '-33600000'
  const close = await review()
  assert.equal(close.transaction, withoutBasis.transaction)
  assert.ok(!('entryUsd' in close) && !('unrealizedPnlUsd' in close))
  const pending = read()
  sessions.set('main', { id: 'u', address: program })
  await assert.rejects(pending, { status: 401 })
})

test('bad snapshots, stale chain data, wrong token owner, missing fee or upstream outage never imply an empty trader', async () => {
  for (const change of [
    ({ accounts }) => accounts.pop(),
    ({ accounts }) => (accounts[3].owner = 'other'),
    ({ accounts }) => (accounts[2] = token(program, USDC_MINT_ADDRESS, 10n)),
    ({ accounts, address }) => (accounts[2] = token(address, phoenixMint, 10n)),
    ({ accounts }) => (accounts[4] = null),
    ({ clock }) => clock.slot++,
    ({ state }) => (state.slot -= 30),
    ({ state }) => (state.authority = program),
    ({ cross }) => delete cross.margin.initialMargin,
    ({ cross }) => (cross.marginError = 'private'),
    ({ cross }) => (cross.positions = []),
    ({ client }) =>
      (client.api.traders = () => {
        throw Object.assign(Error('private'), { status: 404 })
      }),
  ]) {
    const f = await setup(long)
    change(f)
    await assert.rejects(f.read(), (e) => e.status === 503 && !e.message.includes('private'), String(change))
  }
})

test('rejects unknown fields, destinations, invalid amounts and positions before any external request', async () => {
  const { review, calls } = await setup()
  for (const request of [
    {},
    { action: 'pay' },
    { ...registration.request, address: 'a' },
    { ...withdraw.request, to: 'any' },
    ...['1', 0, null, -1, 1e-7, 1.0000001, Infinity, Number.MAX_SAFE_INTEGER].map((amountUsd) => ({
      action: 'deposit',
      amountUsd,
    })),
    { ...long.request, netBaseLots: 0 },
    { ...long.request, netBaseLots: 1.5 },
    { ...long.request, mark: '60' },
    { ...long.request, amountUsd: 1 },
    { ...long.request, entryUsd: 60, unrealizedPnlUsd: 0 },
    { ...long.request, symbol: 'UNKNOWN' },
  ]) {
    await assert.rejects(review(request), { status: 400 })
  }
  assert.deepEqual(calls, [])
})

test('deposit and withdrawal enforce exact micro-USDC to the wallet ATAs and preview network cost and rent', async () => {
  for (const wire of [deposit, withdraw]) {
    const { review, calls, ata, ph, address } = await setup(wire)
    const result = await review()
    assert.equal(result.transaction, wire.preview.transaction)
    assert.equal(result.feeLamports, 5000)
    assert.equal(result.rentLamports, wire === deposit ? 2039280 : 0)
    assert.equal(result.feeUsd, wire === deposit ? 0 : 0.5)
    assert.deepEqual(
      calls.find((c) => c.amount),
      wire === deposit
        ? { authority: address, amount: 10000000n }
        : { authority: address, amount: 4543210n, withFee: true },
    )
    assert.equal(calls.at(-1).method, 'simulateTransaction')
    assert.deepEqual(calls.at(-1).params, [
      result.transaction,
      {
        sigVerify: false,
        commitment: 'confirmed',
        encoding: 'base64',
        minContextSlot: 1111n,
        accounts: { addresses: [ata, ph], encoding: 'base64' },
      },
    ])
    assert.ok(result.expires > Date.now() && result.expires - Date.now() <= 45_000)
  }
})

test('insufficient funds, queues, stale sessions and unexpected simulation effects are blocked', async () => {
  const d = await setup(deposit)
  await assert.rejects(d.review({ ...deposit.request, amountUsd: 10.000001 }), { status: 422 })
  const w = await setup(withdraw)
  w.cross.margin.withdrawableQuoteCollateral = quote(5043209)
  await assert.rejects(w.review(), { status: 422 })
  w.cross.margin.withdrawableQuoteCollateral = quote(5043210)
  await w.review()
  w.queue.writeBigUInt64LE(1n, 56)
  w.accounts[4] = bank(program, w.queue)
  await assert.rejects(w.review(), { status: 409 })
  for (const change of [
    ({ simulation }) => (simulation.err = 'private'),
    ({ simulation }) => delete simulation.err,
    ({ simulation }) => delete simulation.fee,
    ({ simulation }) => (simulation.postBalances[0] = 1e9),
    ({ simulation }) => delete simulation.accounts,
    ({ simulation, address }) => (simulation.accounts[0] = token(address, USDC_MINT_ADDRESS, 14543209n)),
    ({ simulation, address }) => (simulation.accounts[1] = token(address, phoenixMint, 123n)),
    ({ simulation, address }) => (simulation.accounts[1] = token(address, phoenixMint, 0n, 4543210n)),
    ({ options, sessions }) => (options.onSimulate = () => sessions.delete('main')),
  ]) {
    const f = await setup(withdraw)
    change(f)
    await assert.rejects(
      f.review(),
      (e) => [401, 422, 503].includes(e.status) && !e.message.includes('private'),
      String(change),
    )
  }
})

test('whole reduce-only IOC with exact conservative 1% limit for a long, short and negative lot decimals', async () => {
  for (const [wire, ticks] of [
    [long, 5940],
    [short, 66660],
    [wires.at(-1), 12217],
  ]) {
    const { review, calls, address } = await setup(wire)
    const result = await review()
    const { symbol, netBaseLots } = wire.request
    assert.equal(result.limitTicks, ticks)
    assert.equal(result.netBaseLots, netBaseLots)
    assert.ok(result.feeUsd > 0 && result.expires - Date.now() <= 20000)
    const lots = BigInt(Math.abs(netBaseLots))
    assert.deepEqual(
      calls.find((c) => c.numBaseLots),
      {
        authority: address,
        symbol,
        side: netBaseLots > 0 ? Side.Ask : Side.Bid,
        marginType: MarginType.Cross,
        numBaseLots: lots,
        minBaseLotsToFill: lots,
        priceInTicksLimit: BigInt(ticks),
        isReduceOnly: true,
        subaccountIndex: 0,
        pdaIndex: 0,
      },
    )
  }
})

test('stale or changed lots, prices, market, signer or packet are refused before simulation', async () => {
  for (const change of [
    ({ cross }) => {
      cross.positions[0].basePositionLots = '55'
      cross.margin.positions.SOL.positionValue = quote(33000000)
    },
    ({ cross }) => {
      cross.positions[0].basePositionLots = '-56'
      cross.margin.positions.SOL.positionValue = quote(-33600000)
    },
    ({ market }) => (market.isolatedOnly = true),
    ({ market }) => (market.marketStatus = 'halted'),
    ({ market }) => (market.marketPubkey = pins.BTC.marketPubkey),
    ({ stats }) => (stats.mark_price = 61),
    ({ stats }) => (stats.timestamp_ms -= 20000n),
    ({ stats }) => (stats.symbol = 'BTC'),
    ({ instructions }) => (instructions[0].data[63] = 0),
    ({ instructions }) => (instructions[0].accounts[3].address = program),
  ]) {
    const f = await setup(long)
    change(f)
    await assert.rejects(f.review(), (e) => [409, 503].includes(e.status), String(change))
    assert.ok(!f.calls.some((c) => c.method === 'simulateTransaction'))
  }
  const f = await setup(long)
  await assert.rejects(f.review({ ...long.request, netBaseLots: 1 }), { status: 409 })
  await assert.rejects(f.review({ ...long.request, mark: 60.001 }), { status: 409 })
  await assert.rejects(f.review({ ...long.request, mark: 55 }), { status: 409 })
})

test('registration accepts only a user-signed issued message, for the current session, once', async () => {
  for (const wire of [registration, activation]) {
    const { signed, submit, review, address, calls, submissions } = await setup(wire)
    await assert.rejects(submit('AAAA'), { status: 409 })
    const data = await signed()
    assert.deepEqual(
      calls.find((c) => c.txFeePayer),
      { traderAuthority: address, txFeePayer: address, maxPositions: 128 },
    )
    assert.equal(calls.at(-1).method, 'simulateTransaction')
    const transaction = data.toString('base64')
    await assert.rejects(submit(transaction, 'other'), { status: 409 })
    for (const offset of [1, 65, 129, data.length - 1]) {
      const altered = Buffer.from(data)
      altered[offset] ^= 1
      await assert.rejects(submit(altered.toString('base64')), { status: offset === 1 ? 403 : 409 })
    }
    await assert.rejects(submit(transaction + ' '), { status: 400 })
    assert.equal(submissions.length, 0)
    const pending = submit(transaction)
    await assert.rejects(submit(transaction), { status: 409 })
    assert.deepEqual(await pending, { signature: bs58.encode(data.subarray(1, 65)) })
    assert.equal(submissions.length, 1)
    assert.equal(submissions[0].url, 'https://perp-api.phoenix.trade/v1/exchange/send-register-ixs')
    assert.equal(submissions[0].redirect, 'error')
    assert.ok(submissions[0].payload.transaction === transaction)
    assert.equal(submissions[0].payload.traderAuthority, address)
    assert.equal(submissions[0].payload.txFeePayer, address)
    await assert.rejects(review(), { status: 409 })
  }
})

test('registration refuses mismatched builder, simulated onboarder debit or unverified submission result', async () => {
  for (const change of [
    ({ metadata }) => (metadata.traderOnboarder = program),
    ({ metadata }) => (metadata.includeRegisterTrader = false),
    ({ simulation }) => simulation.postBalances[1]--,
    ({ instructions }) => (instructions[0].data[8] = 32),
  ]) {
    const f = await setup(registration)
    change(f)
    await assert.rejects(f.review(), { status: 503 })
    assert.deepEqual(f.submissions, [])
  }
  const f = await setup(registration)
  f.options.response = { signature }
  const signed = (await f.signed()).toString('base64')
  await assert.rejects(f.submit(signed), /status is unknown/)
  await assert.rejects(f.submit(signed), { status: 409 })
  assert.equal(f.submissions.length, 1)
})

test('expired registration and slow simulation cannot escape the review deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await setup(registration)
  const data = await f.signed()
  t.mock.timers.tick(45000)
  await assert.rejects(f.submit(data.toString('base64')), { status: 409 })
  assert.deepEqual(f.submissions, [])
  const d = await setup(deposit)
  d.options.onSimulate = () => t.mock.timers.tick(20000)
  await assert.rejects(d.review(), { status: 503 })
})

test('receipts remain pending until confirmation and never return RPC payload data', async () => {
  const { funds, options, calls } = await setup()
  const poll = (sig = signature) => funds('phoenix-receipt', 'main', sig)
  for (const s of ['bad', signature + '0', '1'.repeat(65)]) await assert.rejects(poll(s), { status: 400 })
  assert.deepEqual(calls, [])
  assert.deepEqual(await poll(), { state: 'pending' })
  for (const [confirmationStatus, state] of [
    ['processed', 'pending'],
    ['confirmed', 'confirmed'],
    ['finalized', 'confirmed'],
  ]) {
    options.status = { confirmationStatus, err: null }
    assert.deepEqual(await poll(), { state })
  }
  options.status.err = { private: 'details' }
  assert.deepEqual(await poll(), { state: 'failed' })
  delete options.status.err
  await assert.rejects(poll(), { status: 503 })
})
