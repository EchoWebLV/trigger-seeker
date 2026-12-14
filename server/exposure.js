import { QUOTE_DECIMALS, quoteLotsToUsd } from '@ellipsis-labs/rise'
import { isAddress } from '@solana/kit'
import { check, validSymbol } from './social.js'

const clockAddress = 'SysvarC1ock11111111111111111111111111111111'
const unavailable = 'Fresh Phoenix cross-margin exposure unavailable. Check your account and try again.'
const requireData = (condition) => check(condition, unavailable, 503)

export function requireFreshExposure({ asOf }, now = Date.now()) {
  requireData(Number.isSafeInteger(asOf) && asOf > 0 && asOf <= now + 5000 && now - asOf < 20000)
}

// Use the network clock after the venue read. A new HTTP response can still
// contain an old snapshot, and a lagging RPC node can report an old slot.
async function checkSlot(rpc, slot) {
  requireData(Number.isSafeInteger(slot) && slot > 0)
  const { context, value } = await rpc
    .getAccountInfo(clockAddress, { commitment: 'processed', encoding: 'jsonParsed' })
    .send({ abortSignal: AbortSignal.timeout(3500) })
  const { type, info } = value.data.parsed
  requireData(
    type === 'clock' &&
      typeof info.slot === 'bigint' &&
      info.slot === context.slot &&
      typeof info.unixTimestamp === 'bigint',
  )
  const at = Number(info.unixTimestamp) * 1000
  const now = Date.now()
  const lag = info.slot - BigInt(slot)
  requireData(lag >= 0n && lag <= 20n && now - at < 10000 && at <= now + 5000)
  return at
}

export function quoteLots(amount) {
  requireData(
    amount?.decimals === QUOTE_DECIMALS &&
      Number.isSafeInteger(amount.value) &&
      typeof amount.ui === 'string' &&
      /^-?\d+(?:\.\d{1,6})?$/.test(amount.ui) &&
      Number(amount.ui) === quoteLotsToUsd(amount.value),
  )
  return amount.value
}

// Cross position values are signed quote lots. Match both directions of the
// join so a partial response can never masquerade as an empty portfolio.
function totals(account, symbol) {
  const { positions, margin, marginError } = account
  const values = margin?.positions
  requireData(
    marginError === undefined &&
      Array.isArray(positions) &&
      values &&
      typeof values === 'object' &&
      !Array.isArray(values),
  )
  const collateral = quoteLots(margin.effectiveCollateral)
  const sizes = new Map()
  for (const row of positions) {
    const key = row.symbol
    requireData(
      typeof key === 'string' &&
        key.length &&
        key.trim() === key &&
        !sizes.has(key) &&
        (key === symbol || key.toUpperCase() !== symbol) &&
        typeof row.basePositionLots === 'string' &&
        /^-?\d+$/.test(row.basePositionLots),
    )
    const size = Number(row.basePositionLots)
    requireData(Number.isSafeInteger(size) && (!size || Object.hasOwn(values, key)))
    sizes.set(key, size)
  }
  let gross = 0,
    net = 0
  for (const [key, detail] of Object.entries(values)) {
    const value = quoteLots(detail.positionValue)
    // Markets with resting orders alone can have a zero-value margin row.
    requireData(Math.sign(sizes.get(key) ?? 0) === Math.sign(value))
    gross += Math.abs(value)
    requireData(Number.isSafeInteger(gross))
    if (key === symbol) net = value
  }
  return {
    collateralUsd: quoteLotsToUsd(collateral),
    grossUsd: quoteLotsToUsd(gross),
    netUsd: quoteLotsToUsd(net),
    netBaseLots: sizes.get(symbol) ?? 0,
  }
}

// A trader with no available collateral still needs to see every position
// and be able to fund or reduce it. New market and leveraged entries require a surplus.
export async function readCrossSnapshot(client, address, rpc, symbol) {
  const started = Date.now()
  const state = await client.api.traders().getTraderStateSnapshot(address, { traderPdaIndex: 0 })
  requireData(
    state.authority === address &&
      state.traderPdaIndex === 0 &&
      Number.isSafeInteger(state.slotIndex) &&
      state.slotIndex >= 0 &&
      Array.isArray(state.snapshot.subaccounts),
  )
  const accounts = new Map()
  for (const account of state.snapshot.subaccounts) {
    const index = account.subaccountIndex
    requireData(Number.isSafeInteger(index) && index >= 0 && !accounts.has(index))
    accounts.set(index, account)
  }
  const account = accounts.get(0)
  requireData(account)
  const amounts = totals(account, symbol)
  const asOf = Math.min(started, await checkSlot(rpc, state.slot))
  requireFreshExposure({ asOf })
  return { account, state, asOf, amounts }
}

export async function readExposure(client, user, symbol, rpc) {
  check(user, 'Reconnect to Trigger', 401)
  check(
    typeof user.address === 'string' && isAddress(user.address),
    'Sign in with a Solana wallet first',
    403,
  )
  validSymbol(symbol)
  try {
    const { asOf, amounts } = await readCrossSnapshot(client, user.address, rpc, symbol)
    requireData(amounts.collateralUsd > 0)
    return { symbol, asOf, ...amounts }
  } catch {
    // Upstream errors can include the wallet, raw account data or RPC URL.
    check(false, unavailable, 503)
  }
}
