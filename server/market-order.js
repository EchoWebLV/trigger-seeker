import { isDeepStrictEqual } from 'node:util'
import {
  OrderFlags,
  SelfTradeBehavior,
  buildCreateConditionalOrdersAccountIx,
  buildPlaceMarketOrderIx,
  buildPlacePositionConditionalOrderIx,
  getPhoenixActiveTraderBufferAddress,
  getPhoenixConditionalOrdersAddress,
  getPhoenixGlobalTraderIndexAddress,
  getPhoenixSplineCollectionAddress,
  getPhoenixTraderSubaccountAddress,
} from '@ellipsis-labs/rise'
import { check } from './social.js'
import registry from '../desktop/phoenix-markets.json' with { type: 'json' }
import assetIds from '../desktop/phoenix-asset-ids.json' with { type: 'json' }

const setupFields = ['setupId', 'signalId', 'originalEntry', 'originalStop', 'originalTarget']
const marketFields = new Set([
  'execution',
  'symbol',
  'side',
  'entry',
  'stop',
  'target',
  'usd',
  'leverage',
  'sizingUsd',
  ...setupFields,
  'copyId',
  'address',
])

// Only omission selects the legacy limit path. Never reinterpret a market request
// as paper, a transfer or another kind of order, even on a different route.
export function checkExecution(b, route = 'preview') {
  if (b.execution === undefined) return
  check(route === 'preview' && b.execution === 'market', 'Unsupported order execution.')
  check(b.riskUsd === undefined, 'Dollar risk requires a limit order.')
  check(
    Object.keys(b).every((key) => marketFields.has(key)),
    'Unexpected market order fields.',
  )
  if (setupFields.some((key) => b[key] !== undefined)) {
    check(
      b.copyId === undefined && setupFields.every((key) => b[key] !== undefined),
      'Use the complete current setup for this ticket.',
      409,
    )
  }
}

export function checkMarketMark(b, quote, mark) {
  const d = b.side === 'Long' ? 1 : -1
  const inside = ({ stop, target }) => (mark - stop) * d > 0 && (target - mark) * d > 0
  check(
    Math.abs(mark / b.entry - 1) <= 0.003 + 1e-12 &&
      (quote.limit - mark) * d >= 0 &&
      inside(b) &&
      inside(quote),
    'The Phoenix mark moved. Review the current price and exits before trying again.',
    409,
  )
}

export async function buildMarketEntry(client, rpc, program, order, exits, priceInTicksLimit) {
  const { authority, symbol, side, numBaseLots } = order
  const orderbook = registry[symbol].marketPubkey
  const account = { authority, traderPdaIndex: 0, traderSubaccountIndex: 0 }
  const traderAccount = await getPhoenixTraderSubaccountAddress({
    authority,
    traderPdaIndex: 0,
    subaccountIndex: 0,
    phoenixProgramAddress: program,
  })
  const traderConditionalOrders = await getPhoenixConditionalOrdersAddress({
    traderAccount,
    phoenixProgramAddress: program,
  })
  const { value } = await rpc
    .getAccountInfo(traderConditionalOrders, {
      commitment: 'confirmed',
      encoding: 'base64',
      dataSlice: { offset: 0, length: 0 },
    })
    .send({ abortSignal: AbortSignal.timeout(3500) })
  check(
    value === null || (value?.owner === program && value.executable === false),
    'Unable to verify your Phoenix conditional orders account.',
    503,
  )
  const createsAccount = value === null
  const [create, flow, position, splineCollection, index, buffer] = await Promise.all([
    createsAccount && client.ixs.buildCreateConditionalOrdersAccount({ ...account, capacity: 32 }),
    client.ixs.buildPlaceMarketOrderFlow({
      ...order,
      priceInTicksLimit,
      minBaseLotsToFill: numBaseLots,
      isReduceOnly: false,
    }),
    client.ixs.buildPlacePositionConditionalOrder({
      ...account,
      symbol,
      ...exits,
      sizeBaseLots: numBaseLots,
    }),
    getPhoenixSplineCollectionAddress(orderbook, program),
    getPhoenixGlobalTraderIndexAddress(0, program),
    getPhoenixActiveTraderBufferAddress(0, program),
  ])

  // Check all instruction bytes and account roles against independently pinned
  // inputs. The exchange cache must never supply an extra step or redirect a leg.
  const accounts = {
    programAddress: program,
    payer: authority,
    traderWallet: authority,
    traderAccount,
    traderConditionalOrders,
    orderbook,
    splineCollection,
    perpAssetMap: '2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC',
    globalTraderIndex: [index],
    activeTraderBuffer: [buffer],
  }
  const expected = [
    buildPlaceMarketOrderIx({
      ...accounts,
      trader: authority,
      orderPacket: {
        side,
        priceInTicks: priceInTicksLimit,
        numBaseLots,
        numQuoteLots: null,
        minBaseLotsToFill: numBaseLots,
        minQuoteLotsToFill: 1n,
        selfTradeBehavior: SelfTradeBehavior.Abort,
        matchLimit: null,
        clientOrderId: 0n,
        lastValidSlot: null,
        orderFlags: OrderFlags.None,
        cancelExisting: false,
      },
    }),
    buildPlacePositionConditionalOrderIx({
      ...accounts,
      assetId: assetIds[symbol],
      ...exits,
      sizeBaseLots: numBaseLots,
      sizePercent: null,
    }),
  ]
  const instructions = [...flow.instructions, position]
  if (createsAccount) {
    expected.unshift(buildCreateConditionalOrdersAccountIx({ ...accounts, capacity: 32 }))
    instructions.unshift(create)
  }
  check(isDeepStrictEqual(instructions, expected), 'Unexpected Phoenix market instructions.', 503)
  return { instructions, createsAccount }
}
