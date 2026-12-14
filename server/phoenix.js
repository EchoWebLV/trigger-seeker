import {
  Side,
  MarginType,
  usdToQuoteLots,
  baseUnitsToBaseLotsWithMarketParams as lots,
  baseLotsToBaseUnits as units,
  priceUsdToTicksWithMarketParams as ticks,
  ticksToUsdWithMarketParams as price,
  buildTakeProfitStopLossTriggerOrders as brackets,
} from '@ellipsis-labs/rise'
import {
  compileTransaction,
  createTransactionMessage,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  getBase64EncodedWireTransaction,
  pipe,
} from '@solana/kit'
import { check, validSymbol, checkRisk, orderSizing, requireSizing, checkLeverage } from './social.js'
import { createHash } from 'node:crypto'
import { marketSizing, tradingSession } from './sessions.js'
import { readExposure, requireFreshExposure } from './exposure.js'
import { freshQuote } from './freshness.js'
import { checkExecution, checkMarketMark, buildMarketEntry } from './market-order.js'
import assetIds from '../desktop/phoenix-asset-ids.json' with { type: 'json' }
import assets from '../desktop/rwa-markets.json' with { type: 'json' }
import registry from '../desktop/phoenix-markets.json' with { type: 'json' }

export const program = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih'
export const rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'
export function normalizeOrder(b, m, mark) {
  checkExecution(b)
  const market = b.execution === 'market'
  const multiplier = orderSizing(b)
  const direction = b.side === 'Long' ? 1 : -1
  check(
    ['Long', 'Short'].includes(b.side) &&
      [b.entry, b.stop, b.target, b.usd].every((v) => Number.isFinite(v) && v > 0),
    'Invalid order parameters',
  )
  check(b.usd >= 1 && b.usd <= 100000, 'Order size must be $1 to $100,000')
  check(
    Number.isFinite(mark) && mark > 0 && (market || Math.abs(1 - b.entry / mark) < 0.15),
    'Check the current Phoenix mark and limit price before continuing.',
  )
  const entryTicks = ticks(b.entry, m, direction === 1 ? 'floor' : 'ceil'),
    stopTicks = ticks(b.stop, m, 'nearest'),
    targetTicks = ticks(b.target, m, 'nearest')
  check(
    [entryTicks, stopTicks, targetTicks].every((n) => n > 0n && Number.isSafeInteger(Number(n))),
    'Choose valid prices for this market.',
  )
  const entry = price(entryTicks, m),
    stop = price(stopTicks, m),
    target = price(targetTicks, m)
  const inside = (p, sl, tp) => (p - sl) * direction > 0 && (tp - p) * direction > 0
  check(
    inside(entry, stop, target),
    'Choose distinct stop and target levels on the correct sides of the entry.',
  )
  let execution
  if (market) {
    check(b.usd === Math.round(b.usd * 100) / 100, 'Enter a USD amount in whole cents.')
    // Round toward the reference so the worst fill is never more than 30 bps away.
    const limitTicks = direction === 1 ? (entryTicks * 1003n) / 1000n : (entryTicks * 997n + 999n) / 1000n
    const limit = price(limitTicks, m)
    check(
      Number.isSafeInteger(Number(limitTicks)) &&
        (limit - b.entry) * direction >= 0 &&
        [b.entry, entry, limit].every(
          (level) => inside(level, b.stop, b.target) && inside(level, stop, target),
        ),
      'Keep the stop and target outside the reference and the worst entry price.',
    )
    execution = { execution: 'market', limitTicks: String(limitTicks), limit }
    checkMarketMark(b, { limit, stop, target }, mark)
  } else {
    check(
      (entry - mark) * direction <= 0,
      'This limit would cross the mark. Wait for the setup, or choose a passive entry.',
    )
  }
  // One base lot costs entryTicks * tickSize quote lots for every decimal scale.
  const baseLots = market ? usdToQuoteLots(b.usd) / (entryTicks * BigInt(m.tickSize)) : lots(b.usd / entry, m)
  const size = units(baseLots, m.baseLotsDecimals)
  check(
    size > 0 && Number.isSafeInteger(Number(baseLots)),
    'Amount is below the minimum lot for this market.',
  )
  checkRisk(b, entry, stop, size)
  return {
    ...multiplier,
    ...execution,
    side: b.side,
    symbol: b.symbol,
    entry,
    target,
    stop,
    size,
    entryTicks: String(entryTicks),
    stopTicks: String(stopTicks),
    targetTicks: String(targetTicks),
    baseLots: String(baseLots),
    usd: size * entry,
    fee: size * entry * m.takerFee,
  }
}

