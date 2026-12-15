import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useId,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  ArrowDownRight,
  ArrowUpRight,
  ChartCandlestick,
  ChartPie,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Crosshair,
  List,
  Maximize2,
  Megaphone,
  Minimize2,
  Newspaper,
  Orbit,
  Pause,
  Play,
  RotateCw,
  Star,
  X,
} from 'lucide-react'
import { Token, tone } from './Art'
import { CalloutAvatar, CalloutFacts } from './CalloutFacts'
import { currentSpot } from './copy'
import { currentMark } from './risk'
import { age, levelPrice, price, percent, compact } from './model'
import { secureLink } from './newsFeed'
import {
  bubbleLayout,
  freshPulse,
  satellites,
  satelliteSlots,
  splitShares,
  stableOrder,
  type HomeCoin,
  type Kind,
  type Satellite,
  type SatelliteOrder,
  type Snapshot,
  type Cluster,
} from './homeData'
import './home.css'

import type { Market, Setup } from './model'
export type HomeSetup = Pick<
  Setup,
  'id' | 'signalId' | 'name' | 'side' | 'entry' | 'stop' | 'target' | 'expires'
>
export type HomeProps = {
  notice?: string
  markets: Market[]
  paused: boolean
  busy: boolean
  onIntentChange?: () => void
  saved: string[]
  toggleSaved: (symbol: string) => void
  visit: (symbol: string, tab?: string) => void
  news: (symbol: string) => void
  callouts: (symbol: string) => void
  trade: (symbol: string) => void
  review: (symbol: string, setup: HomeSetup) => void
}

const label = {
  all: 'All signals',
  whales: 'Whales',
  news: 'News',
  setups: 'Setups',
  callouts: 'Callouts',
} as const
const kinds = ['whales', 'news', 'setups', 'callouts'] as const
const hasSignals = (coin: HomeCoin) => kinds.some((kind) => coin[kind]?.length)
const pendingSignals = (coin: HomeCoin, partial: string[]) =>
  kinds.some((kind) => (coin.partial ?? partial).includes(kind))
type Filter = keyof typeof label
const incomplete = {
  whales: 'Whale sample incomplete',
  news: 'News coverage incomplete',
  setups: 'Setup scan incomplete',
  callouts: 'Pump.fun callouts unavailable',
}
const missing = {
  whales: 'No $25k+ position in this sample',
  news: 'No stories in the last 24 hours',
  setups: 'No active setup',
  callouts: 'No recent callouts in this sample',
}
function emptySignals(filter: Filter, partial: string[], coin: HomeCoin) {
  if (filter === 'callouts' && !coin.callouts) return incomplete.callouts
  if (filter === 'all')
    return kinds.some((k) => partial.includes(k)) ? 'Limited coverage' : 'No current signals'
  return partial.includes(filter) ? incomplete[filter] : missing[filter]
}

type Focus = { symbol: string; kind?: Kind; id?: string }
type Actions = Pick<
  HomeProps,
  'notice' | 'visit' | 'news' | 'callouts' | 'trade' | 'review' | 'busy' | 'toggleSaved' | 'saved'
>

// Use each token's familiar accent to find it again without depending on direction.
const accents: Record<string, string> = {
  BTC: '#ffac46',
  SOL: '#ad86ff',
  ETH: '#8ea6ff',
  AAVE: '#bf94ff',
  HYPE: '#65ebd7',
  XRP: '#b9ccdc',
  JUP: '#78ecd2',
  NEAR: '#a3f19e',
  ZEC: '#ffc558',
  SUI: '#63baff',
  DOGE: '#ffd883',
  TAO: '#b9c9dc',
  AVAX: '#ff626e',
  JTO: '#4ceab1',
  LINK: '#578fff',
  RAY: '#73aeff',
  PUMP: '#7ceba2',
  ORCA: '#ffda56',
  SKR: '#d6ccff',
  FARTCOIN: '#ff976a',
}
const move = (c: HomeCoin) => (c.change === null ? 'N/A' : percent(c.change))
const signalTone = (s: string) =>
  s === 'Long' || s === 'Bullish' ? 'gain' : s === 'Short' || s === 'Bearish' ? 'loss' : 'flat'
function WhaleIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M16.8 12.5c-1.6-2.2-5.8-3.8-9.4-3.3A6.2 6.2 0 0 0 2 15c2.4 4.9 11.6 6.3 15.7.5 1.7-2.5 1.6-5.8 1.6-7.3" />
      <path d="M15.2 4.2c0 3.5 1.5 4.8 4 4.8 2.4 0 3.3-2.5 3.3-5-1.8.4-2.9 1.1-3.6 2.6-.7-1.3-1.9-2-3.7-2.4ZM2.5 15.5q2.8 1.2 5.3.2M6.5 12.7h.1M9 6q.4-2.8 2.8-3M8.8 6q-.6-2.5-2.8-2.5" />
    </svg>
  )
}
function KindIcon({ kind }: { kind: Kind }) {
  return kind === 'whales' ? (
    <WhaleIcon />
  ) : kind === 'news' ? (
    <Newspaper aria-hidden />
  ) : kind === 'callouts' ? (
    <Megaphone aria-hidden />
  ) : (
    <Crosshair aria-hidden />
  )
}

