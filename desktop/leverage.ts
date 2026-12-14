import { isAllowedSizing, leverageAtLots, validSizing, type SizingConfig } from './phoenixSizing.js'
import type { Preview, Side } from './model'
import markets from './phoenix-markets.json' with { type: 'json' }
import { marketLotsFor } from './risk.ts'

export type Exposure = {
  symbol: string
  asOf: number
  grossUsd: number
  netUsd: number
  netBaseLots: number
  collateralUsd: number
}

type Sizing = { usd: number; leverage?: number; sizingUsd?: number; riskUsd?: number }
type Request = Sizing & { symbol: string; side: Side; entry: number; execution?: 'market' }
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
export function reviewChange(
  preview: Pick<Preview, 'execution' | 'leverage' | 'exposure' | 'side' | 'usd'>,
  next: Exposure,
  atConsent?: Exposure,
) {
  const { exposure, side, usd } = preview
  if ((!preview.leverage && !preview.execution) || !exposure) return ''
  const action = preview.execution ? 'Check the ticket again.' : 'Refresh the preview.'
  const after = accountLeverage(next, side, usd)
  for (const baseline of [exposure, atConsent]) {
    if (!baseline) continue
    if (next.netBaseLots !== baseline.netBaseLots) return 'Your open position changed. ' + action
    const before = accountLeverage(baseline, side, usd)
    const increase = Math.max(after.current - before.current, after.projected - before.projected)
    if (increase >= 0.1 - 1e-9) return 'Account leverage increased. ' + action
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
  const market = order.execution === 'market'
  const base = leverage === undefined && sizingUsd === undefined
  if (base && !market) return ''
  const multiple = base ? 1 : leverage
  const amount = base ? usd : sizingUsd
  if (
    (market && !live) ||
    !multiple ||
    (!base && multiple < 2) ||
    !amount ||
    order.riskUsd !== undefined ||
    !(usd > 0) ||
    orderSizing(amount, multiple).usd !== usd
  )
    return 'Check the sizing amount and multiplier.'
  if (
    !config ||
    !validSizing(config, symbol, now) ||
    (market && markets[symbol as keyof typeof markets]?.baseLotsDecimals !== config.baseLotsDecimals)
  )
    return market
      ? 'Waiting for fresh Phoenix limits.'
      : 'Market limits unavailable. Choose 1× or wait for fresh limits.'
  if (live) {
    if (!currentExposure(exposure, symbol, now))
      return market
        ? 'Waiting for fresh Phoenix positions.'
        : 'Fresh cross account data is required above 1×.'
    if (market && (side === 'Long' ? exposure.netBaseLots < 0 : exposure.netBaseLots > 0))
      return 'Close the opposite position in your Phoenix account before opening this side.'
    if (amount > exposure.collateralUsd) return 'Sizing amount exceeds your cross collateral.'
  }
  const lots = market ? marketLotsFor(symbol, side, entry, amount)(multiple) : undefined
  if (!isAllowedSizing(config, amount, multiple, entry, side, live, live ? exposure?.netBaseLots : 0, lots))
    return base
      ? 'Check the amount against the minimum Phoenix order size.'
      : 'This multiplier is unavailable for the position. Change the amount or choose another multiplier.'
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
  if (
    preview.execution !== request.execution ||
    preview.leverage !== leverage ||
    preview.sizingUsd !== sizingUsd
  )
    throw Error('The preview does not match your sizing. Request a fresh quote.')
  if (!leverage && !request.execution) return
  const issue = sizingIssue(request, config, true, preview.exposure, now)
  if (issue || !config || !preview.exposure) throw Error(issue)
  const lots = Number(preview.baseLots)
  const resulting = Math.abs(preview.exposure.netBaseLots + (side === 'Long' ? lots : -lots))
  if (
    !Number.isSafeInteger(lots) ||
    lots <= 0 ||
    (request.execution === 'market' && lots !== marketLotsFor(request.symbol, side, request.entry, usd)(1)) ||
    !Number.isSafeInteger(resulting) ||
    !(preview.usd > 0 && preview.usd <= usd + 1e-6) ||
    usd - preview.usd > preview.usd / lots + 1e-6 ||
    (leverage ?? 1) > leverageAtLots(config, resulting)
  )
    throw Error('The rounded order does not match your size or market limit. Review a new quote.')
}
