import markets from './phoenix-markets.json' with { type: 'json' }
import assets from './rwa-markets.json' with { type: 'json' }

export type Holding = {
  symbol: string
  netBaseLots: number
  size: number
  mark: number
  entryUsd?: number
  unrealizedPnlUsd?: number
}
export type PhoenixAccount = {
  address: string
  asOf: number
  registered: boolean
  walletUsd: number
  walletSol: number
  collateralUsd: number
  availableUsd: number
  withdrawableUsd: number
  withdrawFeeUsd?: number
  positions: Holding[]
  openOrders: number
}
export type FundsRequest =
  | { action: 'register' }
  | { action: 'deposit' | 'withdraw'; amountUsd: number }
  | { action: 'close'; symbol: string; netBaseLots: number; mark: number }

export type FundsPreview = FundsRequest & {
  address: string
  transaction: string
  expires: number
  feeLamports: number
  rentLamports: number
  feeUsd: number
  limitTicks?: number
  limit?: number
}

const positive = (n: number) => Number.isFinite(n) && n > 0
const nonnegative = (n: number) => Number.isFinite(n) && n >= 0
export function currentAccount(
  data: PhoenixAccount | null | undefined,
  address: string,
  now = Date.now(),
): data is PhoenixAccount {
  return (
    !!data &&
    !!address &&
    data.address === address &&
    Number.isSafeInteger(data.asOf) &&
    data.asOf > 0 &&
    data.asOf <= now + 5000 &&
    now - data.asOf < 20_000 &&
    typeof data.registered === 'boolean' &&
    [data.walletUsd, data.walletSol, data.collateralUsd, data.availableUsd, data.withdrawableUsd].every(
      nonnegative,
    ) &&
    (data.withdrawFeeUsd === undefined || nonnegative(data.withdrawFeeUsd)) &&
    Number.isSafeInteger(data.openOrders) &&
    data.openOrders >= 0 &&
    Array.isArray(data.positions) &&
    data.positions.every(
      (p) =>
        p &&
        typeof p.symbol === 'string' &&
        p.symbol.trim() &&
        Number.isSafeInteger(p.netBaseLots) &&
        p.netBaseLots !== 0 &&
        positive(p.mark) &&
        positive(p.size),
    ) &&
    new Set(data.positions.map((p) => p.symbol)).size === data.positions.length &&
    (data.registered ||
      !(
        data.collateralUsd ||
        data.availableUsd ||
        data.withdrawableUsd ||
        data.positions.length ||
        data.openOrders
      ))
  )
}

// Unrecognized contracts still contribute to the cross account. Only display
// a Close action where the local registry can bind size to the signed lots.
export function canClose(p: Holding) {
  const market = markets[p.symbol as keyof typeof markets]
  return (
    Object.hasOwn(markets, p.symbol) &&
    assets[p.symbol as keyof typeof assets]?.liveEnabled !== false &&
    Math.abs(p.size * 10 ** market.baseLotsDecimals - Math.abs(p.netBaseLots)) < 1e-5
  )
}

const micros = (n: number) => Math.round(n * 1e6)
export function transferAmount(input: string) {
  if (!/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(input)) return 0
  const n = Number(input)
  if (!positive(n) || !Number.isSafeInteger(micros(n)) || micros(n) / 1e6 !== n) return 0
  const [whole, fraction = ''] = input.split('.')
  return BigInt(whole + fraction.padEnd(6, '0')) === BigInt(micros(n)) ? n : 0
}
export function shortfall(amount: number, available: number) {
  if (!positive(amount) || !nonnegative(available) || amount <= available) return 0
  return Math.max(0, micros(amount) - Math.floor(available * 1e6 + 1e-7)) / 1e6
}
export function maxWithdrawal(a: PhoenixAccount, fee = a.withdrawFeeUsd ?? 0) {
  return Math.max(0, Math.floor(a.withdrawableUsd * 1e6 + 1e-7) - Math.ceil(fee * 1e6 - 1e-7)) / 1e6
}

// Recheck the intended action against the snapshot, including just before dispatch.
export function accountIssue(
  a: PhoenixAccount,
  request: FundsRequest,
  preview?: FundsPreview,
  sizingAmount = 0,
) {
  if (a.walletSol <= 0) return 'Add SOL to your wallet for network fees and account rent.'
  if (preview && a.walletSol < (preview.feeLamports + preview.rentLamports) / 1e9)
    return 'You need more SOL in your wallet for the estimated network fee and rent.'
  if (request.action === 'register') return a.registered ? 'This wallet already has a Phoenix account.' : ''
  if (!a.registered) return 'Set up your Phoenix account first.'
  if (request.action === 'close') {
    const position = a.positions.find((p) => p.symbol === request.symbol)
    if (!position || position.netBaseLots !== request.netBaseLots || !canClose(position))
      return 'Your position changed. Review it again in your Phoenix account.'
    if (!positive(request.mark) || Math.abs(position.mark / request.mark - 1) > 0.0025)
      return 'The mark moved. Review a new close price.'
    return ''
  }
  if (!positive(request.amountUsd) || transferAmount(String(request.amountUsd)) !== request.amountUsd)
    return 'Enter a positive USDC amount with up to six decimal places.'
  if (request.action === 'deposit') {
    if (sizingAmount > 0 && shortfall(sizingAmount, a.availableUsd) !== request.amountUsd)
      return 'Available margin changed. Review the updated deposit.'
    return request.amountUsd > a.walletUsd ? 'You need more USDC in this wallet or a smaller deposit.' : ''
  }
  if (preview && a.withdrawFeeUsd !== undefined && preview.feeUsd !== a.withdrawFeeUsd)
    return 'The withdrawal fee changed. Review a new quote.'
  if (request.amountUsd > maxWithdrawal(a, preview?.feeUsd))
    return 'This exceeds the estimated amount you can withdraw after fees.'
  return ''
}
