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

export function requireFreshMark(
  preview: { symbol: string; side: string; entry: number },
  market: { symbol: string; mark: number; markTime: number },
  now = Date.now(),
) {
  const { mark, markTime } = market
  const ok =
    preview.symbol === market.symbol &&
    Number.isFinite(mark) &&
    mark > 0 &&
    Math.abs(now - markTime) < 20000 &&
    Math.abs(1 - preview.entry / mark) < 0.15 &&
    (preview.side === 'Long' ? preview.entry <= mark : preview.entry >= mark)
  if (!ok) throw Error('The Phoenix mark moved or is unavailable. Refresh the preview before signing.')
}
