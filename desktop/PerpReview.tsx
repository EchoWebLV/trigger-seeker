import { ArrowUpRight } from 'lucide-react'
import { liveRestriction } from './markets'
import { number, type Market, type Setup, type Side } from './model'

// A shortcut into the reviewed ticket only. No signing or order action here.
type Props = {
  market?: Market
  setup?: Setup
  amount?: number
  side: Side
  disabled: boolean
  review: () => void
}

export function PerpReview({ market, setup, amount, side, disabled, review }: Props) {
  const restriction = market ? liveRestriction(market) : 'Market unavailable'
  const distance = setup && setup.entry > 0 ? Math.abs(1 - setup.stop / setup.entry) * 100 : null
  return (
    <div className="perpReview">
      {distance !== null && Number.isFinite(distance) ? (
        <span title="Price distance from signal entry to stop, before leverage and trading costs">
          Stop distance <b>{distance > 0 && distance < 0.01 ? '<0.01' : number(distance)}%</b>
        </span>
      ) : (
        <span>Choose your size</span>
      )}
      {restriction || !market ? (
        <span title={restriction}>Paper only</span>
      ) : (
        <button
          type="button"
          className="phoenixReview"
          aria-label={'Review ' + market.symbol + ' ' + side.toLowerCase() + ' on Phoenix'}
          title="Review a live perpetual order. Wallet approval required."
          disabled={disabled}
          onClick={review}
        >
          {amount ? 'Phoenix ' + side.toLowerCase() + ' · $' + amount : 'Phoenix Live'} <ArrowUpRight />
        </button>
      )}
    </div>
  )
}
