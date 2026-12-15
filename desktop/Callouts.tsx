import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  ChartCandlestick,
  ChevronDown,
  Coins,
  LoaderCircle,
  Megaphone,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { Token } from './Art'
import { CalloutAvatar, CalloutFacts } from './CalloutFacts'
import { age, short, stamp } from './model'
import { usePublicFeed } from './News'
import {
  calloutMarkets,
  filterCallouts,
  readCallouts,
  validCallout,
  type Callout,
  type CalloutScope,
} from './callouts.ts'

type Props = {
  scope: CalloutScope
  changeScope: (next: CalloutScope) => void
  visit: (symbol: string) => void
}

function Post({ post, visit, now }: { post: Callout; visit: Props['visit']; now: number }) {
  const { symbol, author, ticker, asset, at, mint, network } = post
  return (
    <article className="calloutRow" data-asset={asset}>
      <div className="calloutByline">
        <CalloutAvatar post={post} />
        <bdi title={author}>{author}</bdi>
        <time title={stamp(at)} dateTime={new Date(at).toISOString()}>
          {age(at)}
        </time>
      </div>
      <div className="calloutInstrument">
        {symbol ? <Token symbol={symbol} /> : <Coins />}
        <bdi>{ticker}</bdi>
        {asset === 'perp' ? <span>Perp</span> : <span>{network}</span>}
      </div>
      {asset === 'token' && (
        <span className="calloutMint" title={mint}>
          {short(mint)}
        </span>
      )}
      <p dir="auto">{post.text}</p>
      <CalloutFacts post={post} now={now} />
      <div className="calloutLinks">
        <a
          href={post.url}
          target="_blank"
          rel="noreferrer"
          aria-label={'Original post by ' + author + ' on Pump.fun'}
        >
          Pump.fun <ArrowUpRight />
        </a>
        {symbol && (
          <button onClick={() => visit(symbol)} aria-label={'Open ' + symbol + ' market'}>
            <ChartCandlestick /> {symbol} market
          </button>
        )}
      </div>
    </article>
  )
}

function ActiveMarkets({
  items,
  selected,
  filter,
}: {
  items: Callout[]
  selected: string
  filter: (symbol: string) => void
}) {
  const counts = new Map<string, number>()
  for (const { symbol } of items) {
    if (symbol) counts.set(symbol, (counts.get(symbol) || 0) + 1)
  }
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8)
  if (!top.length) return null
  return (
    <aside className="calloutRank" aria-label="Most discussed markets">
      <h2>Most discussed</h2>
      <small>Posts about Pings markets in this sample</small>
      <div className="calloutRankList">
        {top.map(([symbol, count]) => (
          <button
            key={symbol}
            aria-label={'Filter ' + symbol + ' callouts'}
            aria-description={count + (count === 1 ? ' post' : ' posts')}
            aria-pressed={selected === symbol}
            onClick={() => filter(selected === symbol ? '' : symbol)}
          >
            <Token symbol={symbol} />
            <b>{symbol}</b>
            <span>
              <i style={{ width: (100 * count) / top[0][1] + '%' }} />
            </span>
            <strong>{count}</strong>
          </button>
        ))}
      </div>
    </aside>
  )
}

