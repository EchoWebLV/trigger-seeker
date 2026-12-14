import { useRef, useState } from 'react'
import { GripHorizontal, RotateCcw } from 'lucide-react'
import { levelPrice, currency, number, type Side } from './model'

type Props = {
  series: [number, number][]
  entry: number
  stop: number
  target: number
  side: Side
  move: (which: 'TP' | 'SL', value: number) => void
  reset: () => void
}
type Drag = { which: 'TP' | 'SL'; point: number; price: number; low: number; high: number }
export function ExitChart({ series, entry, stop, target, side, move, reset }: Props) {
  const [drag, grab] = useState<Drag | null>(null)
  const chart = useRef<HTMLDivElement>(null)
  const close = series.slice(-90).map((row) => row[1])
  if (!Number.isFinite(entry) || entry <= 0) return null
  const direction = side === 'Long' ? 1 : -1
  // Focus on the recent price action without compressing the handles after a spike.
  const width = Math.max(
    entry * 0.002,
    ...[target, stop].filter((p) => p > 0).map((p) => Math.abs(p - entry)),
  )
  const floor = Math.min(
    entry - width * 0.45,
    ...[target, stop].filter((p) => p > 0),
    Math.max(entry - width * 1.35, Math.min(...close)),
  )
  const ceiling = Math.max(
    entry + width * 0.45,
    ...[target, stop].filter((p) => p > 0),
    Math.min(entry + width * 1.35, Math.max(...close)),
  )
  const pad = (ceiling - floor) * 0.145
  const low = drag?.low ?? floor - pad,
    high = drag?.high ?? ceiling + pad
  const y = (n: number) => (100 * (high - n)) / (high - low)
  const path = close
    .map((n, i) => (i ? 'L' : 'M') + (i * 298) / Math.max(1, close.length - 1) + ' ' + y(n))
    .join(' ')
  function change(k: 'TP' | 'SL', n: number) {
    const d = (k === 'TP' ? 1 : -1) * direction
    const gap = entry * 0.00001
    const next = entry + d * Math.max(gap, (n - entry) * d)
    move(k, Number(Math.max(gap, next).toPrecision(7)))
  }
  return (
    <div className="editor">
      <div className="flex editHead">
        <span>Drag TP and SL to adjust exits</span>
        <button type="button" className="link" onClick={reset}>
          <RotateCcw size={12} /> Reset
        </button>
      </div>
      <div className="exitPlot" ref={chart}>
        <svg viewBox="0 0 425 100" preserveAspectRatio="none" aria-hidden>
          {[0, 1, 2, 3, 4, 5].map((x) => (
            <line
              key={x}
              x1={x * 85}
              y1="0"
              x2={x * 85}
              y2="100"
              stroke="#262626"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {[
            ['gain', target],
            ['loss', stop],
          ].map(
            ([tone, v]) =>
              Number(v) > 0 && (
                <rect
                  key={tone}
                  width={425}
                  y={Math.min(y(entry), y(Number(v)))}
                  height={Math.abs(y(entry) - y(Number(v)))}
                  fill={'var(--' + tone + ')'}
                  opacity=".088"
                />
              ),
          )}
          <path
            d={path}
            fill="none"
            stroke="#bdbdbd"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
        </svg>
        <div className="midline" style={{ top: y(entry) + '%' }}>
          <span>Entry {levelPrice(entry)}</span>
        </div>
        {(['TP', 'SL'] as const).map((k) => {
          const value = k === 'TP' ? target : stop
          if (!Number.isFinite(value) || value <= 0) return null
          const top = y(value)
          const above = (k === 'TP' ? 1 : -1) * direction > 0
          const offset = above
            ? Math.min(0, (y(entry) - top) * 1.6 - 16)
            : Math.max(0, 16 - (top - y(entry)) * 1.6)
          return (
            <button
              type="button"
              role="slider"
              aria-orientation="vertical"
              aria-label={k === 'TP' ? 'Take profit' : 'Stop loss'}
              aria-valuenow={value}
              aria-valuetext={levelPrice(value)}
              aria-valuemin={above ? entry : 0}
              aria-valuemax={above ? Math.max(value, high) : entry}
              className={'exitHandle ' + k}
              key={k}
              style={{ top: top + '%' }}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return
                e.preventDefault()
                e.currentTarget.setPointerCapture(e.pointerId)
                grab({ which: k, point: e.clientY, price: value, low, high })
              }}
              onPointerMove={(e) => {
                if (drag?.which !== k || !chart.current || !e.currentTarget.hasPointerCapture(e.pointerId))
                  return
                const next =
                  drag.price + ((drag.point - e.clientY) * (high - low)) / chart.current.clientHeight
                change(k, Math.max(low + (high - low) * 0.09, Math.min(high - (high - low) * 0.09, next)))
              }}
              onLostPointerCapture={() => grab(null)}
              onKeyDown={(e) => {
                const step = ['ArrowUp', 'ArrowRight'].includes(e.key)
                  ? 1
                  : ['ArrowDown', 'ArrowLeft'].includes(e.key)
                    ? -1
                    : 0
                if (step) {
                  e.preventDefault()
                  change(k, value + step * entry * (e.shiftKey ? 0.005 : 0.0005))
                }
              }}
            >
              <span style={{ transform: 'translateY(' + Math.max(-12, Math.min(offset, 12)) + 'px)' }}>
                <GripHorizontal size={14} />
                {k} {levelPrice(value)}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
export function Projection({
  entry,
  target,
  stop,
  size,
}: {
  entry: number
  target: number
  stop: number
  size: number
}) {
  const gain = Math.abs(target - entry) * size,
    loss = Math.abs(stop - entry) * size
  return (
    <div className="projection">
      <div>
        <small>At target</small>
        <b data-tone="gain">{currency(gain)}</b>
      </div>
      <div>
        <small>At stop</small>
        <b data-tone="loss">{currency(-loss)}</b>
      </div>
      <div>
        <small>Reward / risk</small>
        <b>{number(gain / loss, 2)}×</b>
      </div>
    </div>
  )
}
