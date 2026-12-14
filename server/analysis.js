// All inputs are historical CoinGecko samples or the current reference price.
// Use rolling 24-hour volume, never interpret it as the volume in one candle.
const H = 3600000
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
const round = (x) => Number(x.toPrecision(7))
const positive = (x) => Number.isFinite(x) && x > 0
const fmt = (x) => Number(x.toPrecision(5)).toString()
const ema = (xs, n) => xs.slice(n).reduce((a, p) => a + ((p - a) * 2) / (n + 1), mean(xs.slice(0, n)))
export const names = ['Breakout', 'Pullback', 'Reversal', 'Momentum']
const reasons = [
  'Price has to break the previous 24 hourly samples in the trend direction with higher volume. The stop uses 1.2 times the volatility distance.',
  'In a trend, look for a return near the fast EMA and a move back with the trend. The stop uses 0.85 times the volatility distance.',
  'Price has to reach the edge of its 24h range with a stretched RSI and no strong volume surge. The stop uses 1.1 times the volatility distance.',
  'The fast and slow EMAs, price direction, volume and RSI must agree. The stop uses one volatility distance.',
]
function evaluate(symbol, history, current, at, phoenix, volume) {
  if (!positive(current) || history.length < 24) return []
  const cutoff = Math.floor(at / H) * H
  const p = history.slice(-24)
  // Never create a trade on a synthetic, incomplete or gapped lookback.
  if (p.some(([ts, price], i) => ts !== cutoff - (24 - i) * H || !positive(price))) return []
  const closes = p.map((row) => row[1]),
    fast = ema(closes, 9),
    slow = ema(closes, 21)
  const high = Math.max(...closes),
    low = Math.min(...closes),
    mid = mean(closes)
  const vol = Math.sqrt(mean(closes.map((x) => (x - mid) ** 2)))
  const volatility = (100 * vol) / mid
  const risk = Math.min(current * 0.08, Math.max(vol, current * 0.004))
  const changes = [...closes.slice(-14), current]
  const diffs = changes.slice(1).map((v, i) => v - changes[i])
  const total = diffs.reduce((sum, d) => sum + Math.abs(d), 0)
  const rsi = total ? (100 * diffs.reduce((sum, d) => sum + Math.max(0, d), 0)) / total : 50
  const volumes = p.map((r) => r[2]).filter(positive)
  const ratio = volumes.length >= 20 && positive(volume) ? volume / mean(volumes) : null
  const dir = fast >= slow ? 1 : -1
  const signedRsi = dir > 0 ? rsi : 100 - rsi
  const trend = Math.abs(fast - slow) >= risk * 0.18
  const distance = ((current - fast) * dir) / risk
  const zone = dir > 0 ? high : low
  const hasData = ratio !== null && volatility >= 0.08 && volatility <= 12
  const aligned = hasData && trend && (current - slow) * dir > 0
  const breakout = aligned && (current - zone) * dir > 0 && ratio >= 1.05 && signedRsi >= 55
  const momentum =
    aligned && distance >= 0 && distance <= 1.6 && signedRsi >= 54 && signedRsi < 73 && ratio >= 0.9
  const pullback =
    aligned &&
    Math.abs(distance) <= 0.4 &&
    (current - closes.at(-1)) * dir > 0 &&
    signedRsi >= 42 &&
    signedRsi <= 64 &&
    ratio >= 0.8
  const fade = current >= mid ? -1 : 1
  const extreme = fade < 0 ? high : low
  const reversal =
    hasData &&
    !breakout &&
    !pullback &&
    !momentum &&
    ratio >= 0.75 &&
    ratio < 1.5 &&
    Math.abs(current - extreme) <= 0.6 * risk &&
    Math.abs(current - mid) >= risk * 1.35 &&
    (fade < 0 ? rsi >= 69 : rsi <= 31)
  const osc = 'RSI ' + rsi.toFixed(1),
    flow = ratio === null ? 'Volume unavailable' : ratio.toFixed(2) + '× volume'
  const indicators = {
    ema9: round(fast),
    ema21: round(slow),
    rsi: round(rsi),
    volumeRatio: ratio === null ? null : round(ratio),
    support: round(low),
    resistance: round(high),
    volatility: round(volatility),
  }
  const mark = positive(phoenix) ? phoenix : current
  function plan(i, d, ready, reference, scale, ta) {
    const entry = ready ? current : reference
    const width = Math.min(risk * scale, entry * 0.2)
    const limit = d > 0 ? Math.min(mark, entry) * 0.9997 : Math.max(mark, entry) * 1.0003
    return {
      id: symbol + '-' + names[i].toLowerCase(),
      name: names[i],
      side: d > 0 ? 'Long' : 'Short',
      entry: round(entry),
      limit: round(limit),
      stop: round(entry - d * width),
      target: round(entry + 2 * d * width),
      indicators,
      status: ready ? 'Triggered' : 'Watching',
      ta,
      reason: reasons[i],
    }
  }
  return [
    plan(0, dir, breakout, zone, 1.2, (dir > 0 ? 'Resistance' : 'Support') + ' $' + fmt(zone) + ' · ' + flow),
    plan(1, dir, pullback, fast, 0.85, 'EMA 9 at $' + fmt(fast) + ' · ' + osc),
    plan(
      2,
      fade,
      reversal,
      extreme,
      1.1,
      osc + ' · ' + (fade < 0 ? 'Resistance' : 'Support') + ' $' + fmt(extreme),
    ),
    plan(
      3,
      dir,
      momentum,
      fast,
      1,
      'EMA 9 ' + (dir > 0 ? 'above' : 'below') + ' EMA 21 · ' + osc + ' · ' + flow,
    ),
  ]
}
export function strategies(symbol, series, current, at = Date.now(), phoenix = 0, volume = null) {
  const cutoff = Math.floor(at / H) * H
  const history = series.filter(([t]) => t % H === 0 && t < cutoff && t >= cutoff - 24 * H)
  return evaluate(symbol, history, current, at, phoenix, volume)
}
export function scorecard(trades) {
  let peak = 1,
    equity = 1,
    drawdown = 0,
    wins = 0,
    losses = 0,
    sum = 0
  for (const { net } of trades) {
    equity *= Math.max(0, 1 + net / 100)
    peak = Math.max(peak, equity)
    drawdown = Math.max(drawdown, 100 * (1 - equity / peak))
    if (net > 0) wins++
    if (net < 0) losses++
    sum += net
  }
  const n = trades.length
  return { trades: n, losses, winRate: n ? (100 * wins) / n : 0, mean: n ? sum / n : 0, drawdown }
}
// Walk forward once for all strategies. Only a fresh activation or direction
// change starts a trade. Existing trades remain open until an exit or hour 12.
export function backtest(symbol, series) {
  const data = series.filter(([t]) => t % H === 0)
  const book = Object.fromEntries(
    names.map((name) => [symbol + '-' + name.toLowerCase(), { trades: [], previous: null, until: 0 }]),
  )
  for (let i = 24; i + 12 < data.length; i++) {
    const [ts, px, v] = data[i]
    const plans = evaluate(symbol, data.slice(i - 24, i), px, ts, 0, v)
    if (!plans.length) {
      for (const x of Object.values(book)) x.previous = null
      continue
    }
    for (const plan of plans) {
      const x = book[plan.id]
      const state = plan.status === 'Triggered' ? plan.side : null
      const fresh = state && state !== x.previous
      x.previous = state
      if (!fresh || ts < x.until) continue
      const d = state === 'Long' ? 1 : -1
      for (let j = i + 1; j <= i + 12 && j < data.length; j++) {
        const [end, exit] = data[j]
        if (!positive(exit) || end - ts !== (j - i) * H) break
        if (j < i + 12 && (exit - plan.stop) * d > 0 && (exit - plan.target) * d < 0) continue
        const net = 100 * (d * (exit / px - 1) - 0.00055 * (1 + exit / px))
        x.trades.push({ ts, px, end, exit, side: state, net })
        x.until = end
        break
      }
    }
  }
  for (const x of Object.values(book)) x.score = scorecard(x.trades)
  return book
}
export const replay = (symbol, series, key) => backtest(symbol, series)[key]?.trades ?? []
