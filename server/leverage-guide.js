import { isAllowedSizing, validSizing } from '../desktop/phoenixSizing.js'
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }
import assets from '../desktop/rwa-markets.json' with { type: 'json' }
import { names } from './analysis.js'
import { freshQuote, freshSnapshot } from './freshness.js'

const positive = (v) => Number.isFinite(v) && v > 0
const levels = ['Base', 'Moderate', 'Strong', 'Very strong']

function strength(plan, direction) {
  const { ema9, ema21, rsi, volumeRatio, volatility } = plan.indicators ?? {}
  if (
    ![ema9, ema21, volumeRatio, volatility].every(positive) ||
    !Number.isFinite(rsi) ||
    rsi < 0 ||
    rsi > 100 ||
    volatility < 0.08 ||
    volatility > 12
  )
    return
  // The indicators have seven significant digits. Remove subtraction noise
  // at exact decimal thresholds such as (100.175 - 100) / 0.5.
  const rawSpread = ((ema9 - ema21) * direction * 100) / (plan.entry * Math.max(0.4, volatility))
  const spread = Number(rawSpread.toPrecision(12))
  if (!Number.isFinite(spread)) return
  const directional = direction > 0 ? rsi : 100 - rsi
  const reversal = plan.name === 'Reversal'
  let score = 3 + [1, 1.25, 1.5].filter((n) => volumeRatio >= n).length
  if (reversal) {
    const stretch = 100 - directional
    if (stretch < 69) return
    score += stretch >= 75 ? 2 : 1
  } else {
    if (spread >= 0.35) score++
    if (spread >= 0.7) score++
    if (directional >= 55 && directional <= 72) score++
    if (directional >= 60 && directional <= 68) score++
  }
  const trend = reversal ? 'Stretched RSI' : spread >= 0.35 ? 'Trend aligned' : 'Weak trend alignment'
  return {
    score,
    strength: levels[Math.floor((score - 3) / 2)],
    reason: volumeRatio.toFixed(2) + '× volume · RSI ' + Number(rsi.toFixed(1)) + ' · ' + trend,
  }
}

function suggestion(plan, market, config, now) {
  const { entry, limit, stop, target, side, started } = plan
  if (
    plan.status !== 'Triggered' ||
    typeof plan.signalId !== 'string' ||
    !plan.signalId.trim() ||
    !names.includes(plan.name) ||
    plan.id !== market.symbol + '-' + plan.name.toLowerCase() ||
    !Number.isSafeInteger(started) ||
    started <= 0 ||
    started > now ||
    !Number.isSafeInteger(plan.expires) ||
    plan.expires <= now ||
    !['Long', 'Short'].includes(side) ||
    ![entry, limit, stop, target].every(positive) ||
    entry !== Number(market.price.toPrecision(7))
  )
    return
  const d = side === 'Long' ? 1 : -1
  if (
    (entry - limit) * d < 0 ||
    (market.mark - limit) * d < 0 ||
    (limit - stop) * d <= 0 ||
    (target - entry) * d <= 0 ||
    Math.abs(1 - limit / market.mark) >= 0.15
  )
    return
  const evidence = strength(plan, d)
  if (!evidence) return
  const expires = Math.min(
    plan.expires,
    now + 60000,
    config.asOf + 60000,
    config.sessionEnds ?? Infinity,
    market.updated + 360000,
    market.fetchedAt + 150000,
  )
  const distance = (price) => (100 * Math.abs(price - stop)) / price
  // Paper fills use the full quote. Normalize only the maximum so decimal
  // boundaries survive subtraction noise without rounding the quote first.
  const maximum = Math.max(distance(entry), distance(market.price), distance(limit))
  const stopPct = Number(maximum.toPrecision(12))
  if (!positive(stopPct) || !(expires > now)) return
  let leverage = null,
    stopCap = false,
    marketCap = false
  for (let x = evidence.score; x >= 3; x--) {
    // At 7× or 9×, rounding 6 / x to 12 digits can put the product just above 6.
    const withinStop = stopPct * x <= 6 + 1e-10
    const withinMarket =
      isAllowedSizing(config, 10, x, market.price, side, false) &&
      isAllowedSizing(config, 10, x, limit, side, true, 0)
    if (withinStop && withinMarket) {
      leverage = x
      break
    }
    stopCap ||= !withinStop
    marketCap ||= !withinMarket
  }
  const cap = stopCap && marketCap ? 'both' : stopCap ? 'stop' : marketCap ? 'market' : null
  let reason = evidence.reason
  if (leverage === null)
    reason =
      cap === 'both'
        ? 'Stop distance and market size limits'
        : stopCap
          ? 'Stop exceeds 6% of sizing at 3×'
          : 'Market size limits at $10'
  return { strength: evidence.strength, leverage, reason, stopPct, cap, expires }
}

// Decorate public responses only. Signal history, order checks and rank all
// use the original setup, independent of wallet exposure or the viewer.
export function guidePlans(feed, room, plans, now = Date.now()) {
  const { market, updated } = room
  if (
    room.stale ||
    !freshSnapshot(updated, now) ||
    updated > now ||
    !freshQuote(market, now) ||
    market.updated > now ||
    market.fetchedAt !== updated ||
    !positive(market.volume) ||
    !positive(market.mark) ||
    !Number.isSafeInteger(market.markTime) ||
    market.markTime <= 0 ||
    market.markTime > now ||
    now - market.markTime >= 20000 ||
    market.liveEnabled !== true ||
    assets[market.symbol]?.liveEnabled === false ||
    !Object.hasOwn(pins, market.symbol) ||
    !plans.some((p) => p.signalId)
  )
    return plans
  const config = feed.guideSizing?.(market.symbol)
  if (
    !validSizing(config, market.symbol, now) ||
    config.asOf > now ||
    config.baseLotsDecimals !== pins[market.symbol].baseLotsDecimals
  )
    return plans
  return plans.map((plan) => {
    const leverageGuide = suggestion(plan, market, config, now)
    return leverageGuide ? { ...plan, leverageGuide } : plan
  })
}
