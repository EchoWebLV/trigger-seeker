// Shared by the browser and the server. This is the exchange's size limit,
// not the buying power of a wallet or a promise that a limit order will fill.
const safe = Number.isSafeInteger

export function validSizing(config, symbol, now = Date.now()) {
  if (
    !config ||
    !symbol ||
    config.symbol !== symbol ||
    !safe(config.asOf) ||
    !safe(now) ||
    config.asOf <= 0 ||
    now - config.asOf >= 60000 ||
    config.asOf > now + 5000 ||
    !safe(config.baseLotsDecimals) ||
    config.baseLotsDecimals < -128 ||
    config.baseLotsDecimals > 127 ||
    !Array.isArray(config.tiers) ||
    !config.tiers.length
  )
    return false
  let bound = 0,
    cap = Infinity
  for (const tier of config.tiers) {
    if (
      !tier ||
      !safe(tier.maxSizeBaseLots) ||
      !safe(tier.maxLeverage) ||
      tier.maxSizeBaseLots <= bound ||
      tier.maxLeverage < 1 ||
      tier.maxLeverage > cap
    )
      return false
    bound = tier.maxSizeBaseLots
    cap = tier.maxLeverage
  }
  return true
}

// Same interpolation and truncation as Phoenix getLeverageConstant.
// Call only with validated tiers and the absolute resulting position in base lots.
export function leverageAtLots(config, absoluteLots) {
  if (!safe(absoluteLots) || absoluteLots < 0) return 1
  let previous
  for (const tier of config.tiers) {
    if (absoluteLots <= tier.maxSizeBaseLots) {
      if (!previous) return tier.maxLeverage
      const fraction =
        (absoluteLots - previous.maxSizeBaseLots) / (tier.maxSizeBaseLots - previous.maxSizeBaseLots)
      return Math.trunc(previous.maxLeverage + fraction * (tier.maxLeverage - previous.maxLeverage))
    }
    previous = tier
  }
  return 1
}

function amountCents(amount) {
  const cents = Math.round(amount * 100)
  return safe(cents) && cents >= 100 && cents / 100 === amount ? cents : 0
}

export function isAllowedSizing(
  config,
  sizingUsd,
  multiplier,
  entry,
  side,
  live,
  netBaseLots = 0,
  orderLots,
) {
  const cents = amountCents(sizingUsd)
  if (
    !cents ||
    !safe(multiplier) ||
    multiplier < 1 ||
    !Number.isFinite(entry) ||
    entry <= 0 ||
    !['Long', 'Short'].includes(side) ||
    (live && !safe(netBaseLots))
  )
    return false
  const usd = (cents * multiplier) / 100
  if (usd > (live ? 100000 : 1000000)) return false
  const lots = (usd / entry) * 10 ** config.baseLotsDecimals
  // A market packet uses an exact integer lot count after side-specific tick rounding.
  const units = live ? (orderLots === undefined ? Math.floor(lots) : orderLots) : Math.ceil(lots)
  if (!safe(units) || units < 1) return false
  const resulting = live ? Math.abs(netBaseLots + (side === 'Long' ? units : -units)) : units
  return safe(resulting) && multiplier <= leverageAtLots(config, resulting)
}

export function maxSizingLeverage(config, sizingUsd, entry, side, live, netBaseLots = 0, lotsAtMultiplier) {
  const cents = amountCents(sizingUsd)
  if (!cents || !Number.isFinite(entry) || entry <= 0) return 1
  const top = Math.min(config.tiers[0].maxLeverage, Math.floor((live ? 10000000 : 100000000) / cents))
  // An opposing order can first reduce and then reverse a position. A binary
  // search would incorrectly assume that every lower multiplier is also valid.
  for (let x = top; x > 1; x--) {
    if (isAllowedSizing(config, sizingUsd, x, entry, side, live, netBaseLots, lotsAtMultiplier?.(x))) return x
  }
  return 1
}
