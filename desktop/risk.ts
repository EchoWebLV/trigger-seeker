import markets from './phoenix-markets.json' with { type: 'json' }

// Use decimal cents and a floor at the very end. A one-cent rounding error can
// put the order beyond the chosen risk when the stop is close to entry.
function integer(value: number) {
  const [digits, exponent = '0'] = String(value).split('e')
  const fraction = digits.split('.')[1]?.length || 0
  return { n: BigInt(digits.replace('.', '')), exp: Number(exponent) - fraction }
}
export function riskSize(risk: number, entry: number, stop: number) {
  if (![risk, entry, stop].every((x) => Number.isFinite(x) && x > 0) || risk > 100000 || entry === stop)
    return 0
  const r = integer(risk),
    e = integer(entry),
    s = integer(stop)
  const exp = Math.min(e.exp, s.exp)
  const px = e.n * 10n ** BigInt(e.exp - exp),
    sl = s.n * 10n ** BigInt(s.exp - exp)
  const cents =
    (r.n * px * 10n ** BigInt(Math.max(0, 2 + r.exp))) /
    ((px > sl ? px - sl : sl - px) * 10n ** BigInt(Math.max(0, -2 - r.exp)))
  const value = Number(cents) / 100
  return Number.isFinite(value) ? value : 0
}
export function validLevels(side: string, entry: number, stop: number, target: number) {
  const d = side === 'Long' ? 1 : -1
  return (
    [entry, stop, target].every((x) => Number.isFinite(x) && x > 0) &&
    (entry - stop) * d > 0 &&
    (target - entry) * d > 0
  )
}

// Convert the decimal USD value to Phoenix ticks without moving a price by a
// tick when an exact boundary has no exact binary representation.
type Pin = (typeof markets)[keyof typeof markets]
export function priceTicks(value: number, pin: Pin, rounding: 'floor' | 'ceil' | 'nearest') {
  const { n, exp } = integer(value)
  const shift = exp + 6 - pin.baseLotsDecimals
  const num = n * 10n ** BigInt(Math.max(0, shift))
  const den = BigInt(pin.tickSize) * 10n ** BigInt(Math.max(0, -shift))
  return (num + (rounding === 'ceil' ? den - 1n : rounding === 'nearest' ? den / 2n : 0n)) / den
}
function dollars(units: bigint, pin: Pin) {
  return Number(units * BigInt(pin.tickSize)) / 10 ** (6 - pin.baseLotsDecimals)
}

function marketReference(symbol: string, side: string, mark: number) {
  if (
    !Object.hasOwn(markets, symbol) ||
    !Number.isFinite(mark) ||
    mark <= 0 ||
    (side !== 'Long' && side !== 'Short')
  )
    return null
  const pin = markets[symbol as keyof typeof markets]
  const entry = priceTicks(mark, pin, side === 'Long' ? 'floor' : 'ceil')
  if (entry <= 0n || !Number.isSafeInteger(Number(entry))) return null
  return { pin, entry }
}

// Each base lot costs reference ticks × tick size in quote lots. Derive
// that cost once for the slider and apply each multiplier to whole cents.
export function marketLotsFor(symbol: string, side: string, mark: number, amount: number) {
  const ref = marketReference(symbol, side, mark)
  const cents = Math.round(amount * 100)
  if (!ref || !Number.isSafeInteger(cents) || cents < 100 || cents / 100 !== amount) return () => 0
  const cost = ref.entry * BigInt(ref.pin.tickSize)
  const quoteLots = BigInt(cents) * 10_000n
  return (multiple: number) => {
    if (!Number.isSafeInteger(multiple) || multiple < 1) return 0
    const lots = Number((quoteLots * BigInt(multiple)) / cost)
    return Number.isSafeInteger(lots) ? lots : 0
  }
}

export function marketPrices(symbol: string, side: string, mark: number) {
  const ref = marketReference(symbol, side, mark)
  if (!ref) return null
  const { pin, entry } = ref
  const limit = side === 'Long' ? (entry * 1003n) / 1000n : (entry * 997n + 999n) / 1000n
  if (!Number.isSafeInteger(Number(limit))) return null
  return { entry: dollars(entry, pin), limit: dollars(limit, pin) }
}

export function marketEstimate(symbol: string, entry: number, lots: number, stop: number, target: number) {
  if (!Object.hasOwn(markets, symbol) || !Number.isSafeInteger(lots) || lots < 1) return null
  const pin = markets[symbol as keyof typeof markets]
  const size = lots / 10 ** pin.baseLotsDecimals
  const rounded = (price: number) =>
    Number.isFinite(price) && price > 0 ? dollars(priceTicks(price, pin, 'nearest'), pin) : 0
  return {
    size,
    usd: Math.round(size * entry * 1e6) / 1e6,
    entry,
    stop: rounded(stop),
    target: rounded(target),
  }
}

export function validMarketLevels(symbol: string, side: string, mark: number, stop: number, target: number) {
  const bounds = marketPrices(symbol, side, mark)
  if (!bounds || !validLevels(side, mark, stop, target)) return false
  if (side === 'Long' ? mark > bounds.limit : mark < bounds.limit) return false
  const pin = markets[symbol as keyof typeof markets]
  const sl = dollars(priceTicks(stop, pin, 'nearest'), pin)
  const tp = dollars(priceTicks(target, pin, 'nearest'), pin)
  return [bounds.entry, bounds.limit, mark].every(
    (price) => validLevels(side, price, stop, target) && validLevels(side, price, sl, tp),
  )
}

// A guide is optional and its loss estimate excludes entry slippage. Include
// the actual reference and stop tick when those exceed the signal estimate.
export function marketStopPct(symbol: string, mark: number, entry: number, stop: number) {
  if (!Object.hasOwn(markets, symbol) || !Number.isFinite(stop) || stop <= 0) return Infinity
  const pin = markets[symbol as keyof typeof markets]
  const sl = dollars(priceTicks(stop, pin, 'nearest'), pin)
  return 100 * Math.max(Math.abs(1 - stop / mark), Math.abs(1 - stop / entry), Math.abs(1 - sl / entry))
}

export function currentMark({ mark, markTime }: { mark: number; markTime: number }, now = Date.now()) {
  return (
    Number.isFinite(mark) &&
    mark > 0 &&
    Number.isSafeInteger(markTime) &&
    markTime > 0 &&
    markTime <= now + 5000 &&
    now - markTime < 20_000
  )
}

export function requireFreshMark(
  preview: {
    symbol: string
    side: string
    entry: number
    execution?: 'market'
    limit?: number
    stop?: number
    target?: number
  },
  market: { symbol: string; mark: number; markTime: number },
  now = Date.now(),
  reference = preview.entry,
) {
  const { mark } = market
  if (preview.execution === 'market') {
    if (
      preview.symbol !== market.symbol ||
      !currentMark(market, now) ||
      !(Math.abs(mark / reference - 1) <= 0.003 + 1e-12) ||
      !preview.limit ||
      !Number.isFinite(preview.limit) ||
      (preview.side === 'Long' ? mark > preview.limit : mark < preview.limit) ||
      !validLevels(preview.side, mark, preview.stop ?? 0, preview.target ?? 0)
    )
      throw Error('The Phoenix price moved or expired. Check the latest mark and exits before trying again.')
    return
  }
  const ok =
    preview.symbol === market.symbol &&
    currentMark(market, now) &&
    Math.abs(1 - preview.entry / mark) < 0.15 &&
    (preview.side === 'Long' ? preview.entry <= mark : preview.entry >= mark)
  if (!ok) throw Error('The Phoenix mark moved or is unavailable. Refresh the preview before signing.')
}
