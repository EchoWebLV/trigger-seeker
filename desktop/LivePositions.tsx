import { RefreshCw } from 'lucide-react'
import { Token } from './Art'
import { AccountLink } from './Phoenix'
import { entryPrice, HoldingPnl, TotalPnl } from './HoldingPnl'
import { canClose, type Holding } from './funds'
import { type Session, number, levelPrice } from './model'
import { usePhoenixAccount } from './phoenixAccount'
import './livePositions.css'

type Props = {
  session: Session
  portfolio: boolean
  current: string
  available: string[]
  visit: (symbol: string) => void
  manage: (holding?: Holding) => void
  increase?: (holding: Holding) => void
}

export function LivePositions({ session, portfolio, current, available, visit, manage, increase }: Props) {
  const state = usePhoenixAccount(session)
  const { account, pending, loading, refresh } = state
  const positions = account?.positions
    .slice()
    .sort(
      (a, b) =>
        Number(b.symbol === current) - Number(a.symbol === current) || a.symbol.localeCompare(b.symbol),
    )
  const manageFunds = () => manage()
  return (
    <section className="myPhoenix" aria-label="My Phoenix positions">
      {portfolio && <AccountLink state={state} open={manageFunds} />}
      <div className="myPhoenixHead">
        <b>My positions</b>
        <span
          className="crossStatus"
          data-ready={!!account}
          title={positions?.length ? 'Checks Phoenix about every 5 seconds while visible' : undefined}
        >
          Phoenix · Cross
        </span>
        {positions && <TotalPnl positions={positions} />}
        <button
          type="button"
          className="myRefresh"
          aria-label="Refresh my positions"
          disabled={loading}
          onClick={() => void refresh()}
        >
          <RefreshCw className={loading ? 'spinning' : undefined} />
        </button>
        {!portfolio && (
          <button type="button" className="myFunds" onClick={manageFunds}>
            {pending ? 'Check transaction' : account && !account.registered ? 'Set up' : 'Manage funds'}
          </button>
        )}
      </div>
      {!account ? (
        <div className="myNotice" role="status">
          {loading ? 'Checking Phoenix…' : 'Positions unavailable. Refresh to check again.'}
        </div>
      ) : (
        <>
          {!positions?.length && (
            <div className="myNotice">
              {account.registered ? 'No open cross positions' : 'Set up your Phoenix account to trade.'}
            </div>
          )}
          {positions?.map((p) => {
            const long = p.netBaseLots > 0
            const side = long ? 'Long' : 'Short'
            const label = (
              <>
                <Token symbol={p.symbol} />
                <span>
                  <b>{p.symbol}</b>
                  <span data-tone={long ? 'gain' : 'loss'}>{side}</span>
                </span>
              </>
            )
            return (
              <div className="myPhoenixRow" key={[p.symbol, p.netBaseLots, p.entryUsd].join(':')}>
                {available.includes(p.symbol) ? (
                  <button
                    type="button"
                    className="myInstrument"
                    aria-label={'View ' + p.symbol + ' market, ' + side + ' position'}
                    onClick={() => visit(p.symbol)}
                  >
                    {label}
                  </button>
                ) : (
                  <div className="myInstrument">{label}</div>
                )}
                <div className="myMetric">
                  <span>Size</span>
                  {p.size.toLocaleString('en-US', { maximumFractionDigits: 12 })}
                </div>
                <div className="myMetric">
                  <span>Entry</span>
                  {entryPrice(p)}
                </div>
                <div className="myMetric">
                  <span>Mark</span>
                  {levelPrice(p.mark)}
                </div>
                <div className="myMetric">
                  <span>Value</span>${number(p.mark * p.size)}
                </div>
                <HoldingPnl holding={p} />
                {canClose(p) ? (
                  <div className="myActions">
                    {increase && available.includes(p.symbol) && (
                      <button
                        type="button"
                        className="myAdd"
                        aria-label={'Add to ' + p.symbol + ' ' + side.toLowerCase()}
                        disabled={!!pending}
                        onClick={() => increase(p)}
                      >
                        Add
                      </button>
                    )}
                    <button
                      type="button"
                      className="myClose"
                      aria-label={'Close ' + p.symbol + ' position'}
                      disabled={!!pending}
                      onClick={() => manage(p)}
                    >
                      Close
                    </button>
                  </div>
                ) : (
                  <span className="myNotice">Read only</span>
                )}
              </div>
            )
          })}
          {!!account.openOrders && (
            <div className="myNotice">
              {account.openOrders} resting {account.openOrders === 1 ? 'order' : 'orders'} can still fill.
            </div>
          )}
          {pending && (
            <div className="myNotice">
              Check the last transaction in your Phoenix account before continuing.
            </div>
          )}
        </>
      )}
    </section>
  )
}