function usePulse(paused: boolean) {
  const [snapshot, publish] = useState<Snapshot>()
  const [problem, fail] = useState(false)
  const [retry, reload] = useState(0)
  const [now, tick] = useState(Date.now)
  const [hidden, hide] = useState(document.hidden)
  const lastReadAt = useRef<number | null>(null)
  useEffect(() => {
    function visibility() {
      hide(document.hidden)
      tick(Date.now())
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('online', visibility)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('online', visibility)
    }
  }, [])
  useEffect(() => {
    if (hidden || paused) return
    tick(Date.now())
    // Let a long absence restart cold checks, but don't repeat them on each modal toggle.
    let cold = lastReadAt.current === null || Date.now() - lastReadAt.current >= 120000
    const sampleWarmupEnd = cold ? performance.now() + 15000 : 0
    let disposed = false
    const controller = new AbortController()
    const clock = setInterval(() => tick(Date.now()), 1000)
    let timer: ReturnType<typeof setTimeout>
    async function read(checkAt?: number) {
      let delay = 15000
      let followUpAt: number | undefined
      try {
        const response = await fetch('/api/home', {
          credentials: 'omit',
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        })
        if (!response.ok) throw Error()
        const data: Snapshot = await response.json()
        if (disposed) return
        if (
          !Number.isSafeInteger(data?.updated) ||
          !Array.isArray(data.coins) ||
          !Array.isArray(data.partial)
        )
          throw Error()
        publish((prev) => (prev && data.updated < prev.updated ? prev : data))
        fail(false)
        if (cold || checkAt !== undefined) {
          const [leader] = freshPulse(data, Date.now())
          const pending = leader && pendingSignals(leader, data.partial)
          // An empty leader gets one earlier look without moving the five-second check.
          if (cold && pending && !hasSignals(leader)) {
            delay = 1250
            followUpAt = performance.now() + 5000
          } else if (leader && (data.partial.length || pending)) {
            delay = checkAt === undefined ? 5000 : Math.max(0, checkAt - performance.now())
          }
        }
        // Account sampling can still be warming after the other signals arrive.
        if (performance.now() < sampleWarmupEnd && data.coins.some((c) => c?.splitStatus === 'checking'))
          delay = Math.min(delay, 5000)
      } catch {
        if (!disposed) fail(true)
      }
      if (!disposed) {
        tick(Date.now())
        lastReadAt.current = Date.now()
        cold = false
        timer = setTimeout(() => read(followUpAt), delay)
      }
    }
    void read()
    return () => {
      disposed = true
      controller.abort()
      clearTimeout(timer)
      clearInterval(clock)
    }
  }, [paused, hidden, retry])
  return { snapshot, now, problem, retry: () => reload((v) => v + 1) }
}

function SparkChart({ market }: { market: Market }) {
  const gradient = useId()
  const series = market.spark?.filter((x) => Number.isFinite(x) && x > 0)
  if (!series || series.length < 2) return null
  const values = series.slice(-120),
    hi = Math.max(...values),
    lo = Math.min(...values)
  const y = (v: number) => (hi === lo ? 33 : 61 - (55 * (v - lo)) / (hi - lo))
  const line = values
    .map((p, i) => (i ? 'L' : 'M') + ((i * 320) / (values.length - 1)).toFixed(1) + ' ' + y(p).toFixed(2))
    .join(' ')
  return (
    <svg
      className="pulseSpark"
      data-tone={tone(market.change ?? 0)}
      viewBox="-4 0 328 73"
      preserveAspectRatio="none"
      role="img"
      aria-label={market.symbol + ' recent spot price trend'}
    >
      <defs>
        <linearGradient id={gradient} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".23" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d="M0 36H320" stroke="#ffffff25" strokeDasharray="2 5" />
      <path d={line + ' L320 73H0Z'} fill={'url(#' + gradient + ')'} />
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx="320" cy={y(values.at(-1)!)} r="3" fill="currentColor" />
    </svg>
  )
}

function Tag({ value }: { value: string }) {
  return (
    <span className="pulseTag" data-tone={signalTone(value)}>
      {value !== 'Mixed' && (signalTone(value) === 'gain' ? <ArrowUpRight /> : <ArrowDownRight />)}
      {value}
    </span>
  )
}

const sampleStatus = {
  checking: { tiny: '…', short: 'Sampling', label: 'Checking open positions' },
  limited: { tiny: 'Few', short: 'Low data', label: 'Fewer than 3 sampled accounts' },
  unavailable: { tiny: 'N/A', short: 'No split', label: 'No fresh account sample' },
} as const

function missingSample(status: NonNullable<HomeCoin['splitStatus']>) {
  return sampleStatus[status === 'ready' ? 'unavailable' : status]
}

