import { isAllowedSizing, leverageAtLots, validSizing, type SizingConfig } from './phoenixSizing.js'
import type { Preview, Side } from './model'

export type Exposure = {
  symbol: string
  asOf: number
  grossUsd: number
  netUsd: number
  netBaseLots: number
  collateralUsd: number
}

type Sizing = { usd: number; leverage?: number; sizingUsd?: number; riskUsd?: number }
type Request = Sizing & { symbol: string; side: Side; entry: number }
export const exposureWindow = 20_000

// Multiply whole cents once. Risk budgets bypass this path entirely.
export function orderSizing(amount: number, leverage: number): Sizing {
  const cents = Math.round(amount * 100)
  if (
    amount < 1 ||
    amount !== cents / 100 ||
    !Number.isSafeInteger(leverage) ||
    leverage < 1 ||
    !Number.isSafeInteger(cents * leverage)
  )
    return { usd: 0 }
  return leverage === 1 ? { usd: amount } : { usd: (cents * leverage) / 100, leverage, sizingUsd: amount }
}

export function currentExposure(
  data: Exposure | null | undefined,
  symbol: string,
  now = Date.now(),
): data is Exposure {
  return (
    !!data &&
    data.symbol === symbol &&
    Number.isSafeInteger(data.asOf) &&
    data.asOf > 0 &&
    data.asOf <= now + 5000 &&
    now - data.asOf < exposureWindow &&
    Number.isFinite(data.collateralUsd) &&
    data.collateralUsd > 0 &&
    Number.isFinite(data.grossUsd) &&
    Number.isFinite(data.netUsd) &&
    Math.abs(data.netUsd) <= data.grossUsd &&
    Number.isSafeInteger(data.netBaseLots) &&
    Math.sign(data.netBaseLots) === Math.sign(data.netUsd) &&
    Number.isFinite((data.grossUsd + 100_000) / data.collateralUsd)
  )
}

export function accountLeverage({ grossUsd, netUsd, collateralUsd }: Exposure, side: Side, usd: number) {
  const after = netUsd + (side === 'Long' ? usd : -usd)
  return {
    current: grossUsd / collateralUsd,
    projected: (grossUsd - Math.abs(netUsd) + Math.abs(after)) / collateralUsd,
  }
}

// Check both the quote and the account displayed at consent. A lower poll
// before approval must not leave the original, higher estimate as the only guard.
// 0.10× absorbs small price changes without letting successive increases accumulate.
export function reviewChange(preview: Preview, next: Exposure, atConsent?: Exposure) {
  const { exposure, side, usd } = preview
  if (!preview.leverage || !exposure) return ''
  const after = accountLeverage(next, side, usd)
  for (const baseline of [exposure, atConsent]) {
    if (!baseline) continue
    if (next.netBaseLots !== baseline.netBaseLots) return 'Your open position changed. Refresh the preview.'
    const before = accountLeverage(baseline, side, usd)
    const increase = Math.max(after.current - before.current, after.projected - before.projected)
    if (increase >= 0.1 - 1e-9) return 'Account leverage increased. Refresh the preview.'
  }
  return ''
}

export function newestExposure(previous: Exposure, next: Exposure) {
  return currentExposure(previous, next.symbol) &&
    currentExposure(next, previous.symbol) &&
    previous.asOf > next.asOf
    ? previous
    : next
}

export function newestSizing(previous: SizingConfig, next: SizingConfig) {
  return validSizing(previous, next.symbol) && validSizing(next, previous.symbol) && previous.asOf > next.asOf
    ? previous
    : next
}

export function sizingIssue(
  order: Request,
  config: SizingConfig | undefined,
  live: boolean,
  exposure?: Exposure,
  now = Date.now(),
) {
  const { symbol, leverage, sizingUsd, usd, side, entry } = order
  if (leverage === undefined && sizingUsd === undefined) return ''
  if (
    !leverage ||
    leverage < 2 ||
    !sizingUsd ||
    order.riskUsd !== undefined ||
    !(usd > 0) ||
    orderSizing(sizingUsd, leverage).usd !== usd
  )
    return 'Check the sizing amount and multiplier.'
  if (!config || !validSizing(config, symbol, now))
    return 'Market limits unavailable. Choose 1× or wait for fresh limits.'
  if (live) {
    if (!currentExposure(exposure, symbol, now)) return 'Fresh cross account data is required above 1×.'
    if (sizingUsd > exposure.collateralUsd) return 'Sizing amount exceeds your cross collateral.'
  }
  if (!isAllowedSizing(config, sizingUsd, leverage, entry, side, live, live ? exposure?.netBaseLots : 0))
    return 'This multiplier is unavailable for the position. Change the amount or choose another multiplier.'
  return ''
}

export function requirePaperSizing(request: Pick<Sizing, 'leverage' | 'sizingUsd'>, result: unknown) {
  const receipt = result as { id?: string; leverage?: number; sizingUsd?: number } | null
  if (
    typeof receipt?.id !== 'string' ||
    !receipt.id.trim() ||
    (request.leverage && (receipt.leverage !== request.leverage || receipt.sizingUsd !== request.sizingUsd))
  )
    throw Error('Could not verify the paper size. Check Positions before placing another order.')
}

// In addition to checkedOrder's transaction validation, bind the reviewed
// multiplier to the requested amount and the actual rounded position.
export function requirePreviewSizing(
  request: Request,
  preview: Preview,
  config: SizingConfig | undefined,
  now = Date.now(),
) {
  const { leverage, sizingUsd, side, usd } = request
  if (preview.leverage !== leverage || preview.sizingUsd !== sizingUsd)
    throw Error('The preview does not match your sizing. Request a fresh quote.')
  if (!leverage) return
  const issue = sizingIssue(request, config, true, preview.exposure, now)
  if (issue || !config || !preview.exposure) throw Error(issue)
  const lots = Number(preview.baseLots)
  const resulting = Math.abs(preview.exposure.netBaseLots + (side === 'Long' ? lots : -lots))
  if (
    !Number.isSafeInteger(lots) ||
    lots <= 0 ||
    !Number.isSafeInteger(resulting) ||
    !(preview.usd > 0 && preview.usd <= usd + 1e-6) ||
    usd - preview.usd > preview.usd / lots + 1e-6 ||
    leverage > leverageAtLots(config, resulting)
  )
    throw Error('The rounded order does not match your size or market limit. Review a new quote.')
}