export function CalloutsPage({ scope, changeScope, visit }: Props) {
  const { data, failed, loading, refresh } = usePublicFeed('callouts', readCallouts, true, 30000)
  const { symbol, mode } = scope
  const [query, search] = useState('')
  const now = Date.now()
  const current = data && data.expiresAt > now ? data : undefined
  const items = current?.items.filter((row) => validCallout(row, now)) ?? []
  const filtered = filterCallouts(items, scope, query)
  // Warm account data can arrive before the next 30s post refresh. Coalesce
  // pending lookups into one public request regardless of the number of posts.
  const checkAccounts = useEffectEvent(refresh)
  const checking = filtered.some((p) => p.position?.status === 'checking')
  useEffect(() => {
    if (!checking || loading) return
    const timer = setTimeout(() => checkAccounts(), 5000)
    return () => clearTimeout(timer)
  }, [checking, loading, current])
  const viewport = useRef<HTMLElement>(null)
  // Hold only visible IDs while reading. Removed or expired posts never survive a refresh.
  const [reading, hold] = useState<Set<string>>()
  const newer = reading
    ? Math.max(
        0,
        filtered.findIndex((post) => reading.has(post.id)),
      )
    : 0
  useLayoutEffect(() => {
    viewport.current?.scrollTo({ top: 0 })
    hold(undefined)
  }, [scope, query])
  function onScroll() {
    if (!viewport.current || viewport.current.scrollTop <= 0) hold(undefined)
    else if (!reading) hold(new Set(filtered.map((post) => post.id)))
  }
  const market = (symbol: string) => {
    search('')
    changeScope({ mode: 'markets', symbol })
  }
  const checkAge = current && age(current.updated)
  return (
    <main ref={viewport} onScroll={onScroll} className="calloutsPage scroll">
      <div className="calloutsWrap">
        {newer > 0 && (
          <div className="calloutNew">
            <button className="primary" onClick={() => viewport.current?.scrollTo({ top: 0 })}>
              <ArrowUp /> {newer} new {newer === 1 ? 'post' : 'posts'}
            </button>
          </div>
        )}
        <div className="calloutTop">
          <h1>Callouts</h1>
          <div className="feedCheck">
            {current && (
              <small title={stamp(current.updated)}>
                {checkAge === 'now' ? 'Just checked' : 'Checked ' + checkAge + ' ago'}
              </small>
            )}
            <button className="icon" aria-label="Refresh callouts" onClick={refresh} disabled={loading}>
              <RefreshCw className={loading ? 'spinning' : undefined} />
            </button>
          </div>
        </div>
        <p className="calloutIntro">
          Unverified Pump.fun posts via{' '}
          <a href="https://tailgate.run/" target="_blank" rel="noreferrer">
            Tailgate <ArrowUpRight />
          </a>{' '}
          · Current Hyperliquid positions may differ from the original calls.
        </p>
        <div className="calloutTools">
          <div className="calloutTabs" role="group" aria-label="Callout coverage">
            <button
              aria-pressed={mode === 'markets'}
              onClick={() => changeScope({ ...scope, symbol: '', mode: 'markets' })}
            >
              Tracked markets
            </button>
            <button
              aria-pressed={mode === 'all'}
              onClick={() => changeScope({ ...scope, symbol: '', mode: 'all' })}
            >
              All posts
            </button>
          </div>
          <label className="calloutSelect">
            {symbol && <Token symbol={symbol} />}
            {symbol || 'Market'} <ChevronDown />
            <select
              aria-label="Choose callout market"
              value={symbol}
              onChange={(e) => market(e.target.value)}
            >
              <option value="">All tracked markets</option>
              {calloutMarkets.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <div className="calloutSearch">
            <Search />
            <input
              maxLength={96}
              aria-label="Search callouts"
              placeholder="Search posts, people or tickers"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {query && (
              <button aria-label="Clear callout search" onClick={() => search('')}>
                <X />
              </button>
            )}
          </div>
        </div>
        <div className="calloutDesk">
          <ActiveMarkets items={items} selected={symbol} filter={market} />
          <section className="calloutFeed" aria-label="Pump.fun posts">
            {!current && loading && !failed ? (
              <div role="status" className="calloutEmpty">
                <LoaderCircle className="spinning" /> Checking callouts…
              </div>
            ) : !current ? (
              <div role="alert" className="calloutEmpty">
                <Megaphone />
                <b>Pump.fun callouts are temporarily unavailable.</b>
                <button className="secondary" onClick={refresh} disabled={loading}>
                  Retry
                </button>
              </div>
            ) : !filtered.length ? (
              <div role="status" className="calloutEmpty">
                <Megaphone />
                <b>
                  {query
                    ? 'No matching posts.'
                    : symbol
                      ? 'No recent ' + symbol + ' callouts.'
                      : mode === 'markets'
                        ? 'No recent posts for tracked markets.'
                        : 'No recent Pump.fun posts.'}
                </b>
                {(mode === 'markets' || query) && (
                  <button
                    className="secondary"
                    onClick={() => {
                      search('')
                      changeScope({ mode: 'all', symbol: '' })
                    }}
                  >
                    Show all posts
                  </button>
                )}
              </div>
            ) : (
              filtered.slice(newer).map((post) => <Post key={post.id} post={post} now={now} visit={visit} />)
            )}
          </section>
        </div>
      </div>
    </main>
  )
}