function splitDescription(coin: HomeCoin) {
  if (!coin.splitStatus) return ''
  if (!coin.split) return 'Long / short · ' + missingSample(coin.splitStatus).label
  const { long, short, total } = splitShares(coin.split)
  return `${long}% long, ${short}% short · ${total} sampled accounts · Hyperliquid ${coin.split.hyperliquid} · Phoenix ${coin.split.phoenix} · ${age(coin.split.observed)}`
}

function BubbleSplit({ coin, diameter }: { coin: HomeCoin; diameter: number }) {
  const { split, splitStatus } = coin
  if (!splitStatus) return null
  if (!split) {
    const status = missingSample(splitStatus)
    return <span className="pulseShare waiting">{diameter < 76 ? status.tiny : status.short}</span>
  }
  const { long, short } = splitShares(split)
  const compact = diameter < 110
  const full = diameter >= 180 || (compact && diameter >= 92)
  return (
    <>
      <span className="pulseSplitRing" style={{ '--long-share': long + '%' } as CSSProperties} />
      <span className={'pulseShare' + (!compact && full ? ' full' : '')}>
        {compact && long === short ? (
          '50/50'
        ) : (
          <>
            {(!compact || long > short) && (
              <span data-tone="gain">
                {long}% {full ? 'Long' : 'L'}
              </span>
            )}
            {(!compact || short > long) && (
              <span data-tone="loss">
                {short}% {full ? 'Short' : 'S'}
              </span>
            )}
          </>
        )}
      </span>
    </>
  )
}

function SampleMeter({ coin }: { coin: HomeCoin }) {
  const { split, splitStatus } = coin
  if (!splitStatus) return null
  if (!split) return <span className="pulseSample waiting">{splitDescription(coin)}</span>
  const { long, short, total } = splitShares(split)
  return (
    <span className="pulseSample" title={splitDescription(coin)}>
      <span className="pulseSampleLabels">
        <span data-tone="gain">
          {long}% Long <span>({split.long})</span>
        </span>
        <span data-tone="loss">
          {short}% Short <span>({split.short})</span>
        </span>
      </span>
      <span className="pulseSampleTrack" style={{ '--long-share': long + '%' } as CSSProperties} />
      <span className="pulseSampleMeta">
        <span>{total} sampled</span>
        <span>Hyperliquid {split.hyperliquid}</span>
        <span>Phoenix {split.phoenix}</span>
        <time dateTime={new Date(split.observed).toISOString()}>{age(split.observed)}</time>
      </span>
    </span>
  )
}

