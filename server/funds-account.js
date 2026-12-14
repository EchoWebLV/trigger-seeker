import {
  baseLotsToBaseUnits,
  decodeTokenAccount,
  decodeTrader,
  decodeWithdrawQueueHeader,
  getPhoenixTraderSubaccountAddress,
  getPhoenixTraderTokenAccountAddress,
  quoteLotsToUsd,
  SPL_TOKEN_PROGRAM_ADDRESS,
  TokenAccountState,
  USDC_MINT_ADDRESS,
  ticksToUsdWithMarketParams,
} from '@ellipsis-labs/rise'
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }
import { quoteLots, readCrossSnapshot, requireFreshExposure } from './exposure.js'
import { program } from './phoenix.js'
import { check } from './social.js'

const clock = 'SysvarC1ock11111111111111111111111111111111'
const queue = '3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K'
export const phoenixMint = 'PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A'
const positive = (v) => Number.isFinite(v) && v > 0

function bytes(account, owner) {
  check(account.owner === owner && account.executable === false && account.data[1] === 'base64')
  const data = Buffer.from(account.data[0], 'base64')
  check(data.toString('base64') === account.data[0])
  return data
}

function safeAmount(value) {
  check(typeof value === 'bigint' && value >= 0n && Number.isSafeInteger(Number(value)))
  return Number(value)
}

export function walletToken(ata, address, mint) {
  const data = bytes(ata, SPL_TOKEN_PROGRAM_ADDRESS)
  check(data.length === 165)
  const token = decodeTokenAccount(data)
  check(token.owner === address && token.mint === mint && token.state === TokenAccountState.Initialized)
  return token
}

// The margin engine values a position as signed base lots * ticks * tick size.
// Use that slot's price. Never silently omit a contract outside our registry.
function holding(row, margin, spec) {
  const { symbol } = row
  const netBaseLots = Number(row.basePositionLots)
  const value = quoteLots(margin.positions[symbol].positionValue)
  check(
    Number.isInteger(spec?.baseLotsDecimals) &&
      Math.abs(spec.baseLotsDecimals) <= 18 &&
      Number.isSafeInteger(spec.tickSize) &&
      spec.tickSize > 0,
  )
  const size = baseLotsToBaseUnits(Math.abs(netBaseLots), spec.baseLotsDecimals)
  const ticks = value / netBaseLots / spec.tickSize
  check(Number.isSafeInteger(ticks) && ticks > 0)
  const mark = ticksToUsdWithMarketParams(ticks, spec)
  check(positive(mark) && positive(size))
  const position = { symbol, netBaseLots, size, mark }

  // The HTTP snapshot's margin.unrealizedPnl covers the whole subaccount.
  // Match Rise's per-market math in signed quote lots. The open basis can
  // fall between ticks, so the rounded entryPriceTicks loses precision.
  const raw = row.virtualQuotePositionLots
  if (typeof raw !== 'string' || !/^-?\d+$/.test(raw)) return position
  const basis = Number(raw)
  if (!Number.isSafeInteger(basis) || Math.sign(basis) !== -Math.sign(netBaseLots)) return position
  return {
    ...position,
    entryUsd: quoteLotsToUsd(Math.abs(basis)) / size,
    unrealizedPnlUsd: quoteLotsToUsd(value + basis),
  }
}

async function crossBalances(client, account) {
  const { margin, positions, orders } = account
  const effective = quoteLots(margin.effectiveCollateral)
  const initial = quoteLots(margin.initialMargin)
  const withdrawal = quoteLots(margin.withdrawableQuoteCollateral)
  const quoteCap = quoteLots(margin.effectiveCollateralForWithdrawals)
  check(typeof account.collateral === 'string' && /^-?\d+$/.test(account.collateral))
  const settled = Number(account.collateral) + quoteLots(margin.unsettledFundingOwed)
  check(Number.isSafeInteger(settled) && initial >= 0 && withdrawal >= 0 && Array.isArray(orders))
  let openOrders = 0
  for (const group of orders) {
    check(Array.isArray(group.orders))
    openOrders += group.orders.length
  }
  const active = positions.filter((row) => Number(row.basePositionLots) !== 0)
  const specs = new Map(Object.entries(pins))
  // HTTP snapshots can omit basePositionUnits. Resolve unsupported contracts
  // from a single public metadata read, for display only.
  if (active.some((row) => !specs.has(row.symbol))) {
    const markets = await client.api.markets().getMarkets()
    for (const { symbol } of active) {
      if (specs.has(symbol)) continue
      const matches = markets.filter((m) => m.symbol === symbol)
      check(matches.length === 1)
      specs.set(symbol, matches[0])
    }
  }
  return {
    collateralUsd: quoteLotsToUsd(Math.max(0, effective)),
    availableUsd: quoteLotsToUsd(Math.max(0, effective - initial)),
    withdrawableUsd: quoteLotsToUsd(Math.max(0, Math.min(withdrawal, quoteCap, settled))),
    positions: active.map((row) => holding(row, margin, specs.get(row.symbol))),
    openOrders,
  }
}

