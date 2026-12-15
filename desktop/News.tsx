import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  LoaderCircle,
  MessagesSquare,
  Newspaper,
  RefreshCw,
  Sparkles,
  TriangleAlert,
} from 'lucide-react'
import { Token, tone } from './Art'
import { nextCalloutDeadline, type CalloutFeed } from './callouts.ts'
import { currentSpot } from './copy'
import { categoryOf } from './markets'
import { age, levelPrice, percent, price, save, stamp, storage, type Market, type Scan } from './model'
import { NewsCard, StoryTools, type NewsActions, type NewsLayout } from './NewsCard'
import { readScan, scanReady, storyCards, type StoryFilter } from './newsCards'
import {
  calendarLifetime,
  calendarRows,
  eventKinds,
  isCached,
  nearEvent,
  nextCalendarDeadline,
  nextEvent,
  readCalendar,
  readNews,
  savedStories,
  secureLink,
  type CalendarFeed,
  type NewsFeed,
  type Story,
} from './newsFeed'

const utc = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', day: 'numeric', month: 'short' })
const month = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' })

// Public context runs independently of authenticated data. A failed request never invalidates a ticket.
export function usePublicFeed<T extends CalendarFeed | Scan | CalloutFeed>(
  path: string,
  read: (value: T) => T,
  active = true,
  interval = 60000,
) {
  const [snapshot, set] = useState<{ path: string; data?: T }>()
  const [loading, pending] = useState(true)
  const [version, retry] = useState(0)
  const [clock, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const scope = new AbortController()
    let busy = false,
      started = 0
    async function load() {
      if (busy || document.hidden || (path === 'opportunities' && Date.now() - started < interval)) return
      started = Date.now()
      busy = true
      pending(true)
      try {
        if (!navigator.onLine) throw Error()
        const response = await fetch('/api/' + path, {
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.any([scope.signal, AbortSignal.timeout(15000)]),
        })
        if (!response.ok) throw Error()
        const data = read(await response.json())
        if (!scope.signal.aborted && navigator.onLine) set({ path, data })
      } catch {
        if (!scope.signal.aborted) set({ path })
      } finally {
        busy = false
        if (!scope.signal.aborted) pending(false)
      }
    }
    void load()
    const timer = setInterval(load, interval)
    const offline = () => set({ path })
    document.addEventListener('visibilitychange', load)
    window.addEventListener('online', load)
    window.addEventListener('offline', offline)
    return () => {
      scope.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
      window.removeEventListener('online', load)
      window.removeEventListener('offline', offline)
    }
  }, [path, read, version, active, interval])
  const current = active && snapshot?.path === path ? snapshot : undefined
  const data = current?.data
  // Re-arm after each source deadline, including when a timer fires a little early.
  const deadline =
    data &&
    ('cached' in data
      ? nextCalendarDeadline(data, Date.now())
      : 'expiresAt' in data && nextCalloutDeadline(data, Date.now()))
  useEffect(() => {
    if (!deadline) return
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, deadline - Date.now()))
    return () => clearTimeout(timer)
  }, [deadline, clock])
  return {
    data,
    loading: loading || !current,
    failed: !!current && !data,
    refresh: () => retry((v) => v + 1),
  }
}

function Source({ event }: { event: Story }) {
  const link = event.source === 'Data: PatternPlus' ? 'https://pattern.plus' : secureLink(event.url)
  return link ? (
    <a className="eventSource" href={link} target="_blank" rel="noreferrer">
      {event.source} <ArrowUpRight />
    </a>
  ) : (
    <span>{event.source}</span>
  )
}

const CalendarContext = createContext<CalendarFeed | undefined>(undefined)

// All markets, including copy and idea reviews, share exactly one calendar request per refresh.
export function EventCalendar({ active, children }: { active: boolean; children: ReactNode }) {
  const { data } = usePublicFeed('events', readCalendar, active)
  const age = data?.updated ? Date.now() - data.updated : Infinity
  const current = active && data && age >= -5000 && age < calendarLifetime && navigator.onLine
  return (
    <CalendarContext.Provider value={current ? { ...data } : undefined}>{children}</CalendarContext.Provider>
  )
}