function Detail({
  coin: c,
  now,
  market,
  focus,
  actions: a,
  partial,
  dismiss,
}: {
  coin: HomeCoin
  now: number
  market?: Market
  focus: Focus
  actions: Actions
  partial: string[]
  dismiss?: () => void
}) {
  const { symbol: s } = c
  const pinned = a.saved.includes(s)
  const [expanded, expand] = useState<Kind>()
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0
    expand(undefined)
  }, [s, focus.kind, focus.id])
  const sections = focus.kind ? [focus.kind, ...kinds.filter((k) => k !== focus.kind)] : [...kinds]
  const select = (k: Kind) => {
    if (k === 'news') return a.news(s)
    if (k === 'callouts') return a.callouts(s)
    a.visit(s, k === 'whales' ? 'Copy Trade' : 'Strategies')
  }
  const sources = { whales: 'Copy Trade', news: 'See news', setups: 'Strategies', callouts: 'All callouts' }
  const sectionName = {
    whales: 'Whale positions',
    news: 'News',
    setups: 'Trade setups',
    callouts: 'Pump.fun callouts',
  }
  const freshMarket = market && currentSpot(market) ? market : undefined
  return (
    <div className="pulseDetail">
      <div className="pulseIdentity">
        <Token symbol={s} />
        <b>{s}</b>
        <span>{market?.name}</span>
        <button
          className="pulseIcon"
          aria-label={pinned ? 'Remove ' + s + ' from saved markets' : 'Save ' + s + ' to markets'}
          aria-pressed={pinned}
          onClick={() => a.toggleSaved(s)}
        >
          <Star fill={pinned ? 'currentColor' : 'none'} />
        </button>
        {dismiss && (
          <button className="pulseIcon" aria-label="Close market details" onClick={dismiss}>
            <X />
          </button>
        )}
      </div>
      <div className="pulseBody scroll" ref={body}>
        <div className="pulseQuote">
          <div>
            <strong>{price(c.price)}</strong>
            <span data-tone={tone(c.change ?? 0)}>{move(c)}</span>
            <small>24h</small>
          </div>
          {freshMarket && <SparkChart market={freshMarket} />}
          <div className="pulseValues">
            <span>
              24h volume <b>{c.volume === null ? 'N/A' : c.volume === 0 ? '$0' : compact(c.volume)}</b>
            </span>
            {freshMarket &&
              currentMark(freshMarket) &&
              Number.isFinite(freshMarket.openInterest) &&
              freshMarket.openInterest > 0 && (
                <span>
                  Open interest <b>{compact(freshMarket.openInterest)}</b>
                </span>
              )}
          </div>
          <SampleMeter coin={c} />
        </div>
        {sections.map((k) => {
          const isFocus = focus.kind === k
          const rows = c[k]?.length ?? 0
          const amount = expanded === k ? rows : k === 'whales' ? 2 : 1
          const ordered = <T extends { id: string; signalId?: string }>(items: T[]) =>
            items
              .slice()
              .sort((x, y) =>
                isFocus
                  ? Number((y.signalId ?? y.id) === focus.id) - Number((x.signalId ?? x.id) === focus.id)
                  : 0,
              )
              .slice(0, amount)
          return (
            <section
              className={'pulsePart' + (isFocus ? ' pointed' : '')}
              key={k}
              aria-label={sectionName[k]}
            >
              <div className="pulsePartHead">
                <KindIcon kind={k} />
                <h3>
                  {sectionName[k]}
                  {k === 'whales' && <small title="Sampled positions of $25,000 or more"> $25k+</small>}
                </h3>
                <button disabled={a.busy} className="pulseRoute" onClick={() => select(k)}>
                  {sources[k]} <ChevronRight />
                </button>
              </div>
              {!rows && <div className="pulseMissing">{emptySignals(k, partial, c)}</div>}
              {k === 'whales' &&
                ordered(c.whales).map((w) => (
                  <button
                    key={w.id}
                    disabled={a.busy}
                    onClick={() => select(k)}
                    className="pulseWhaleRow"
                    title="View current sampled positions in Copy Trade"
                  >
                    <Tag value={w.side} />
                    <span>{w.venue}</span>
                    <b title={'$' + Math.round(w.usd).toLocaleString('en-US')}>{compact(w.usd)}</b>
                    <small>{age(w.observed)}</small>
                  </button>
                ))}
              {k === 'news' &&
                ordered(c.news).map((n) => (
                  <a
                    key={n.id}
                    className="pulseArticle"
                    href={secureLink(n.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Read the original source"
                  >
                    <div>
                      <Tag value={n.tone} />
                      <span>{n.source}</span>
                      <small>{age(n.at)}</small>
                      <ArrowUpRight />
                    </div>
                    <b>{n.title}</b>
                  </a>
                ))}
              {k === 'callouts' &&
                ordered(c.callouts ?? []).map((p) => (
                  <a
                    key={p.id}
                    className="pulseArticle pulseCallout"
                    href={p.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Read the original callout on Pump.fun"
                  >
                    <div>
                      <CalloutAvatar post={p} />
                      <span dir="auto">{p.author}</span>
                      <small>{age(p.at)}</small>
                      <ArrowUpRight />
                    </div>
                    <b dir="auto">{p.text}</b>
                    <CalloutFacts post={p} now={now} compact />
                  </a>
                ))}
              {k === 'setups' &&
                ordered(c.setups).map((p) => (
                  <button
                    className="pulsePlan"
                    key={JSON.stringify([p.signalId, p.side, p.entry, p.stop, p.target])}
                    disabled={a.busy}
                    onClick={() => a.review(s, p)}
                    aria-label={'Review ' + s + ' ' + p.name + ' ' + p.side + ' setup'}
                  >
                    <span>
                      <b>{p.name}</b> <Tag value={p.side} />
                      <span className="pulseOpen">
                        Review <ArrowUpRight />
                      </span>
                    </span>
                    <span className="pulseLevels">
                      <span>
                        Entry<b>{levelPrice(p.entry)}</b>
                      </span>
                      <span>
                        Target<b data-tone="gain">{levelPrice(p.target)}</b>
                      </span>
                      <span>
                        Stop<b data-tone="loss">{levelPrice(p.stop)}</b>
                      </span>
                    </span>
                  </button>
                ))}
              {rows > (k === 'whales' ? 2 : 1) && (
                <button className="pulseMore" onClick={() => expand(expanded === k ? undefined : k)}>
                  {expanded === k ? 'Show less' : 'Show ' + (rows - 1) + ' more'}
                </button>
              )}
            </section>
          )
        })}
      </div>
      {dismiss && (
        <div role="status" className="pulseAlert">
          {a.notice}
        </div>
      )}
      <div className="pulseActions">
        <button disabled={a.busy} onClick={() => a.visit(s)} className="pulseChart">
          <ChartCandlestick />
          Chart
        </button>
        <button disabled={a.busy} onClick={() => a.trade(s)} className="primary">
          {a.busy ? 'Checking…' : 'Trade ' + s} <ArrowUpRight />
        </button>
      </div>
    </div>
  )
}

function SignalBubble({
  s,
  co,
  slot,
  index,
  focus,
  onPick,
}: {
  s: Satellite
  co: HomeCoin
  slot: Cluster
  index: number
  focus?: Focus
  onPick: (f: Focus) => void
}) {
  const pos = slot.moons[index]
  const x = pos.x - slot.x,
    y = pos.y - slot.y
  const cls = signalTone(s.label)
  return (
    <>
      <span
        className="pulseWire"
        aria-hidden
        style={{ width: Math.hypot(x, y), transform: 'rotate(' + Math.atan2(y, x) + 'rad)' }}
      />
      <button
        className={'pulseMoon' + (pos.r < 22 ? ' mini' : '')}
        type="button"
        data-tone={cls}
        data-kind={s.kind}
        style={{
          width: pos.r * 2,
          height: pos.r * 2,
          left: 'calc(50% + ' + x + 'px)',
          top: 'calc(50% + ' + y + 'px)',
        }}
        title={co.symbol + ' · ' + label[s.kind] + ' · ' + s.description}
        aria-label={co.symbol + ' ' + label[s.kind] + ', ' + s.label + ' · ' + s.description}
        aria-pressed={focus?.symbol === co.symbol && focus.kind === s.kind && focus.id === s.id}
        onClick={() => onPick({ symbol: co.symbol, kind: s.kind, id: s.id })}
      >
        <KindIcon kind={s.kind} />
        {s.kind === 'callouts' ? (
          <i className="pulsePostCount" aria-hidden>
            {(co.calloutCount ?? 0) > 99 ? '99+' : co.calloutCount}
          </i>
        ) : pos.r < 22 ? (
          cls !== 'flat' && <i>{cls === 'gain' ? <ArrowUpRight /> : <ArrowDownRight />}</i>
        ) : (
          <span>{s.label}</span>
        )}
      </button>
    </>
  )
}

function ClusterView({
  coin: c,
  slot,
  index,
  filter,
  focus,
  onPick,
}: {
  coin: HomeCoin
  slot: Cluster
  index: number
  filter: Filter
  focus?: Focus
  onPick: (f: Focus) => void
}) {
  const active = focus?.symbol === c.symbol
  const [orders, remember] = useState<Partial<Record<Filter, SatelliteOrder>>>({})
  const previous = orders[filter]
  const signals = satelliteSlots(
    satellites(c).filter((s) => filter === 'all' || s.kind === filter),
    slot.moons.length,
    previous ?? orders.all,
  )
  useLayoutEffect(() => {
    if (
      previous?.length === signals.length &&
      signals.every(
        (s, i) =>
          s?.id === previous[i]?.id && s?.kind === previous[i]?.kind && s?.label === previous[i]?.label,
      )
    )
      return
    const order = signals.map((s) => s && { id: s.id, kind: s.kind, label: s.label })
    remember((all) => ({ ...all, [filter]: order }))
  }, [signals, filter, previous])
  const d = slot.r * 2
  const splitLabel = splitDescription(c)
  const muted = filter !== 'all' && !signals.some(Boolean) && !active
  const vars = {
    left: slot.x,
    top: slot.y,
    width: d,
    height: d,
    '--delay': -index * 2.7 + 's',
    '--drift': 8 + (index % 4) * 1.35 + 's',
    '--ink-coin': accents[c.symbol] ?? '#9dabbe',
    '--bubble': d + 'px',
    '--ticker': Math.max(11, Math.min(33, d * 0.18, (d * 1.45) / c.symbol.length)) + 'px',
    '--change': Math.max(10, Math.min(19, d * 0.125)) + 'px',
    '--arrival': Math.min(index * 43, 430) + 'ms',
  } as CSSProperties
  return (
    <div style={vars} className={'pulseCluster' + (active ? ' focused' : '') + (muted ? ' dimmed' : '')}>
      <div className="pulseFloat">
        <button
          type="button"
          className={
            'pulseCore' + (d < 84 ? ' small' : '') + (d < 95 && c.symbol.length > 6 ? ' longTicker' : '')
          }
          aria-pressed={active}
          data-split={c.splitStatus}
          title={splitLabel || undefined}
          onClick={() => onPick({ symbol: c.symbol })}
          aria-label={
            c.symbol +
            ', ' +
            move(c) +
            ' in 24 hours, ' +
            (splitLabel ? splitLabel + ', ' : '') +
            'view details'
          }
        >
          <span className="pulseHalo" aria-hidden />
          <Token symbol={c.symbol} />
          <strong>{c.symbol}</strong>
          <span className="pulseDelta" data-tone={tone(c.change ?? 0)}>
            {move(c)}
          </span>
          <BubbleSplit coin={c} diameter={d} />
        </button>
        {signals.map(
          (s, i) =>
            s && (
              <SignalBubble
                key={s.kind + ':' + s.label + ':' + s.id}
                s={s}
                slot={slot}
                co={c}
                index={i}
                onPick={onPick}
                focus={focus}
              />
            ),
        )}
      </div>
    </div>
  )
}

function Sheet({ close, children, name }: { close: () => void; children: ReactNode; name: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = dialog.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="pulseSheet"
      aria-label={name}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      {children}
    </dialog>
  )
}

function Guide({ close }: { close: () => void }) {
  return (
    <Sheet close={close} name="About Market pulse">
      <div className="pulseGuide scroll">
        <div className="pulseIdentity">
          <Orbit />
          <h2>Reading the map</h2>
          <button className="pulseIcon" aria-label="Close guide" onClick={close}>
            <X />
          </button>
        </div>
        <p>
          Large bubbles rank higher for 24h price movement in either direction and dollar volume. Both count
          equally. The percentage shows the 24h spot change.
        </p>
        <p>
          Select a coin to explore it. Smaller bubbles show the latest signals. Choose a signal to bring its
          details to the top.
        </p>
        <h3>
          <ChartPie />
          Long and short accounts
        </h3>
        <p>
          Each ring shows the share of sampled accounts that are long (green L) or short (red S). Small coins
          show the larger share. Select a coin for both percentages and counts.
        </p>
        <p>
          Pings counts each account once per exchange, regardless of position size. A split needs at least
          three accounts observed within five minutes. The age shows the oldest observation. The sample covers
          only part of each market.
        </p>
        <h3>
          <WhaleIcon />
          Whales
        </h3>
        <p>
          Sampled open Phoenix and Hyperliquid positions of $25,000 or more. At most one large long and one
          large short appear per coin. Coverage rotates between markets.
        </p>
        <h3>
          <Newspaper />
          News
        </h3>
        <p>
          Pings labels the most recent CoinGecko stories for each coin. Bullish and bearish describe the
          story. Mixed means the direction is unclear.
        </p>
        <h3>
          <Crosshair />
          Setups
        </h3>
        <p>
          Active strategies show a direction and price levels. A setup can expire. Pings checks it again
          before opening a ticket.
        </p>
        <h3>
          <Megaphone />
          Callouts
        </h3>
        <p>
          The badge counts recent Pump.fun posts about this perp in Tailgate’s sample. Each post links to its
          author’s original callout. Position details come from a separate check of the author’s Hyperliquid
          account and can change after the post.
        </p>
        <p>
          Quotes and signals refresh automatically. New signals can appear as sources finish loading. Refresh
          the ranking to rearrange the map.
        </p>
      </div>
    </Sheet>
  )
}

function PulseList({
  availability,
  coins,
  filter,
  pick,
  focus,
}: {
  availability: (coin: HomeCoin) => string
  coins: HomeCoin[]
  filter: Filter
  pick: (f: Focus) => void
  focus?: Focus
}) {
  return (
    <div className="pulseList scroll">
      {coins.map((c, i) => {
        const signals = satellites(c).filter((s) => filter === 'all' || s.kind === filter)
        return (
          <div key={c.symbol} className="pulseListRow" data-active={focus?.symbol === c.symbol}>
            <button className="pulseListCoin" onClick={() => pick({ symbol: c.symbol })}>
              <small>{String(i + 1).padStart(2, '0')}</small>
              <Token symbol={c.symbol} />
              <b>{c.symbol}</b>
              <span>{price(c.price)}</span>
              <strong data-tone={tone(c.change ?? 0)}>{move(c)}</strong>
              <SampleMeter coin={c} />
            </button>
            <div>
              {signals.length ? (
                signals.map((s) => (
                  <button
                    key={s.kind + ':' + s.label + ':' + s.id}
                    title={s.description}
                    data-tone={signalTone(s.label)}
                    data-kind={s.kind}
                    aria-label={c.symbol + ' ' + label[s.kind] + ', ' + s.label}
                    onClick={() => pick({ symbol: c.symbol, kind: s.kind, id: s.id })}
                  >
                    <KindIcon kind={s.kind} />
                    {s.label}
                  </button>
                ))
              ) : (
                <small>{availability(c)}</small>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function HomePage(props: HomeProps) {
  const { markets, paused, busy, onIntentChange } = props
  const { snapshot, now, problem, retry } = usePulse(paused)
  const [filter, setFilter] = useState<Filter>('all')
  const [chosen, setChosen] = useState<Focus>()
  const [sheet, openSheet] = useState(false)
  const [help, guide] = useState(false)
  const [list, switchList] = useState(false)
  const [still, freeze] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [maximum, maximize] = useState(false)
  const [page, go] = useState(0)
  const [order, arrange] = useState<string[]>([])
  const [resetAfter, reset] = useState<number>()
  const stage = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ w: 0, h: 0, compact: false })
  useLayoutEffect(() => {
    const plot = stage.current!
    const read = () =>
      resize((prev) => {
        const w = plot.clientWidth,
          h = plot.clientHeight,
          compact = window.innerWidth < 1040
        return prev.w === w && prev.h === h && prev.compact === compact ? prev : { w, h, compact }
      })
    read()
    const observer = new ResizeObserver(read)
    observer.observe(plot)
    window.addEventListener('resize', read)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', read)
    }
  }, [])
  const floating = size.compact || maximum
  useEffect(() => {
    if (!floating || paused) openSheet(false)
    if (paused) guide(false)
  }, [floating, paused])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sheet && !help && !paused) maximize(false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [sheet, help, paused])

  const current = freshPulse(snapshot, now)
  const fallback = (problem || !!snapshot) && !current.length
  const quotes = fallback
    ? freshPulse(
        {
          updated: now,
          partial: [],
          coins: markets
            .filter((m) => currentSpot(m, now))
            .map((m) => ({
              symbol: m.symbol,
              price: m.price,
              change: m.change,
              volume: m.volume,
              expiresAt: Math.min(m.updated + 360000, (m.fetchedAt ?? now) + 150000),
              whales: [],
              setups: [],
              news: [],
            })),
        },
        now,
      ).sort((a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0))
    : current
  const partial = fallback ? [...kinds] : (snapshot?.partial ?? [])
  const keys = quotes.map((c) => c.symbol)
  const sorted = !!snapshot && resetAfter !== undefined && snapshot.updated > resetAfter
  const displayed = sorted ? keys : stableOrder(order, keys)
  // Freeze map slots for the visit. A deliberate re-rank always uses the
  // latest data, and an expired quote can never remain on the map.
  const keyOrder = displayed.join(',')
  useLayoutEffect(() => {
    arrange((prev) => (prev.join(',') === keyOrder ? prev : keyOrder ? keyOrder.split(',') : []))
    if (sorted) reset(undefined)
  }, [keyOrder, sorted])
  const slots = displayed.map((s) => quotes.find((c) => c.symbol === s))
  const coins = slots.filter((coin) => coin !== undefined)
  const perPage = size.w >= 710 && size.h >= 420 ? 10 : 5
  // Page and list counts include live quotes only. The map keeps each slot's
  // original index even when its neighbor expires.
  const groups = []
  for (let i = 0; i < slots.length; i += perPage) {
    const group = slots.slice(i, i + perPage)
    if (group.some(Boolean)) groups.push(group)
  }
  const pages = Math.max(1, groups.length)
  const selectedIndex = coins.findIndex((c) => c.symbol === chosen?.symbol)
  const activePage =
    selectedIndex < 0
      ? Math.min(page, pages - 1)
      : groups.findIndex((group) => group.includes(coins[selectedIndex]))
  const visible = groups[activePage] ?? []
  const lead = visible.find((coin) => coin !== undefined)
  const first = lead ? coins.indexOf(lead) : 0
  const active = selectedIndex < 0 ? lead : coins[selectedIndex]
  const selected = selectedIndex < 0 ? undefined : chosen
  const focus = active && {
    symbol: active.symbol,
    kind: filter === 'all' ? selected?.kind : filter,
    id: selected?.id,
  }
  useLayoutEffect(() => {
    if (page >= pages) go(pages - 1)
    if (chosen && selectedIndex < 0) {
      openSheet(false)
      setChosen(undefined)
      onIntentChange?.()
    }
  }, [chosen, selectedIndex, onIntentChange, page, pages])
  const layout = useMemo(
    () => (size.w && size.h ? bubbleLayout(size.w, size.h, perPage) : []),
    [size.w, size.h, perPage],
  )
  const lastIntent = useRef<string>('')
  const binding = active ? JSON.stringify([active.symbol, active.setups]) : ''
  useLayoutEffect(() => {
    if (lastIntent.current !== binding) onIntentChange?.()
    lastIntent.current = binding
  }, [binding, onIntentChange])
  const pick = (target: Focus) => {
    if (paused || busy) return
    onIntentChange?.()
    setChosen(target)
    if (floating) openSheet(true)
  }
  const flip = (offset: number) => {
    const next = (activePage + pages + offset) % pages
    go(next)
    setChosen(undefined)
    openSheet(false)
    onIntentChange?.()
  }
  const rank = () => {
    reset(snapshot?.updated ?? 0)
    arrange(keys)
    go(0)
    setChosen(undefined)
    retry()
    onIntentChange?.()
  }
  const dismissDetail = () => {
    onIntentChange?.()
    openSheet(false)
  }
  const detail = active && focus && (
    <Detail
      key={active.symbol}
      coin={active}
      now={now}
      market={markets.find((m) => m.symbol === active.symbol)}
      focus={focus}
      actions={props}
      partial={active.partial ?? partial}
      dismiss={floating ? dismissDetail : undefined}
    />
  )
  const checking = !current.some(hasSignals) && current.some((coin) => pendingSignals(coin, partial))
  const readyState = checking ? (size.w < 360 ? 'Checking' : 'Checking signals') : 'Live'
  const status = problem ? 'Refresh delayed' : fallback ? 'Quotes only' : snapshot ? readyState : 'Syncing'
  const legends = {
    all: coins.some((c) => c.split) ? (
      <>
        <span className="pulseLegendChange">24h move &amp; volume · </span>
        Sampled{' '}
        <span className="pulseLegendShare">
          <span data-tone="gain">Long</span> / <span data-tone="loss">Short</span>
        </span>
      </>
    ) : (
      '24h move & volume'
    ),
    whales: 'Sampled positions · $25k+',
    news: 'News sentiment · 24h',
    setups: 'Active setups',
    callouts: !snapshot
      ? 'Checking posts'
      : !coins.some((c) => c.callouts)
        ? 'Callouts unavailable'
        : coins.some((c) => c.callouts?.length)
          ? 'Pump.fun posts'
          : 'No recent posts',
  }
  return (
    <main
      className={
        'pulseHome' + (maximum ? ' maximized' : '') + (still ? ' still' : '') + (paused ? ' suspended' : '')
      }
    >
      <div className="pulseMap">
        <div className="pulseBar">
          <div className="pulseTitle">
            <h1>Market pulse</h1>
            <button
              className="pulseIcon"
              title="How to read the map"
              aria-label="How to read the map"
              disabled={busy}
              onClick={() => guide(true)}
            >
              <CircleHelp />
            </button>
            <span
              className="pulseState"
              data-live={status === 'Live'}
              title={snapshot ? 'Last checked ' + new Date(snapshot.updated).toLocaleTimeString() : undefined}
            >
              <i />
              {status}
            </span>
          </div>
          <div className="pulseFilters" role="group" aria-label="Show signals">
            {(['all', ...kinds] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-label={label[f]}
                aria-pressed={filter === f}
                disabled={busy}
                onClick={() => {
                  setFilter(f)
                  setChosen(active ? { symbol: active.symbol, kind: f === 'all' ? undefined : f } : undefined)
                  onIntentChange?.()
                }}
              >
                {f !== 'all' && <KindIcon kind={f} />}
                {f === 'all' ? (
                  <span>
                    All<span className="pulseFullLabel"> signals</span>
                  </span>
                ) : (
                  label[f]
                )}
              </button>
            ))}
          </div>
          <button
            className="pulseViewToggle pulseIcon"
            type="button"
            aria-label={list ? 'Bubble view' : 'List view'}
            title={list ? 'Bubble view' : 'List view'}
            onClick={() => switchList(!list)}
          >
            {list ? <Orbit /> : <List />}
          </button>
        </div>
        <div
          ref={stage}
          className="pulseStage"
          role="region"
          aria-label="Crypto market map"
          inert={busy || paused}
        >
          {!coins.length ? (
            <div className="pulseWaiting" role="status">
              <Orbit />
              {fallback ? (
                <>
                  <b>Market data unavailable</b>
                  <button className="secondary" onClick={retry}>
                    Try again
                  </button>
                </>
              ) : (
                <b>Loading markets…</b>
              )}
            </div>
          ) : list ? (
            <PulseList
              availability={(c) =>
                fallback ? 'Signals unavailable' : emptySignals(filter, c.partial ?? partial, c)
              }
              coins={coins}
              filter={filter}
              focus={focus}
              pick={pick}
            />
          ) : (
            visible.map(
              (c, i) =>
                c &&
                layout[i] && (
                  <ClusterView
                    key={c.symbol}
                    coin={c}
                    slot={layout[i]}
                    index={i}
                    filter={filter}
                    focus={focus}
                    onPick={pick}
                  />
                ),
            )
          )}
        </div>
        <div className="pulseTools">
          {list ? (
            <span className="pulseCount">{coins.length} coins</span>
          ) : (
            <div className="pulsePager">
              <button
                type="button"
                disabled={busy || pages < 2}
                onClick={() => flip(-1)}
                aria-label="Previous coins"
              >
                <ChevronLeft />
              </button>
              <span aria-live="polite">
                {coins.length ? first + 1 : 0}–{first + visible.filter(Boolean).length} <small>of</small>{' '}
                {coins.length}
              </span>
              <button
                type="button"
                disabled={busy || pages < 2}
                onClick={() => flip(1)}
                aria-label="Next coins"
              >
                <ChevronRight />
              </button>
            </div>
          )}
          <span className="pulseLegend">
            {fallback ? '24h moves · signals unavailable' : legends[filter]}
          </span>
          <div className="pulseControls">
            <button
              type="button"
              title="Refresh ranking"
              aria-label="Refresh ranking"
              onClick={rank}
              disabled={busy}
            >
              <RotateCw />
            </button>
            {!list && (
              <button
                type="button"
                title={still ? 'Resume motion' : 'Pause motion'}
                aria-label={still ? 'Resume motion' : 'Pause motion'}
                onClick={() => freeze(!still)}
              >
                {still ? <Play /> : <Pause />}
              </button>
            )}
            {!size.compact && (
              <button
                type="button"
                title={maximum ? 'Show details panel' : 'Expand map'}
                aria-label={maximum ? 'Show details panel' : 'Expand map'}
                disabled={busy}
                onClick={() => maximize(!maximum)}
              >
                {maximum ? <Minimize2 /> : <Maximize2 />}
              </button>
            )}
          </div>
        </div>
      </div>
      {!floating && (
        <aside className="pulseRail" aria-label="Market details">
          {detail ?? <div className="pulsePlaceholder">Select a coin for details</div>}
        </aside>
      )}
      {floating && sheet && selectedIndex >= 0 && detail && (
        <Sheet name={active.symbol + ' market details'} close={dismissDetail}>
          {detail}
        </Sheet>
      )}
      {help && <Guide close={() => guide(false)} />}
    </main>
  )
}
