import { useEffect, useState } from 'react'
import { ArrowUpRight, ArrowDownRight, BellRing, RefreshCw, UsersRound, LoaderCircle } from 'lucide-react'
import {
  age,
  api,
  currency,
  levelPrice,
  number,
  percent,
  stamp,
  type Scan,
  type Market,
  type Session,
  type Setup,
  type Score,
  type Profile,
  type Signal,
} from './model'
import { tone, Token } from './Art'
import { PerpReview } from './PerpReview'
import { currentSpot } from './copy'
import { liveRestriction } from './markets'
import { readGuide } from './guide'
import { LeverageSuggestion } from './LeverageSuggestion'
export function Scorecard({ stats, short = false }: { stats: Score; short?: boolean }) {
  if (!stats.trades) return <span className="sub">No completed replay trades</span>
  return (
    <span className={'scoreRow ' + (short ? 'compactScore' : 'levels')}>
      <span>
        <small>{short ? '30d sim' : 'Trades'}</small>
        <b>
          {stats.trades}
          {short ? ' trades' : ''}
        </b>
      </span>
      <span>
        <small>Win rate</small>
        <b>{number(stats.winRate, 1)}%</b>
      </span>
      <span>
        <small>Mean</small>
        <b data-tone={tone(stats.mean)}>{percent(stats.mean)}</b>
      </span>
      <span>
        <small title="Maximum drawdown on compounded closed trades">Max DD</small>
        <b data-tone={tone(-stats.drawdown)}>{number(stats.drawdown)}%</b>
      </span>
    </span>
  )
}
export function Participation({ s }: { s: Setup }) {
  return (
    <span className="participation">
      <UsersRound size={14} /> {s.conviction.phoenix} Phoenix · {s.conviction.paper} paper{' '}
      <span>Open traders</span>
    </span>
  )
}
export function Indicators({ s }: { s: Setup }) {
  const v = s.indicators
  return (
    <>
      <div className="indicatorGrid">
        {[
          ['RSI · 14', number(v.rsi, 1)],
          ['EMA · 9', levelPrice(v.ema9)],
          ['EMA · 21', levelPrice(v.ema21)],
          ['Volume · 24h', v.volumeRatio === null ? 'N/A' : number(v.volumeRatio) + '×'],
          ['Support', levelPrice(v.support)],
          ['Resistance', levelPrice(v.resistance)],
          ['Volatility', number(v.volatility) + '%'],
        ].map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <small>
        Volume compares the rolling 24h total with the prior day’s hourly readings. Volatility uses the
        standard deviation of reference prices relative to their mean.
      </small>
    </>
  )
}
export function Timeline({ history }: { history: Signal[] }) {
  return (
    <div className="signalLog">
      <h3>Signal history</h3>
      <small>
        Reference prices at first observation. Orders and hourly replay results are tracked separately.
      </small>
      {!history.length && <p>No signals recorded yet.</p>}
      {history.map((s) => (
        <div key={s.id} className="logged">
          <div className="flex">
            <b>
              {s.name} · <span className={'side ' + s.side}>{s.side}</span>
            </b>
            <span data-tone={s.status === 'Target' ? 'gain' : s.status === 'Stopped' ? 'loss' : 'flat'}>
              {s.status}
            </span>
          </div>
          <small>
            {stamp(s.started)}{' '}
            {s.ended
              ? ' → ' + stamp(s.ended) + ' at ' + levelPrice(s.exit)
              : ' · Expires ' + stamp(s.expires)}
          </small>
          <div className="original">
            <span>Entry {levelPrice(s.entry)}</span>
            <span data-tone="gain">TP {levelPrice(s.target)}</span>
            <span data-tone="loss">SL {levelPrice(s.stop)}</span>
          </div>
          <small>{s.ta}</small>
        </div>
      ))}
    </div>
  )
}
export function RecordSummary({ record: r }: { record: Profile['reputation'] }) {
  return (
    <div className="record">
      <h3>Public record</h3>
      <small>
        Shared positions only. Win rate and PnL use closed trades. Phoenix results reflect the positions this
        trader chose to share.
      </small>
      {(['phoenix', 'paper'] as const).map((mode) => {
        const x = r[mode]
        return (
          <div className="recordRow" key={mode}>
            <div>
              <small>{mode === 'phoenix' ? 'Shared Phoenix' : 'Paper'}</small>
              <b>
                {x.open} open · {x.closed} closed
              </b>
            </div>
            <div>
              <small>Win rate</small>
              {x.closed ? number(x.winRate, 1) + '%' : 'N/A'}
            </div>
            <div>
              <small>Closed PnL</small>
              <b data-tone={tone(x.netPnl)}>{x.closed ? currency(x.netPnl) : 'N/A'}</b>
            </div>
          </div>
        )
      })}
      <small>
        Linked theses · {r.completedTheses} completed · {r.openTheses} open
      </small>
    </div>
  )
}
type FeedProps = {
  session: Session | null
  markets: Market[]
  watching: string[]
  busy: boolean
  visit: (symbol: string) => void
  ticket: (symbol: string, plan: Setup, live: boolean) => void
}
export function Opportunities({ session, markets, watching, busy, visit, ticket }: FeedProps) {
  const [scan, setScan] = useState<Scan>(),
    [fail, message] = useState(''),
    [version, change] = useState(0),
    [filter, choose] = useState('All')
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let active = true
    async function load() {
      setLoading(true)
      try {
        const data = await api<Scan>('opportunities', session)
        if (active) {
          setScan(data)
          message('')
        }
      } catch (e) {
        if (active) {
          setScan(undefined)
          message((e as Error).message)
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    const timer = setInterval(() => {
      if (!document.hidden) load()
    }, 30000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [session, version])
  const [, tick] = useState(0)
  const now = Date.now()
  const freshScan =
    scan &&
    scan.scanned > 0 &&
    Number.isSafeInteger(scan.updated) &&
    scan.updated <= now + 5000 &&
    now - scan.updated < 150_000
  const rows =
    scan?.items
      .filter(
        ({ setup: s }) =>
          filter === 'All' || filter === s.side || (filter === 'Watching' && watching.includes(s.id)),
      )
      .map(({ rank, symbol, setup, price }) => {
        const market = markets.find((m) => m.symbol === symbol)
        const restriction = market && liveRestriction(market)
        const guide =
          freshScan && navigator.onLine && market?.liveEnabled && !restriction && currentSpot(market, now)
            ? readGuide(setup, symbol, price, now)
            : undefined
        return { rank, symbol, setup, market, guide, restriction }
      }) || []
  // A suggestion can expire before the next 30-second scan.
  const nextExpiry = Math.min(
    ...rows.map(({ guide }) => (guide && scan ? Math.min(guide.expires, scan.updated + 150_000) : Infinity)),
  )
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, nextExpiry - Date.now()))
    return () => clearTimeout(timer)
  }, [nextExpiry])
  return (
    <div className="opportunity">
      <div className="flex">
        <div className="sub">
          {scan
            ? scan.items.length +
              ' active · ' +
              scan.scanned +
              ' of ' +
              scan.total +
              ' markets scanned · ' +
              age(scan.updated)
            : 'Scanning markets…'}
        </div>
        <button
          className="icon"
          disabled={loading}
          onClick={() => change((v) => v + 1)}
          aria-label="Refresh opportunities"
        >
          <RefreshCw className={loading ? 'spinning' : ''} />
        </button>
      </div>
      <div className="pills filters">
        {['All', 'Long', 'Short', 'Watching'].map((t) => (
          <button key={t} aria-pressed={t === filter} onClick={() => choose(t)}>
            {t}
          </button>
        ))}
      </div>
      <small>
        Watched setups first, then newest signals. Rank reflects relevance. All replay results are
        hypothetical.
      </small>
      {rows.some(({ guide }) => guide?.leverage) && (
        <small className="guideBasis">
          Leverage suggestions assume $10 with no open position. Your size and account can lower the limit.
          Losses can exceed estimates.
        </small>
      )}
      {loading && !scan && (
        <div className="spinner">
          <LoaderCircle className="spinning" /> Finding active signals
        </div>
      )}
      {fail && <p className="error">{fail}</p>}
      {scan && scan.scanned < scan.total && (
        <p className="note">Partial coverage. Refresh to retry missing markets.</p>
      )}
      {scan && !rows.length && (
        <p>No matching signals right now. Watch a setup to hear when its conditions line up.</p>
      )}
      <div className="scanGrid">
        {rows.map(({ rank, symbol, setup: s, market, guide, restriction }) => (
          <article className="scanCard" key={s.signalId}>
            <div className="flex">
              <button className="scanAsset" onClick={() => visit(symbol)}>
                <span className="mono">#{rank}</span>
                <Token symbol={symbol} />
                <b>{symbol}</b>
                {watching.includes(s.id) && <BellRing size={14} />}
              </button>
              <span className="sub">
                {age(s.started) === 'now' ? 'Just observed' : age(s.started) + ' ago'}
              </span>
            </div>
            <div className="scanHeadline">
              <b>{s.name}</b> <span className={'side ' + s.side}>{s.side}</span>
            </div>
            <div className="ta">{s.ta}</div>
            <div className="original">
              <span>Entry {levelPrice(s.entry)}</span>
              <span data-tone="gain">TP {levelPrice(s.target)}</span>
              <span data-tone="loss">SL {levelPrice(s.stop)}</span>
            </div>
            {guide && <LeverageSuggestion guide={guide} />}
            {restriction && <small className="guideUnavailable">{restriction}</small>}
            <Scorecard stats={s.score} short />
            <Participation s={s} />
            <PerpReview
              market={market}
              side={s.side}
              setup={s}
              disabled={busy}
              review={() => ticket(symbol, s, true)}
            />
            <div className="flex">
              <button className="link" onClick={() => visit(symbol)}>
                View market
              </button>
              <button disabled={busy} className="link" onClick={() => ticket(symbol, s, false)}>
                Paper {s.side.toLowerCase()} {s.side === 'Long' ? <ArrowUpRight /> : <ArrowDownRight />}
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}
