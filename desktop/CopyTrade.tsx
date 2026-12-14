import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  BellRing,
  ChevronDown,
  ChevronRight,
  RefreshCw,
} from 'lucide-react'
import {
  age,
  api,
  compact,
  levelPrice,
  number,
  percent,
  short,
  stamp,
  type Market,
  type Session,
} from './model'
import { tone } from './Art'
import { categoryOf, liveRestriction, ownershipLabel, referenceAsset } from './markets'
import { currentSource, currentSpot, type CopyFeed, type CopyItem } from './copy'
import { PerpReview } from './PerpReview'

function elapsed(when: number) {
  const label = age(when)
  return label === 'now' ? label : label + ' ago'
}

type Props = {
  market: Market
  session: Session | null
  stale: boolean
  paused: boolean
  send: <T>(action: string, body: object, guard?: () => void) => Promise<T>
  notify: (message: string) => void
  review: (item: CopyItem, mode?: 'paper' | 'phoenix') => void
  profile: (id: string) => void
}

export function CopyTrade({ market, session, stale, paused, send, notify, review, profile }: Props) {
  const { symbol } = market
  const tokenized = categoryOf(market) !== 'Crypto'
  const phoenixOnly = referenceAsset(symbol)?.hyper === null
  const venues: ('All' | CopyItem['venue'])[] = phoenixOnly ? ['Phoenix'] : ['All', 'Phoenix', 'Hyperliquid']
  const restriction = liveRestriction(market)
  const [venue, filter] = useState<'All' | CopyItem['venue']>(phoenixOnly ? 'Phoenix' : 'All')
  const [result, replace] = useState<CopyFeed>()
  const [version, reload] = useState(0)
  const [loading, pending] = useState(true)
  const [error, fail] = useState('')
  const [watching, setWatching] = useState('')
  const [, tick] = useState(0)
  const mounted = useRef(false)
  const refresh = () => reload((v) => v + 1)
  useEffect(() => {
    mounted.current = true
    const clock = setInterval(() => {
      if (!document.hidden) tick(Date.now())
    }, 1000)
    return () => {
      mounted.current = false
      clearInterval(clock)
    }
  }, [])

  useEffect(() => {
    // Don't let an older poll overwrite a watch change. Resume with a fresh snapshot after a ticket.
    if (paused || watching) return
    let active = true
    const load = async () => {
      pending(true)
      try {
        const data = await api<CopyFeed>('copy/' + symbol, session)
        if (!active) return
        if (data.symbol !== symbol) throw Error('Wrong market returned. Please refresh.')
        replace(data)
        fail('')
      } catch (e) {
        if (active) fail((e as Error).message)
      } finally {
        if (active) pending(false)
      }
    }
    void load()
    const timer = setInterval(() => {
      if (!document.hidden) void load()
    }, 30000)
    const resume = () => {
      if (!document.hidden) refresh()
    }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
    }
  }, [symbol, session, paused, version, watching])

  async function toggle(item: CopyItem) {
    if (watching) return
    setWatching(item.id)
    try {
      const { following } = await send<{ following: boolean }>(
        'copy-watch',
        { symbol, copyId: item.id, enable: !item.following },
        () => {
          if (!mounted.current || (!item.following && (!currentSource(item, symbol) || !navigator.onLine))) {
            throw Error('Refresh the position and try again.')
          }
        },
      )
      if (!mounted.current) return
      replace(
        (prev) =>
          prev && {
            ...prev,
            items: prev.items.map((row) => (row.id === item.id ? { ...row, following } : row)),
          },
      )
      notify(following ? 'Watching this exit in Notifications' : 'Stopped watching this position')
    } catch (e) {
      if (mounted.current) notify((e as Error).message)
    } finally {
      if (mounted.current) setWatching('')
    }
  }

  const rows =
    result?.items.filter((x) => x.symbol === symbol && (venue === 'All' || venue === x.venue)) ?? []
  const offline = !navigator.onLine || !!error
  const spotReady = !stale && currentSpot(market)
  const unavailable = result?.unavailable.filter((v) => !(phoenixOnly && v === 'Hyperliquid')) ?? []
  return (
    <section className="copyFeed" aria-label="Copy trade positions">
      <h2>Copy a {symbol} trade</h2>
      <p className="copyGuide">
        <b className="side Long">Long</b> expects a rise. <b className="side Short">Short</b> expects a fall.
        Try a one-time simulation without funds. Choose your own amount and close it in Positions.
      </p>
      {tokenized && (
        <p className="copyGuide">
          Public positions are perpetual contracts. Paper copies use CoinGecko’s tokenized reference price,
          which may differ from the contract price. {ownershipLabel(market)}.
        </p>
      )}
      {restriction && (
        <small className="liveNotice">
          <strong>Paper only</strong> · {restriction}
        </small>
      )}
      <div className="copyControls">
        <div className="pills" role="group" aria-label="Position source">
          {venues.map((v) => (
            <button key={v} aria-label={v} aria-pressed={venue === v} onClick={() => filter(v)}>
              {v}
              {phoenixOnly && ' only'}
            </button>
          ))}
        </div>
        <button
          className="icon"
          aria-label="Refresh positions"
          disabled={loading || !!watching}
          onClick={refresh}
        >
          <RefreshCw className={loading ? 'spinning' : undefined} />
        </button>
      </div>
      <small>
        Sample of public positions · Sizes in USD. Tap <b>Watch exit</b> for a closing alert.
      </small>
      {error && (
        <div role="alert" className="error">
          {error}{' '}
          <button className="link" onClick={refresh}>
            Retry
          </button>
        </div>
      )}
      {!!unavailable.length && (
        <div className="note" role="status">
          {unavailable.join(' and ')} data temporarily unavailable.
        </div>
      )}
      {!result && !error && (
        <div className="spinner" role="status">
          Checking open {symbol} positions…
        </div>
      )}
      {result && !rows.length && !error && (
        <div className="empty">
          No tracked {symbol} positions to show{venue !== 'All' ? ' on ' + venue : ''}.
          {!phoenixOnly && venue !== 'All' && (
            <button className="secondary" onClick={() => filter('All')}>
              Show both venues
            </button>
          )}
        </div>
      )}
      <div className="copyList">
        {rows.map((item) => {
          const fresh = currentSource(item, symbol) && !offline && !result?.unavailable.includes(item.venue)
          const gap = (market.price / item.entry - 1) * 100
          const Arrow = item.side === 'Long' ? ArrowUpRight : ArrowDownRight
          return (
            <article key={item.id} className="copyCard">
              <div className="copyHead">
                <div>
                  <span className={'side ' + item.side}>
                    <Arrow />
                    {item.side}
                  </span>
                  <strong title={'Position size · $' + number(item.usd) + ' USD'}>{compact(item.usd)}</strong>
                  <span className="sub">{item.venue}</span>
                </div>
                <small className="copyTime" title={stamp(item.observed)}>
                  {fresh ? 'Checked ' + elapsed(item.observed) : 'Unverified'}
                </small>
              </div>
              <details className="copyIdentity">
                <summary>
                  <code>{short(item.wallet)}</code>
                  <ChevronDown />
                  {item.opened > 0 && <span>Opened {elapsed(item.opened)}</span>}
                </summary>
                <code>{item.wallet}</code>
                <small>
                  Observed {stamp(item.observed)}
                  {item.opened > 0 && ' · Opened ' + stamp(item.opened)}
                </small>
              </details>
              <div className="copyPrices">
                <span>
                  <small>Avg. entry</small>
                  {levelPrice(item.entry)}
                </span>
                <span>
                  <small>{tokenized ? 'Reference' : 'Spot now'}</small>
                  {spotReady ? levelPrice(market.price) : 'Unavailable'}
                </span>
                <span
                  title={
                    tokenized
                      ? 'Tokenized reference compared with the trader’s average contract entry.'
                      : 'The price gap compares spot with the trader’s average entry.'
                  }
                >
                  <small>{tokenized ? 'Ref. vs. entry' : 'Spot vs. entry'}</small>
                  <b data-tone={spotReady ? tone(gap) : undefined}>{spotReady ? percent(gap) : 'N/A'}</b>
                </span>
              </div>
              {item.change && <div className="copyChange">{item.change}</div>}
              <p className="copyContext">
                <b>Market context · CoinGecko</b> {item.context}
              </p>
              {item.thesis && (
                <p className="copyThesis">
                  <b>Trader’s thesis</b>{' '}
                  {item.authorId && item.authorName && (
                    <button className="link" onClick={() => profile(item.authorId!)}>
                      @{item.authorName} <ArrowUpRight />
                    </button>
                  )}{' '}
                  {item.thesis}
                </p>
              )}
              {!restriction && (
                <PerpReview
                  market={market}
                  side={item.side}
                  disabled={!fresh || !spotReady || !!watching}
                  review={() => {
                    if (currentSource(item, symbol) && currentSpot(market) && navigator.onLine)
                      review(item, 'phoenix')
                    else refresh()
                  }}
                />
              )}
              <div className="copyActions">
                <button
                  className="secondary"
                  aria-pressed={item.following}
                  disabled={!!watching || (!item.following && !fresh)}
                  onClick={() => toggle(item)}
                >
                  {item.following ? <BellRing /> : <Bell />}
                  {watching === item.id ? 'Saving…' : item.following ? 'Stop watching' : 'Watch exit'}
                </button>
                <button
                  className="primary"
                  disabled={!fresh || !spotReady || !!watching}
                  onClick={() => {
                    if (currentSource(item, symbol) && currentSpot(market) && navigator.onLine) review(item)
                    else refresh()
                  }}
                >
                  Copy trade <ChevronRight />
                </button>
              </div>
            </article>
          )
        })}
      </div>
      {!!rows.length && (
        <small className="copyFoot">
          Market context describes price and volume. Only a published thesis gives the trader’s reasoning.
          Exit alerts never close your trades.
        </small>
      )}
    </section>
  )
}
