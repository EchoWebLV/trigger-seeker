import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { Minus, Plus } from 'lucide-react'
import { api, number, sameSession, type Session, type Side } from './model'
import { accountLeverage, type Exposure } from './leverage'

// Do not reuse a private snapshot across users, markets, or mode changes.
// Preview and final-check responses share the poll's protected snapshot.
export function useTicketData<T>(
  path: string | null,
  session: Session | null,
  period: number,
  newest?: (previous: T, next: T) => T,
) {
  const [snapshot, setSnapshot] = useState<{ path: string; session: Session | null; value: T | null }>()
  const publish = useCallback(
    (value: T | null) => {
      if (!path) return
      setSnapshot((previous) => {
        if (
          newest &&
          value &&
          previous?.value &&
          previous.path === path &&
          sameSession(previous.session, session)
        )
          return { path, session, value: newest(previous.value, value) }
        return { path, session, value }
      })
    },
    [path, session, newest],
  )
  useEffect(() => {
    if (!path) {
      setSnapshot(undefined)
      return
    }
    let closed = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const value = await api<T>(path, session).catch(() => null)
      if (closed) return
      publish(value)
      timer = setTimeout(poll, period)
    }
    void poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [path, session, period, publish])
  const value =
    snapshot &&
    snapshot.path === path &&
    (path.startsWith('sizing/') || sameSession(snapshot.session, session))
      ? snapshot.value
      : undefined
  return [value, publish] as const
}

type ControlProps = {
  value: number
  maximum: number
  change: (n: number) => void
  risk: boolean
  notice: string
}

export function LeverageControl({ value, maximum, change, risk, notice }: ControlProps) {
  if (risk)
    return (
      <small className="leverageControl">
        Leverage is off. Dollar risk uses the stop distance to size the order.
      </small>
    )
  const over = value > maximum
  const progress = maximum > 1 ? (100 * (Math.min(value, maximum) - 1)) / (maximum - 1) : 0
  return (
    <div className="leverageControl">
      <div className="flex">
        <span>
          Leverage <small>Sizing multiplier</small>
        </span>
        <div className="leverageSteps">
          <button
            type="button"
            aria-label="Decrease leverage"
            disabled={value <= 1}
            onClick={() => change(value - 1)}
          >
            <Minus />
          </button>
          <output htmlFor="ticketLeverage" data-tone={over ? 'loss' : undefined}>
            {value}×
          </output>
          <button
            type="button"
            aria-label="Increase leverage"
            disabled={value >= maximum}
            onClick={() => change(value + 1)}
          >
            <Plus />
          </button>
          <button type="button" disabled={value === maximum} onClick={() => change(maximum)}>
            Max
          </button>
        </div>
      </div>
      <div className="leverageTrack">
        <button
          type="button"
          aria-label="Reset leverage to 1x"
          disabled={value === 1}
          onClick={() => change(1)}
        >
          1×
        </button>
        <input
          id="ticketLeverage"
          type="range"
          aria-label="Leverage"
          aria-valuetext={value + 'x'}
          aria-invalid={over}
          min={1}
          max={maximum}
          step={1}
          disabled={maximum <= 1}
          style={{ '--leverage-fill': progress + '%' } as CSSProperties}
          value={Math.min(maximum, value)}
          onChange={(e) => change(e.target.valueAsNumber)}
        />
        <span>{maximum}×</span>
      </div>
      {notice && <small role="status">{notice}</small>}
    </div>
  )
}

type EstimateProps = {
  exposure?: Exposure
  side: Side
  usd?: number
  wallet: boolean
  unavailable: string
}

export function CrossEstimate({ exposure, side, usd, wallet, unavailable }: EstimateProps) {
  if (!wallet)
    return <small>Connect a funded wallet to check your Phoenix account leverage and position limit.</small>
  if (!exposure) return <small role="status">{unavailable}</small>
  const { current, projected } = accountLeverage(exposure, side, usd ?? 0)
  return (
    <div className="crossEstimate">
      <strong>Estimated account leverage</strong>
      <div className="projection">
        <div>
          <small>Now</small>
          <b>{number(current)}×</b>
        </div>
        <div>
          <small>After full fill</small>
          <b>{usd ? number(projected) + '×' : 'Unavailable'}</b>
        </div>
        <div>
          <small>Cross collateral</small>
          <b>${number(exposure.collateralUsd)}</b>
        </div>
      </div>
      <small>Open positions only. Excludes open orders, price moves, costs and other fills.</small>
    </div>
  )
}

export function StopWarning({ loss, sizingUsd }: { loss: number; sizingUsd?: number }) {
  if (!sizingUsd || loss <= sizingUsd + 1e-8) return null
  return (
    <small className="sizingWarning" role="status" data-tone="loss">
      The estimated loss at the stop exceeds the sizing amount.
    </small>
  )
}