export function EventStrip({ symbol, open }: { symbol: string; open?: () => void }) {
  const feed = useContext(CalendarContext)
  const now = Date.now()
  const item = nextEvent(feed, symbol, now)
  const label = 'View ' + symbol + ' news'
  if (!item)
    return open ? (
      <button className="marketNews" aria-label={label} onClick={open}>
        <Newspaper />
        {symbol} news and events <ArrowRight />
      </button>
    ) : (
      <div className="reviewCalendar">
        <CalendarDays />
        {feed &&
        !feed.unavailable.length &&
        !feed.cached.length &&
        !feed.items.some((row) => isCached(row, feed, now))
          ? 'No listed ' + symbol + ' events in the next 7 days'
          : 'Event coverage limited'}
      </div>
    )
  const title = item.kind === 'supply' ? symbol + ' projected supply change' : item.title
  const heading = (
    <>
      <TriangleAlert />
      <strong>{title}</strong>
      {open && <ArrowRight />}
    </>
  )
  return (
    <div className={open ? 'marketNews eventStrip' : 'eventStrip'} data-kind={item.kind}>
      {open ? (
        <button
          aria-label={label}
          aria-description={title + ', ' + utc.format(item.at) + ' UTC. ' + item.source}
          onClick={open}
        >
          {heading}
        </button>
      ) : (
        <span>{heading}</span>
      )}
      <span>
        <time dateTime={new Date(item.at).toISOString().slice(0, 10)}>{utc.format(item.at)} UTC</time>
        <Source event={item} />
      </span>
    </div>
  )
}

type MarketLinks = {
  markets: Market[]
  stale: boolean
  visit: (symbol: string) => void
}

function Quotes({ symbols, links }: { symbols: string[]; links: MarketLinks }) {
  const matches = links.markets.filter((m) => symbols.includes(m.symbol))
  if (!matches.length) return null
  return (
    <div className="newsQuotes">
      {matches.map((m) => {
        const ready = !links.stale && currentSpot(m)
        const basis = categoryOf(m) === 'Crypto' ? 'Spot' : 'Tokenized reference'
        const quote = ready ? price(m.price) : 'Cached'
        const change = ready && m.change != null && Number.isFinite(m.change) ? m.change : null
        return (
          <button
            key={m.symbol}
            className="newsQuote"
            aria-label={'Open ' + m.symbol + ' chart'}
            aria-description={
              ready
                ? basis + ' ' + quote + ', 24h change ' + (change === null ? 'unavailable' : percent(change))
                : 'Cached quote. Current price unavailable.'
            }
            title={m.name + ' · ' + basis + ' · 24h change'}
            onClick={() => links.visit(m.symbol)}
          >
            <Token symbol={m.symbol} />
            <strong>{m.symbol}</strong>
            {quote}
            {change !== null && <span data-tone={tone(change)}>{percent(change)}</span>}
            <ArrowRight />
          </button>
        )
      })}
    </div>
  )
}

function Published({ at }: { at: number }) {
  const when = age(at)
  return (
    <time dateTime={new Date(at).toISOString()} title={stamp(at)}>
      {when === 'now' ? 'Just now' : when + ' ago'}
    </time>
  )
}

function Headline({ item }: { item: Story }) {
  const link = secureLink(item.url)
  return (
    <h3>
      {link ? (
        <a target="_blank" rel="noreferrer" href={link}>
          {item.title} <ArrowUpRight />
        </a>
      ) : (
        item.title
      )}
    </h3>
  )
}

type StoryProps = {
  layout: NewsLayout
  links: MarketLinks
  scope: string
  feed: NewsFeed
  extra?: NewsFeed
  scan?: Scan
  loading: boolean
  actions: NewsActions
  filter: StoryFilter
  amount: number
  selection: Record<string, string>
  select: (id: string, symbol: string) => void
}

