import { useLayoutEffect, useRef } from 'react'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import { canClose, type Holding } from './funds'
import type { Candidate, OrderReceipt } from './marketReceipt'
import type { AccountState, useReceipt } from './phoenixAccount'
import { entryPrice, HoldingPnl } from './HoldingPnl'
import './orderStatus.css'

type Props = {
  symbol: string
  marker: string | OrderReceipt
  unsaved: boolean
  lookup?: string | Candidate
  receipt: ReturnType<typeof useReceipt>
  funds: AccountState
  busy: boolean
  clearing: boolean
  onPositions: () => void
  open: (page: 'overview' | Holding) => void
}

function description({ marker, receipt, lookup, busy }: Props) {
  if (busy) return 'Review the transaction in your wallet.'
  if (receipt.state === 'unknown') {
    if (typeof marker === 'object' && marker.declined)
      return 'Your wallet reported a declined request. Check your position before placing another order.'
    if (!lookup) return 'No transaction ID was saved. The order may still have gone through.'
    return 'We couldn’t verify the receipt. Check the live position below before placing another order.'
  }
  if (typeof marker !== 'object' || marker.execution !== 'market')
    return 'A passive limit can rest without filling. Check positions and resting orders before placing another order.'
  if (receipt.state === 'confirmed') return 'Market order filled in full.'
  if (receipt.state === 'failed') return 'Market order failed. No entry filled. Network fees may apply.'
  return 'Waiting for confirmation. Avoid placing this order again.'
}

const decimal = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 12 })

export function OrderStatus(props: Props) {
  const { symbol, lookup, receipt, funds, busy, clearing, open } = props
  const { account, loading, pending, refresh } = funds
  const holding = account?.positions.find((p) => p.symbol === symbol)
  const side = holding && (holding.netBaseLots > 0 ? 'Long' : 'Short')
  const signature = typeof lookup === 'string' ? lookup : lookup?.signature
  const header = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const sheet = header.current?.closest('.sheet')
    if (sheet) sheet.scrollTop = 0
  }, [])
  return (
    <section className="orderStatus" ref={header}>
      <h3 role="status">
        {busy
          ? 'Waiting for wallet'
          : receipt.state === 'confirmed'
            ? 'Confirmed on Solana'
            : receipt.state === 'failed'
              ? 'Failed on Solana'
              : receipt.state === 'unknown'
                ? 'Order unconfirmed'
                : typeof lookup === 'object'
                  ? 'Checking order…'
                  : 'Submitted to Solana'}
      </h3>
      <p>{description(props)}</p>
      {props.unsaved && !busy && (
        <small role="alert">
          This browser couldn’t save the receipt. Save the transaction link before leaving this ticket.
        </small>
      )}
      {signature && !busy && (
        <div className="orderLinks">
          <a className="link" href={'https://solscan.io/tx/' + signature} target="_blank" rel="noreferrer">
            Wallet transaction <ArrowUpRight />
          </a>
          {receipt.available && receipt.state === 'unknown' && (
            <button type="button" className="link" disabled={clearing} onClick={receipt.retry}>
              Check status again
            </button>
          )}
        </div>
      )}
      <div className="orderPosition">
        <div className="flex">
          <b>{holding ? symbol + ' position open' : 'Your position'}</b>
          <button
            type="button"
            className="link"
            aria-label="Refresh position"
            disabled={busy || clearing || loading}
            onClick={() => void refresh()}
          >
            <RefreshCw className={loading ? 'spinning' : undefined} /> Refresh
          </button>
        </div>
        {!account ? (
          <small>{loading ? 'Checking Phoenix…' : 'Position unavailable. Refresh to check again.'}</small>
        ) : !holding ? (
          <small>No open {symbol} position</small>
        ) : (
          <>
            <strong>
              <span className={'side ' + side}>{side}</span> {decimal(holding.size)} {symbol}
            </strong>
            <small>
              Entry {entryPrice(holding)} · Mark ${decimal(holding.mark)}
            </small>
            <HoldingPnl holding={holding} inline />
            {canClose(holding) ? (
              <button
                type="button"
                className="primary wide"
                aria-label={'Close ' + symbol + ' position'}
                disabled={busy || clearing || !!pending}
                onClick={() => open(holding)}
              >
                Close {symbol}
              </button>
            ) : (
              <small>Read only</small>
            )}
            <small>
              {pending
                ? 'Check your last transaction in My Phoenix account first.'
                : 'Closing leaves funds on Phoenix. Withdraw USDC separately.'}
            </small>
          </>
        )}
      </div>
      <div className="receiptActions">
        {!props.unsaved && (
          <button type="button" className="primary" disabled={busy || clearing} onClick={props.onPositions}>
            View positions
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={busy || clearing}
          onClick={() => open('overview')}
        >
          My Phoenix account
        </button>
      </div>
    </section>
  )
}