async function buildLimitEntry(client, order, exits, entryTicks, spec) {
  const flow = await client.ixs.buildPlaceLimitOrderWithConditionalsFlow({
    ...order,
    priceInTicks: entryTicks,
    ...exits,
  })
  check(
    flow.instructions.length <= 2 && flow.instructions.every((ix) => ix.programAddress === program),
    'Unexpected order instructions',
  )
  check(flow.instructions.at(-1)?.accounts?.[8]?.address === spec.marketPubkey, 'Incorrect Phoenix market')
  return { instructions: flow.instructions, createsAccount: !!flow.named.createConditionalOrdersAccount }
}

export async function buildOrder(client, authority, b, mark, rpc = createSolanaRpc(rpcUrl)) {
  validSymbol(b.symbol)
  const requested = Date.now()
  const market = await client.api.markets().getMarket(b.symbol)
  check(
    market.marketStatus === 'active' && market.isolatedOnly === false,
    'Market unavailable for cross margin.',
  )
  const session = tradingSession(b.symbol, market)
  check(session.liveEnabled, session.liveReason, 503)
  const spec = registry[b.symbol]
  check(
    spec && market.symbol === b.symbol && Object.entries(spec).every(([key, v]) => v === market[key]),
    'Phoenix changed this market. Update the market registry before using live orders.',
    503,
  )
  const direct = b.execution === 'market'
  if (direct) {
    check(b.address === undefined || b.address === authority, 'The wallet changed.', 409)
    check(
      Object.hasOwn(assetIds, b.symbol) &&
        market.assetId === assetIds[b.symbol] &&
        Number.isFinite(market.takerFee) &&
        market.takerFee >= 0,
      'Phoenix market terms changed. Refresh your order.',
      503,
    )
  }
  const quote = normalizeOrder(b, market, mark)
  const numBaseLots = BigInt(quote.baseLots)
  if (quote.leverage || direct) {
    const config = requireSizing(marketSizing(b.symbol, market, requested), b.symbol)
    const exposure = await readExposure(client, { address: authority }, b.symbol, rpc)
    if (direct)
      check(
        b.side === 'Long' ? exposure.netBaseLots >= 0 : exposure.netBaseLots <= 0,
        'An opposite Phoenix position is open. Manage it before opening a new market order.',
        409,
      )
    const sizing = quote.leverage ? b : { ...b, sizingUsd: b.usd, leverage: 1 }
    checkLeverage(sizing, config, b.entry, exposure, Number(numBaseLots))
    quote.exposure = exposure
  }
  const side = b.side === 'Long' ? Side.Bid : Side.Ask
  const order = {
    authority,
    symbol: b.symbol,
    side,
    numBaseLots,
    marginType: MarginType.Cross,
    subaccountIndex: 0,
    pdaIndex: 0,
  }
  const exits = brackets({
    primarySide: side,
    stopLossPrice: BigInt(quote.stopTicks),
    takeProfitPrice: BigInt(quote.targetTicks),
    slippageBps: 100,
  })
  const { instructions, createsAccount } = direct
    ? await buildMarketEntry(client, rpc, program, order, exits, BigInt(quote.limitTicks))
    : await buildLimitEntry(client, order, exits, BigInt(quote.entryTicks), spec)
  const { value: block } = await rpc
    .getLatestBlockhash({ commitment: 'confirmed' })
    .send({ abortSignal: AbortSignal.timeout(5500) })
  const msg = pipe(
    createTransactionMessage({ version: 'legacy' }),
    (m) => setTransactionMessageFeePayer(authority, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(block, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  )
  const unsigned = compileTransaction(msg)
  check(
    Object.keys(unsigned.signatures).length === 1 && authority in unsigned.signatures,
    'Unexpected signer',
  )
  const transaction = getBase64EncodedWireTransaction(unsigned)
  check(
    Buffer.byteLength(transaction, 'base64') <= 1232,
    'This order requires a larger transaction. Open Phoenix to continue.',
  )
  return {
    transaction,
    ...quote,
    address: authority,
    expires: quote.exposure ? quote.exposure.asOf + 20000 : Date.now() + 30000,
    createsAccount,
  }
}

function checkPreviewMarket(symbol, market, strict) {
  const now = Date.now()
  check(
    Number.isFinite(market?.mark) &&
      market.mark > 0 &&
      Number.isSafeInteger(market.markTime) &&
      now - market.markTime < 20000 &&
      market.markTime <= now + 5000,
    'Live Phoenix mark unavailable. Try again shortly.',
    503,
  )
  if (assets[symbol] || strict) {
    check(market.liveEnabled === true, market.liveReason || 'Phoenix session unavailable.', 503)
    check(freshQuote(market, now), 'Waiting for fresh CoinGecko data', 503)
  }
}

export async function preview(feed, user, b, rpc = createSolanaRpc(rpcUrl), recheckSource) {
  check(user.address, 'Sign in with a Solana wallet first', 403)
  validSymbol(b.symbol)
  checkExecution(b)
  const direct = b.execution === 'market'
  const latest = async () => (await feed.list()).markets.find((m) => m.symbol === b.symbol)
  try {
    const market = await latest()
    checkPreviewMarket(b.symbol, market, direct || b.leverage)
    const result = await buildOrder(feed.client, user.address, b, market.mark, rpc)
    // Only the wallet can sign. Simulation checks registration, collateral and program constraints.
    if (result.exposure) requireFreshExposure(result.exposure)
    const { value, context } = await rpc
      .simulateTransaction(result.transaction, {
        encoding: 'base64',
        commitment: 'confirmed',
        sigVerify: false,
      })
      .send({ abortSignal: AbortSignal.timeout(5500) })
    check(
      value.err === null,
      direct
        ? 'No order sent. Phoenix could not verify a full fill within the price limit. Check liquidity, USDC margin and SOL for fees and rent.'
        : 'No order sent. Check Phoenix registration, USDC margin, order size and SOL for fees.',
      422,
    )
    const source = await recheckSource?.()
    // A feed row is a point-in-time copy. Read the stream again after simulation
    // and any source checks before handing a market packet back to the client.
    const current = direct ? await latest() : market
    checkPreviewMarket(b.symbol, current, direct || b.leverage)
    if (direct) {
      checkMarketMark(b, result, current.mark)
      const slot = typeof context?.slot === 'bigint' ? Number(context.slot) : context?.slot
      if (Number.isSafeInteger(slot) && slot > 0) result.receiptSlot = slot
      if (b.copyId !== undefined || b.setupId !== undefined) {
        check(
          Number.isSafeInteger(source?.expires) && source.expires > Date.now(),
          'The setup or copied position expired. Review it again.',
          409,
        )
        result.expires = Math.min(result.expires, source.expires)
      }
    }
    if (result.exposure) requireFreshExposure(result.exposure)
    return result
  } catch (e) {
    if (e.status && e.status < 600 && e.status >= 400 && e.constructor === Error) throw e
    throw Object.assign(Error('Phoenix could not prepare this order. Check your account and try again.'), {
      status: 503,
    })
  }
}

function toPosition(raw, events, verifiedAt) {
  const exited = Math.abs(Number(raw.exitSize))
  const size = Math.abs(Number(raw.entrySize)) - exited,
    closed = raw.status === 'closed'
  // Phoenix reports volume-weighted entry and exit across the position's lifetime.
  // Compute the exited flow on that same basis, adding only realized net costs.
  const cash = !exited
    ? 0
    : exited * (Number(raw.avgExitPrice) - Number(raw.avgEntryPrice)) * (raw.side === 'long' ? 1 : -1)
  const realized = Number.isFinite(Number(raw.realizedPnl))
    ? cash + Number(raw.netPnl) - Number(raw.realizedPnl)
    : Number(raw.netPnl)
  return {
    id: 'px-' + createHash('sha256').update(raw.positionId).digest('hex').slice(0, 32),
    origin: raw.positionId,
    symbol: raw.marketSymbol,
    side: raw.side === 'long' ? 'Long' : 'Short',
    size: closed ? Number(raw.peakSize) : Math.abs(size),
    entry: Number(raw.avgEntryPrice),
    mark: closed ? Number(raw.avgExitPrice) : 0,
    pnl: Number(raw.netPnl),
    realized,
    opened: Date.parse(raw.openedAt),
    closed: closed ? Date.parse(raw.closedAt) : 0,
    status: closed ? 'Closed' : 'Open',
    mode: 'phoenix',
    closeReason: raw.closeReason,
    verifiedAt,
    signature: '',
    events: events
      .filter((e) => e.kind !== 'funding')
      .map((e) => ({
        time: Date.parse(e.timestamp),
        text:
          (e.liquidated
            ? 'Liquidated'
            : { open: 'Opened', increase: 'Added', reduce: 'Reduced', close: 'Closed' }[e.kind] ||
              'Updated') +
          ' ' +
          Number(e.tradeSize) +
          ' ' +
          raw.marketSymbol +
          (e.price ? ' at $' + Number(e.price) : ''),
      })),
  }
}

export async function syncWallet(
  client,
  store,
  user,
  symbol,
  { refresh = false, verified, positionId } = {},
) {
  validSymbol(symbol)
  check(user.address, 'Connect your wallet to share Phoenix trades.', 403)
  const api = client.api.positions()
  const verifiedAt = Date.now()
  const current = store
    .all('SELECT body FROM position WHERE uid=? AND symbol=?', user.id, symbol)
    .map((row) => JSON.parse(row.body))
    .filter((p) => p.mode === 'phoenix' && !p.closed && (positionId === undefined || p.id === positionId))
  // Consent applies only to currently open positions for one symbol. Refresh by ID,
  // so unrelated account activity elsewhere never becomes a new public position.
  const source =
    refresh || positionId !== undefined
      ? []
      : (
          await api.getUserPositions(user.address, {
            traderPdaIndex: 0,
            marketSymbol: symbol,
            status: 'open',
            limit: 100,
          })
        ).data
  for (const p of current)
    if (!source.some((s) => s.positionId === p.origin)) {
      const updated = await api.getUserPosition(user.address, p.origin, 0)
      if (updated?.positionId === p.origin) source.push(updated)
    }
  const positions = await Promise.all(
    source
      .filter(
        (r) =>
          typeof r.positionId === 'string' &&
          r.positionId.length > 0 &&
          r.marketSymbol === symbol &&
          r.userPubkey === user.address &&
          r.complete &&
          ['long', 'short'].includes(r.side) &&
          (r.status === 'open' || (r.status === 'closed' && current.some((p) => p.origin === r.positionId))),
      )
      .map(async (raw) => {
        const { data } = await api.getUserPositionEvents(user.address, raw.positionId, {
          traderPdaIndex: 0,
          limit: 100,
        })
        return toPosition(raw, data, verifiedAt)
      }),
  )
  const openIds = new Set()
  for (const p of positions) {
    const row = store.one('SELECT body,uid FROM position WHERE id=?', p.id)
    if (row && row.uid !== user.id) continue
    const previous = row && JSON.parse(row.body)
    if (
      previous?.closed ||
      (previous && (previous.origin !== p.origin || previous.symbol !== p.symbol || previous.side !== p.side))
    )
      continue
    if (
      ![p.entry, p.size, p.opened].every((v) => Number.isFinite(v) && v > 0) ||
      !Number.isFinite(p.pnl) ||
      !Number.isFinite(p.realized) ||
      (p.status === 'Closed' && !(p.closed >= p.opened && Number.isFinite(p.mark) && p.mark > 0))
    )
      continue
    if (previous?.signalId)
      Object.assign(p, {
        signalId: previous.signalId,
        setupId: previous.setupId,
        linkedAt: previous.linkedAt,
      })
    if (!p.closed) openIds.add(p.id)
    verified?.add(p.id)
    store.transaction(() => {
      store.savePosition(user.id, p)
      if (p.closed) store.notifyExit(user, p)
      else if (!previous || p.size !== previous.size)
        store.notify(
          user,
          p.symbol,
          (previous ? 'updated' : 'shared') + ' a Phoenix ' + p.side.toLowerCase() + ' on ' + symbol + '.',
        )
    })
  }
  return { ok: true, count: openIds.size }
}