function Stories({
  layout,
  feed,
  scope,
  links,
  actions,
  scan,
  extra,
  loading,
  filter,
  amount,
  selection,
  select,
}: StoryProps) {
  const [saved, setSaved] = useState(() => savedStories(storage<Story[]>('savedNews', [])))
  const [confirmed, setConfirmed] = useState<Record<string, string>>({})
  const [clock, tick] = useState(0)
  const now = Date.now()
  const { cards, deadline } = storyCards(
    { feed, scope, saved, selection, filter, extra, scan, ...links },
    now,
  )

  // Remove time-sensitive actions even between feed refreshes.
  useEffect(() => {
    if (!Number.isFinite(deadline)) return
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, deadline - Date.now()))
    return () => clearTimeout(timer)
  }, [deadline, clock])

  function bookmark(item: Story, marked: boolean) {
    const next = marked ? saved.filter((s) => s.id !== item.id) : [item, ...saved]
    try {
      save('savedNews', next)
      setSaved(next)
      actions.notify(marked ? 'Removed from Saved' : 'Saved on this device')
    } catch {
      actions.notify('Could not update saved stories on this device.')
    }
  }

  return (
    <section className="newsStories" aria-label="Market stories" data-layout={layout}>
      {!cards.length && (
        <div className="newsEmpty">
          {filter === 'Trade-ready' && loading ? (
            <>
              <LoaderCircle className="spinning" /> Finding matching setups…
            </>
          ) : (
            <>
              <Newspaper />
              {filter === 'Trade-ready' ? (
                <>
                  <b>{scanReady(scan, now) ? 'No matching setups right now' : 'Setup scan unavailable'}</b>
                  <small>
                    Trade-ready stories need a fresh quote and an active signal in the same direction.
                  </small>
                </>
              ) : filter === 'Saved' ? (
                <>
                  <b>{scope ? 'No saved stories for ' + scope : 'No saved stories yet'}</b>
                  <small>Use the bookmark on a story to save it on this device.</small>
                </>
              ) : (
                <>
                  <b>{scope ? 'No matching stories for ' + scope : 'No matching stories'}</b>
                  <small>
                    {scope ? 'Select All markets for the wider feed.' : 'Check back for more coverage.'}
                  </small>
                </>
              )}
              {scope && <Quotes symbols={[scope]} links={links} />}
            </>
          )}
        </div>
      )}
      {cards.map((card) => {
        const { item, cached } = card
        const marked = saved.some((s) => s.id === item.id)
        return (
          <NewsCard
            key={filter + ':' + item.id}
            card={card}
            scope={scope}
            actions={actions}
            amount={amount}
            saved={marked}
            bookmark={() => bookmark(item, marked)}
            choose={(value) => select(item.id, value)}
            visit={links.visit}
            confirmed={confirmed}
            confirm={(key, user) => setConfirmed((old) => ({ ...old, [key]: user }))}
          >
            <div className="newsMeta">
              {item.kind === 'insight' ? (
                <span className="aiLabel">
                  <Sparkles />
                  {item.source} · Summary
                </span>
              ) : (
                <b>{item.source}</b>
              )}
              <Published at={item.at} />
              {cached && <span className="newsTag">Cached</span>}
              {item.labels.map((label) => (
                <span key={label} className="newsTag">
                  {label}
                </span>
              ))}
            </div>
            <Headline item={item} />
            {item.detail && <p>{item.detail}</p>}
          </NewsCard>
        )
      })}
    </section>
  )
}

