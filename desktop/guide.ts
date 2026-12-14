import type { Setup } from './model'
import { isAllowedSizing, validSizing, type SizingConfig } from './phoenixSizing.js'
import pins from './phoenix-markets.json' with { type: 'json' }
import { marketLotsFor } from './risk.ts'

export const strengths = ['Base', 'Moderate', 'Strong', 'Very strong'] as const
export type LeverageGuide = {
  strength: (typeof strengths)[number]
  leverage: number | null
  cap: 'stop' | 'market' | 'both' | null
  reason: string
  stopPct: number
  expires: number
}

// Keep optional estimates separate from setup eligibility. A missing or
// inconsistent guide must never disable the ordinary ticket.
export function readGuide(plan: Setup, symbol: string, price: number, now = Date.now()) {
  const { leverageGuide: guide, entry, limit, stop, target, side } = plan
  if (
    !guide ||
    !Object.hasOwn(pins, symbol) ||
    typeof plan.name !== 'string' ||
    plan.id !== symbol + '-' + plan.name.toLowerCase() ||
    plan.status !== 'Triggered' ||
    typeof plan.signalId !== 'string' ||
    !plan.signalId.trim() ||
    !Number.isSafeInteger(plan.started) ||
    plan.started <= 0 ||
    plan.started > now + 5000 ||
    !Number.isSafeInteger(plan.expires) ||
    !Number.isSafeInteger(guide.expires) ||
    guide.expires <= Math.max(now, plan.started) ||
    guide.expires > Math.min(plan.expires, now + 65_000) ||
    !['Long', 'Short'].includes(side) ||
    ![price, entry, limit, stop, target].every((n) => Number.isFinite(n) && n > 0) ||
    entry !== Number(price.toPrecision(7))
  )
    return
  const direction = side === 'Long' ? 1 : -1
  if ((entry - limit) * direction < 0 || (limit - stop) * direction <= 0 || (target - entry) * direction <= 0)
    return

  const { strength, reason, leverage, cap, stopPct } = guide
  const band = strengths.indexOf(strength)
  const upper = 4 + band * 2
  const distance = (n: number) => (100 * Math.abs(n - stop)) / n
  // The signal entry is rounded. Include full spot and remove only float
  // noise at the exact 6% boundary, just as in the server's calculation.
  const actual = Number(Math.max(distance(entry), distance(price), distance(limit)).toPrecision(12))
  if (
    band < 0 ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 200 ||
    /[\p{Cc}\p{Cf}]/u.test(reason) ||
    (cap !== null && !['stop', 'market', 'both'].includes(cap)) ||
    !Number.isFinite(stopPct) ||
    stopPct <= 0 ||
    Math.abs(actual - stopPct) > 1e-10
  )
    return
  if (leverage === null) return cap ? guide : undefined
  if (
    !Number.isSafeInteger(leverage) ||
    leverage < 3 ||
    leverage > 10 ||
    (cap ? leverage >= upper : leverage < upper - 1 || leverage > upper) ||
    Math.max(actual, stopPct) * leverage > 6 + 1e-10
  )
    return
  return guide
}

// Recheck the individual multiplier, including any existing net lots.
// The slider maximum alone does not ensure every smaller order is valid.
export function allowsGuide(
  plan: Setup,
  config: SizingConfig | undefined,
  amount: number,
  live: boolean,
  netBaseLots: number,
  now = Date.now(),
  price = plan.entry,
  marketMark?: number,
) {
  const multiple = plan.leverageGuide?.leverage
  if (!multiple || !config || !validSizing(config, config.symbol, now)) return false
  const pin = pins[config.symbol as keyof typeof pins]
  const lots = (usd: number) =>
    live && marketMark !== undefined
      ? marketLotsFor(config.symbol, plan.side, marketMark, usd)(multiple)
      : undefined
  return (
    !!pin &&
    config.baseLotsDecimals === pin.baseLotsDecimals &&
    plan.id === config.symbol + '-' + plan.name.toLowerCase() &&
    isAllowedSizing(config, 10, multiple, plan.limit, plan.side, true, 0, lots(10)) &&
    isAllowedSizing(config, 10, multiple, price, plan.side, false) &&
    isAllowedSizing(
      config,
      amount,
      multiple,
      live ? (marketMark ?? plan.limit) : price,
      plan.side,
      live,
      netBaseLots,
      lots(amount),
    )
  )
}
