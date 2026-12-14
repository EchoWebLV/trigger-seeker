import type { Holding } from './funds'
import { tone } from './Art'
import './holdingPnl.css'

// All inputs come from the same private Phoenix snapshot. Never mix a public
// spot quote, an older account mark or a paper fill into these numbers.
const basis =
  'Unrealized at the latest Phoenix mark, before fees and funding. The percentage uses the position’s entry value.'
const validEntry = (p: Holding): p is Holding & { entryUsd: number } =>
  typeof p.entryUsd === 'number' && Number.isFinite(p.entryUsd) && p.entryUsd > 0
const known = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const sign = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '')

export function entryPrice(p: Holding) {
  return validEntry(p)
    ? '$' + p.entryUsd.toLocaleString('en-US', { maximumSignificantDigits: 8 })
    : 'Unavailable'
}

function dollars(value: number) {
  const size = Math.abs(value)
  const digits = size < 0.01 ? 6 : size < 1 ? 4 : 2
  return (
    sign(value) +
    '$' +
    size.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: digits,
    })
  )
}

function percent(value: number) {
  const size = Math.abs(value)
  if (size > 0 && size < 0.0001) return value > 0 ? '<+0.0001%' : '>−0.0001%'
  return sign(value) + size.toFixed(size > 0 && size < 0.01 ? 4 : 2) + '%'
}

export function HoldingPnl({ holding, inline = false }: { holding: Holding; inline?: boolean }) {
  const pnl = holding.unrealizedPnlUsd
  const cost = validEntry(holding) ? holding.entryUsd * holding.size : 0
  const rate = known(pnl) && cost > 0 && Number.isFinite(cost) ? (pnl / cost) * 100 : null
  return (
    <span className={inline ? 'holdingPnl inlinePnl' : 'holdingPnl'} title={basis}>
      <span className="pnlLabel">Live P&amp;L</span>
      {known(pnl) ? (
        <span className="pnlResult" data-tone={tone(pnl)}>
          <b>{dollars(pnl)}</b>
          {known(rate) && <span aria-label={percent(rate) + ' of entry value'}>{percent(rate)}</span>}
        </span>
      ) : (
        <span className="pnlUnknown">Unavailable</span>
      )}
    </span>
  )
}

export function TotalPnl({ positions }: { positions: Holding[] }) {
  if (positions.length < 2) return null
  let micros = 0
  for (const { unrealizedPnlUsd } of positions) {
    if (!known(unrealizedPnlUsd)) return null
    const contribution = Math.round(unrealizedPnlUsd * 1e6)
    micros += contribution
    if (!Number.isSafeInteger(contribution) || !Number.isSafeInteger(micros)) return null
  }
  return (
    <span className="pnlTotal" title="Unrealized P&L across your open Phoenix cross positions">
      Total P&amp;L <b data-tone={tone(micros)}>{dollars(micros / 1e6)}</b>
    </span>
  )
}
