import { useEffect, useRef, useState } from 'react'
import { price, stamp, percent, type Market, type Replay } from './model'
import { categoryOf, liveRestriction, ownershipLabel } from './markets'
import { ArrowDownRight, ArrowUpRight, Expand, Shrink } from 'lucide-react'
import phoenixMarkets from './phoenix-markets.json'

export function Logo({ word = false }: { word?: boolean }) {
  return (
    <span className="brand">
      <span className="slashes" aria-hidden>
        <i />
        <i />
        <i />
      </span>
      {word && 'Trigger'}
    </span>
  )
}
export function Intro() {
  return (
    <div className="intro" role="status">
      <div className="scan" />
      <Logo word />
      <div className="loadingTrack">
        <i />
      </div>
      <span className="mono">SYNCING MARKETS</span>
    </div>
  )
}
// The matching CoinGecko IDs and checksums are in public/icons/sources.json.
const jpegMarks = new Set(['FARTCOIN', 'HYPE', 'NEAR', 'PUMP', 'RAY', 'SKR', 'TAO'])
export function Token({ symbol }: { symbol: string }) {
  const [unavailable, setUnavailable] = useState<string>()
  const known = Object.hasOwn(phoenixMarkets, symbol)
  const src = '/icons/' + symbol + (jpegMarks.has(symbol) ? '.jpg' : '.png')
  // The adjacent text already names the asset for screen readers.
  return (
    <span className={known ? 'coin ' + symbol : 'coin'} aria-hidden="true">
      {known && unavailable !== symbol ? (
        <img key={symbol} src={src} width={30} height={30} alt="" onError={() => setUnavailable(symbol)} />
      ) : (
        <span className="coinFallback">{symbol.slice(0, 2)}</span>
      )}
    </span>
  )
}
export const tone = (v: number) => (v > 0 ? 'gain' : v < 0 ? 'loss' : 'flat')
export function Mini({ data, change }: { data: number[]; change?: number }) {
  if (data.length < 2) return <span className="spark" />
  const lo = Math.min(...data),
    hi = Math.max(...data)
  return (
    <svg
      className="spark"
      data-tone={tone(change ?? data[data.length - 1] - data[0])}
      viewBox="0 0 74 28"
      aria-hidden
      preserveAspectRatio="none"
    >
      <polyline
        points={data
          .map((p, i) => (i * 74) / (data.length - 1) + ',' + (25 - ((p - lo) * 22) / (hi - lo || 1)))
          .join(' ')}
        stroke="currentColor"
        fill="none"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  )
}
export function Pattern({ name }: { name: string }) {
  const path =
    name === 'Momentum'
      ? 'M2 28L12 21 21 24 30 12 38 17 53 4M43 4H53V14'
      : name === 'Breakout'
        ? 'M2 26L11 19 19 22 29 14 35 18 47 4 55 6'
        : name === 'Pullback'
          ? 'M2 28L16 15 23 17 32 7 43 21 55 12'
          : 'M2 9L12 12 21 24 27 25 36 11 41 16 55 4'
  return (
    <svg viewBox="0 0 58 34" className="glyph" aria-hidden>
      <path stroke="#555" strokeDasharray="2,3" d="M1 16H57M1 27H57M1 5H57" />
      <path d={path} fill="none" stroke="white" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
  )
}
export function Chart({
  series,
  market,
  range,
  setRange,
  expand,
  onExpand,
  trade,
  stale,
}: {
  series: [number, number][]
  market: Market
  range: string
  setRange: (s: string) => void
  expand: boolean
  onExpand: () => void
  trade: () => void
  stale: boolean
}) {
  const [index, focus] = useState<number | null>(null)
  const [bounds, resize] = useState([700, 285])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current) return
    const observer = new ResizeObserver(([e]) => resize([e.contentRect.width, e.contentRect.height]))
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  const [w, h] = bounds
  const category = categoryOf(market)
  const tokenized = category !== 'Crypto'
  const restriction = liveRestriction(market)
  const width = Math.max(150, w - 77),
    height = Math.max(80, h - 54)
  const prices = series.map((x) => x[1]),
    hi = Math.max(...prices),
    lo = Math.min(...prices)
  const dist = hi - lo || 0.001
  const step = Math.max(1, series.length - 1)
  const X = (i: number) => Math.round((i / step) * width * 10) / 10
  const Y = (v: number) => Math.round((15 + ((hi - v) * height) / dist) * 10) / 10
  const line = series.map(([, p], i) => (i ? 'L' : 'M') + X(i) + ' ' + Y(p)).join(' ')
  const at = index !== null && index < series.length ? index : series.length - 1
  const active = series[at]
  const current = active?.[1] || market.price
  const movement =
    range === '1D'
      ? market.change
      : prices.length < 2
        ? null
        : (prices[prices.length - 1] / prices[0] - 1) * 100
  const change = index === null || !prices.length ? movement : (current / prices[0] - 1) * 100
  const period = range === '1D' ? 'Past 24h' : range === '1W' ? 'Past 7d' : 'Past 30d'
  const right = width + 8,
    idx = Math.max(0, series.length - 1)
  const tx = X(at),
    ty = Y(current)
  const date = (n: number) =>
    new Date(n).toLocaleString(
      'en-GB',
      range === '1D' ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' },
    )
  return (
    <>
      {tokenized && (
        <small className="quoteBasis">
          <strong>{category}</strong> · Tokenized reference · Phoenix perpetuals · {ownershipLabel(market)}
        </small>
      )}
      {restriction && (
        <small className="liveNotice" role="status">
          <strong>Paper only</strong> · {restriction}
        </small>
      )}
      <div className="priceRow">
        <div>
          <div className="bigPrice">{price(current)}</div>
          <div className="delta" data-tone={tone(change ?? 0)}>
            {change != null && (change > 0 ? <ArrowUpRight /> : change < 0 ? <ArrowDownRight /> : null)}
            {change == null ? 'N/A' : percent(change)}{' '}
            <span className="muted">{index === null ? period : active ? stamp(active[0]) : ''}</span>
          </div>
        </div>
        <button className="primary tradeBtn" disabled={stale} onClick={trade}>
          Trade {market.symbol} <ArrowUpRight size={17} />
        </button>
      </div>
      <div className="chartActions">
        <div className="pills">
          {['1D', '1W', '1M'].map((t) => (
            <button
              key={t}
              aria-pressed={t === range}
              onClick={() => {
                focus(null)
                setRange(t)
              }}
            >
              {t}
            </button>
          ))}
        </div>
        <button className="icon" aria-label="Toggle full chart" onClick={onExpand}>
          {expand ? <Shrink /> : <Expand />}
        </button>
      </div>
      <div
        ref={ref}
        className="chartArea"
        data-tone={tone(movement ?? 0)}
        onPointerLeave={() => focus(null)}
        onPointerMove={(e) =>
          focus(
            Math.max(
              0,
              Math.min(
                idx,
                Math.round(((e.clientX - e.currentTarget.getBoundingClientRect().left) / width) * step),
              ),
            ),
          )
        }
        onTouchEnd={() => focus(null)}
      >
        {!!series.length && (
          <svg
            key={market.symbol + range}
            width="100%"
            height="100%"
            viewBox={'0 0 ' + w + ' ' + h}
            role="img"
            aria-label={
              market.name +
              (tokenized ? ' tokenized reference' : ' spot') +
              ' chart, high ' +
              price(hi) +
              ', low ' +
              price(lo)
            }
          >
            <defs>
              <linearGradient id="tint" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop stopColor="currentColor" stopOpacity=".19" />
                <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
              <pattern id="grid" width="4" height="4" patternUnits="userSpaceOnUse">
                <circle cx="1" cy="1" r=".65" fill="currentColor" fillOpacity=".26" />
              </pattern>
              <clipPath id="reveal">
                <rect className="reveal" width={w} height={h} />
              </clipPath>
              <linearGradient id="fade" x2="0" y2="1">
                <stop stopColor="white" />
                <stop offset="100%" stopColor="black" />
              </linearGradient>
              <mask id="opacity">
                <rect width={w} height={h} fill="url(#fade)" />
              </mask>
            </defs>
            {[0, 0.25, 0.5, 0.75, 1].map((n) => (
              <g key={n}>
                <path stroke="#282828" d={'M0 ' + Y(lo + n * dist) + 'H' + width} strokeDasharray="3,5" />
                {Math.abs(ty - Y(lo + n * dist)) > 18 && (
                  <text x={right + 3} y={Y(lo + n * dist) + 4}>
                    {price(lo + n * dist).slice(1)}
                  </text>
                )}
              </g>
            ))}
            <g clipPath="url(#reveal)">
              <path fill="url(#tint)" d={line + 'V' + (h - 20) + 'H0Z'} />
              <path fill="url(#grid)" mask="url(#opacity)" d={line + 'V' + (h - 20) + 'H0Z'} />
              <path
                stroke="currentColor"
                d={line}
                className="spotLine"
                strokeWidth="1.85"
                strokeLinejoin="round"
                fill="none"
              />
            </g>
            {Array.from({ length: width < 380 ? 4 : 6 }, (_, i) => i).map((i, a, arr) => {
              const j = Math.round((i * idx) / (arr.length - 1))
              return (
                <text
                  key={i}
                  x={X(j)}
                  y={h - 4}
                  textAnchor={!i ? 'start' : i === arr.length - 1 ? 'end' : 'middle'}
                >
                  {date(series[j][0])}
                </text>
              )
            })}
            <path
              d={'M0 ' + ty + 'H' + width}
              stroke="currentColor"
              strokeOpacity=".65"
              strokeWidth=".8"
              strokeDasharray="3 4"
            />
            {index !== null && (
              <path d={'M' + tx + ' 0V' + (h - 25)} stroke="#737373" strokeDasharray="3 4" />
            )}
            <rect x={right} y={ty - 11} width={69} height={22} rx="4" fill="currentColor" />
            <text className="tagText" x={right + 34} y={ty + 4} textAnchor="middle">
              {price(current).slice(1)}
            </text>
            <circle cx={tx} cy={ty} r="9" fill="currentColor" fillOpacity=".26" className="pulse" />
            <circle cx={tx} cy={ty} r={4} fill="currentColor" stroke="#0b0b0b" />
          </svg>
        )}
      </div>
      <div className="stats">
        {[
          ['Phoenix mark', market.mark ? price(market.mark) : '···'],
          ['Funding / 1h', market.mark ? market.funding.toFixed(4) + '%' : '···'],
          ['Open interest', fmt(market.openInterest)],
          [tokenized ? 'Token vol / 24h' : 'Spot vol / 24h', fmt(market.volume)],
        ].map(([key, v]) => (
          <div key={key}>
            <small>{key}</small>
            <strong data-tone={key === 'Funding / 1h' && market.mark ? tone(market.funding) : undefined}>
              {v}
            </strong>
          </div>
        ))}
      </div>
    </>
  )
}
export function Returns({ trades }: { trades: Replay[] }) {
  const [hover, setHover] = useState<number | null>(null)
  if (!trades.length) return null
  const top = Math.max(0.01, ...trades.map((t) => Math.abs(t.net)))
  const w = 410 / trades.length
  const trade = hover === null ? null : trades[hover]
  return (
    <figure className="returns">
      <figcaption>
        {trade ? (
          <>
            <span>
              {stamp(trade.ts)} · {trade.side}
            </span>
            <b data-tone={tone(trade.net)}>{percent(trade.net)}</b>
          </>
        ) : (
          <>
            <span>Return per trade</span>
            <span>Oldest to newest</span>
          </>
        )}
      </figcaption>
      <svg
        viewBox="0 0 410 96"
        preserveAspectRatio="none"
        role="img"
        aria-label="Hypothetical return per trade, gains above zero and losses below"
        onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          setHover(
            Math.min(
              trades.length - 1,
              Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * trades.length)),
            ),
          )
        }}
      >
        <path d="M0 48H410" stroke="#484848" />
        {trades.map((t, i) => {
          const h = Math.max(1, (Math.abs(t.net) * 46) / top)
          return (
            <rect
              key={t.ts}
              data-tone={tone(t.net)}
              x={i * w + w * 0.14}
              width={w * 0.72}
              y={t.net > 0 ? 48 - h : 48}
              height={h}
              rx={Math.min(w / 8, 1)}
              fill="currentColor"
              opacity={hover === null || i === hover ? 1 : 0.4}
            />
          )
        })}
      </svg>
    </figure>
  )
}
function fmt(n: number | null) {
  return n
    ? '$' + Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(n)
    : '···'
}