function Calendar({ feed, scope, links }: { feed: NewsFeed; scope: string; links: MarketLinks }) {
  const [showAll, expand] = useState(false)
  const [kind, filter] = useState('')
  const now = Date.now()
  const rows = calendarRows(feed, scope, kind, now)
  return (
    <section className="newsCalendar" aria-label="Event calendar">
      <div className="calendarHead">
        <h2>
          <CalendarDays /> Calendar <small>UTC</small>
        </h2>
        <div className="newsSelect">
          {eventKinds[kind as keyof typeof eventKinds] ?? 'All events'} <ChevronDown />
          <select
            value={kind}
            aria-label="Event type"
            onChange={(e) => {
              filter(e.target.value)
              expand(false)
            }}
          >
            <option value="">All events</option>
            {Object.entries(eventKinds).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {!rows.length && <small className="noEvents">No upcoming dates listed for this selection.</small>}
      <div className={showAll ? 'allEvents' : 'firstEvents'}>
        {rows.slice(0, showAll ? undefined : 4).map((item) => {
          const day = new Date(item.at)
          const status =
            item.kind === 'supply' ? ['Projected'] : item.labels.length ? item.labels : [item.kind]
          return (
            <article
              key={item.id}
              className="newsEvent"
              data-kind={item.kind}
              data-soon={nearEvent(item, feed, now)}
            >
              <time dateTime={day.toISOString().slice(0, 10)}>
                {month.format(item.at)}
                <b>{day.getUTCDate()}</b>
                {day.getUTCFullYear() !== new Date(now).getUTCFullYear() && day.getUTCFullYear()}
              </time>
              <div>
                <div className="newsMeta">
                  {status.map((label) => (
                    <span className="newsTag" key={label}>
                      {label}
                    </span>
                  ))}
                  {isCached(item, feed, now) && <span className="newsTag">Cached</span>}
                  <Source event={item} />
                </div>
                <Headline item={item} />
                {item.detail && <p>{item.detail}</p>}
                <Quotes symbols={item.symbols} links={links} />
              </div>
            </article>
          )
        })}
      </div>
      {rows.length > 1 && (
        <button
          className={'expandEvents' + (rows.length <= 4 ? ' compactOnly' : '')}
          onClick={() => expand(!showAll)}
          aria-expanded={showAll}
        >
          {showAll ? 'Show fewer events' : 'See all ' + rows.length + ' events'}
          <ChevronDown />
        </button>
      )}
    </section>
  )
}

function Calls({
  feed,
  scope,
  callouts,
}: {
  feed?: NewsFeed
  scope: string
  callouts: (symbol?: string) => void
}) {
  const calls = feed?.pumpStatus === 'ready' ? feed.calls.filter((c) => !scope || c.symbol === scope) : []
  return (
    <section className="newsCalls" aria-label="Perps callouts">
      <h2>
        <MessagesSquare /> Perps callouts
      </h2>
      <small>
        {calls.length
          ? 'Public posts on Pump.fun. Positions are unverified.'
          : feed?.pumpStatus === 'ready'
            ? 'No recent Pump.fun posts for this selection.'
            : feed?.pumpStatus === 'unavailable'
              ? 'Pump.fun posts are temporarily unavailable.'
              : 'See what people are posting on Pump.fun.'}
      </small>
      {calls.map((call) => (
        <article key={call.id}>
          <div className="newsMeta">
            <b>
              {call.symbol} <span className={'side ' + call.side}>{call.side}</span>
            </b>
            {call.author} <Published at={call.at} />
          </div>
          {call.entry !== null && <small>Estimated entry {levelPrice(call.entry)}</small>}
          {call.text && <p>{call.text}</p>}
        </article>
      ))}
      <button className="secondary newsCallouts" onClick={() => callouts(scope)}>
        {scope ? 'View ' + scope + ' callouts' : 'View callouts'} <ArrowRight />
      </button>
      <div className="perpsLinks">
        <a href="https://pump.fun/" target="_blank" rel="noreferrer">
          {calls.length ? 'Open Pump.fun' : 'Pump.fun'} <ArrowUpRight />
        </a>
        <a href="https://fomo.family/" target="_blank" rel="noreferrer">
          FOMO <ArrowUpRight />
        </a>
      </div>
    </section>
  )
}

export type NewsScope = { market: string; focused: boolean }
type Props = MarketLinks & {
  scope: NewsScope
  changeScope: (scope: NewsScope) => void
  callouts: (symbol?: string) => void
  actions: NewsActions
}

export function NewsPage({ scope: { market, focused }, changeScope, actions, callouts, ...links }: Props) {
  const scope = focused ? market : ''
  const [layout, setLayout] = useState<NewsLayout>(() =>
    storage<unknown>('newsLayout', null) === 'grid' ? 'grid' : 'list',
  )
  const [filter, choose] = useState<StoryFilter>('Latest')
  const [amount, setAmount] = useState(10)
  // Keep the user's global choices across reloads of the scoped feed.
  const [selection, select] = useState<Record<string, string>>({})
  const {
    data,
    loading,
    failed,
    refresh: refreshNews,
  } = usePublicFeed('news' + (scope ? '?symbol=' + encodeURIComponent(scope) : ''), readNews)
  const scan = usePublicFeed('opportunities', readScan, true, 30000)
  const additional = !scope && filter === 'Trade-ready'
  const extra = usePublicFeed('news?setups=1', readNews, additional)
  function changeLayout(next: NewsLayout) {
    setLayout(next)
    try {
      save('newsLayout', next)
    } catch {
      // The switch still works when browser storage is blocked.
    }
  }
  function refresh() {
    refreshNews()
    scan.refresh()
    if (additional) extra.refresh()
  }
  const checked = data?.updated && age(data.updated)
  return (
    <main className="newsPage scroll">
      <div className="newsWrap">
        <div className="newsTop">
          <h1>
            <span>Market </span>news
          </h1>
          <div className="pills coverage" role="group" aria-label="News coverage">
            <button aria-pressed={!focused} onClick={() => changeScope({ market, focused: false })}>
              All markets
            </button>
            <button aria-pressed={focused} onClick={() => changeScope({ market, focused: true })}>
              <Token symbol={market} /> {market}
            </button>
            {!!links.markets.length && (
              <div className="newsSelect">
                <ChevronDown />
                <select
                  aria-label="Choose news market"
                  value={market}
                  onChange={(e) => changeScope({ market: e.target.value, focused: true })}
                >
                  {!links.markets.some((m) => m.symbol === market) && <option>{market}</option>}
                  {links.markets.map((m) => (
                    <option key={m.symbol} value={m.symbol}>
                      {m.symbol} · {m.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div className="feedCheck">
            {!!checked && (
              <small title={stamp(data.updated)}>
                {checked === 'now' ? 'Just checked' : 'Checked ' + checked + ' ago'}
              </small>
            )}
            <button className="icon" aria-label="Refresh news" onClick={refresh} disabled={loading}>
              <RefreshCw className={loading ? 'spinning' : undefined} />
            </button>
          </div>
        </div>
        {data && (!!data.unavailable.length || !!data.cached.length) && (
          <div role="status" className="coverageNote">
            {!!data.cached.length && <span>Cached · {data.cached.join(', ')}</span>}
            {!!data.unavailable.length && <span>Unavailable · {data.unavailable.join(', ')}</span>}
          </div>
        )}
        {data && (
          <StoryTools
            filter={filter}
            choose={choose}
            amount={amount}
            setAmount={setAmount}
            layout={layout}
            changeLayout={changeLayout}
          />
        )}
        {data && filter === 'Trade-ready' && (extra.failed || scan.failed) && (
          <div className="coverageNote" role="status">
            {scan.failed
              ? 'Setup scan unavailable. Refresh to retry.'
              : 'Additional market coverage unavailable. Showing matches from the latest feed.'}
          </div>
        )}
        <div className="newsDesk">
          {data ? (
            <Stories
              layout={layout}
              feed={data}
              scope={scope}
              links={links}
              actions={actions}
              amount={amount}
              selection={selection}
              select={(id, value) => select((old) => ({ ...old, [id]: value }))}
              filter={filter}
              scan={scan.data}
              extra={extra.data}
              loading={scan.loading || (additional && extra.loading)}
            />
          ) : failed ? (
            <div className="newsEmpty" role="alert">
              <Newspaper />
              <b>News and events are unavailable.</b>
              <button className="secondary" disabled={loading} onClick={refresh}>
                Retry
              </button>
            </div>
          ) : (
            <div className="spinner" role="status">
              <LoaderCircle className="spinning" /> Checking news and events…
            </div>
          )}
          <div className="newsSide">
            {data && <Calendar feed={data} scope={scope} links={links} />}
            <Calls feed={data} scope={scope} callouts={callouts} />
          </div>
        </div>
      </div>
    </main>
  )
}