export async function readPhoenixAccount(client, address, rpc) {
  const started = Date.now()
  try {
    const [traderPda, usdcAta, phAta] = await Promise.all([
      getPhoenixTraderSubaccountAddress({
        authority: address,
        traderPdaIndex: 0,
        subaccountIndex: 0,
        phoenixProgramAddress: program,
      }),
      getPhoenixTraderTokenAccountAddress(address, USDC_MINT_ADDRESS),
      getPhoenixTraderTokenAccountAddress(address, phoenixMint),
    ])
    // One bank for existence, wallet balances, the clock and protocol fee.
    // The slice covers the trader and avoids fetching the full withdrawal queue.
    const { context, value } = await rpc
      .getMultipleAccounts([clock, address, usdcAta, traderPda, queue, phAta], {
        commitment: 'confirmed',
        encoding: 'base64',
        dataSlice: { offset: 0, length: 8192 },
      })
      .send({ abortSignal: AbortSignal.timeout(4500) })
    check(Array.isArray(value) && value.length === 6)
    const [sysvar, wallet, ata, trader, queueAccount, ph] = value
    const time = bytes(sysvar, 'Sysvar1111111111111111111111111111111111111')
    const at = Number(time.readBigInt64LE(32)) * 1000
    check(
      context.slot > 0n &&
        time.readBigUInt64LE(0) === context.slot &&
        Date.now() - at < 10000 &&
        at <= Date.now() + 5000,
    )
    const cash = ata === null ? 0n : walletToken(ata, address, USDC_MINT_ADDRESS).amount
    const wrapped = ph === null ? null : walletToken(ph, address, phoenixMint)
    const account = {
      address,
      asOf: Math.min(started, at),
      registered: false,
      walletSol: wallet === null ? 0 : safeAmount(wallet.lamports) / 1e9,
      walletUsd: quoteLotsToUsd(safeAmount(cash)),
      collateralUsd: 0,
      availableUsd: 0,
      withdrawableUsd: 0,
      positions: [],
      openOrders: 0,
    }
    const result = {
      account,
      traderPda,
      usdcAta,
      phAta,
      cash,
      wrapped,
      missing: trader === null,
      slot: context.slot,
    }
    // Only an explicit null at the derived PDA establishes a missing trader.
    // In particular, a Phoenix 404 on an existing account is an outage.
    if (trader !== null) {
      const decoded = decodeTrader(bytes(trader, program))
      check(
        decoded.key === traderPda &&
          decoded.authority === address &&
          decoded.traderPdaIndex === 0 &&
          decoded.traderSubaccountIndex === 0,
      )
      const cross = await readCrossSnapshot(client, address, rpc)
      check(BigInt(cross.state.slot) >= decoded.sequenceNumber.lastUpdateSlot)
      account.asOf = Math.min(account.asOf, cross.asOf)
      const balances = await crossBalances(client, cross.account)
      const capabilities = cross.account.capabilities ?? cross.state.snapshot.capabilities
      if (capabilities.state === 'uninitialized') {
        // Registration may have created the PDA but not activated it yet.
        check(
          !(decoded.state.flags & 16) &&
            !balances.positions.length &&
            !balances.openOrders &&
            !balances.collateralUsd &&
            !balances.withdrawableUsd &&
            Number(cross.account.collateral) === 0,
        )
      } else {
        check(['cold', 'active', 'reduceOnly', 'frozen'].includes(capabilities.state))
        const header = decodeWithdrawQueueHeader(bytes(queueAccount, program))
        const fee = Math.max(safeAmount(header.withdrawalFee), safeAmount(header.enqueuingFee))
        result.queued = header.totalQueuedAmount !== 0n
        Object.assign(account, balances, { registered: true, withdrawFeeUsd: quoteLotsToUsd(fee) })
      }
    }
    requireFreshExposure(account)
    return result
  } catch {
    check(false, 'Could not verify your wallet and Phoenix balances. Refresh before continuing.', 503)
  }
}
