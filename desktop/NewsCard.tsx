import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Bell,
  BellRing,
  Bookmark,
  Check,
  ChevronDown,
  Layers,
  LayoutGrid,
  List,
  Minus,
  Newspaper,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react'
import { Token, tone } from './Art'
import { levelPrice, percent, price, type Market, type Setup } from './model'
import { PerpReview } from './PerpReview'
import { categoryOf, liveRestriction } from './markets'
import { newsOrder, paperSizes, storyFilters, type StoryCard, type StoryFilter } from './newsCards'

export type NewsActions = {
  viewer?: string
  watching: string[]
  busy: boolean
  review: (
    symbol: string,
    setup: string,
    signal: string,
    current: () => boolean,
    livePlan: Setup | undefined,
    initialUsd: number,
  ) => void
  submit: (path: 'paper' | 'watch', body: object, current: () => boolean, done: (id: string) => void) => void
  positions: () => void
  notify: (message: string) => void
}

export type NewsLayout = 'list' | 'grid'

type Tools = {
  layout: NewsLayout
  changeLayout: (value: NewsLayout) => void
  filter: StoryFilter
  choose: (value: StoryFilter) => void
  amount: number
  setAmount: (value: number) => void
}

export function StoryTools({ filter, choose, amount, setAmount, layout, changeLayout }: Tools) {
  return (
    <div className="storyTools">
      <div className="storyTabs" role="group" aria-label="Story type">
        {storyFilters
          .filter((name) => name !== 'Trade-ready')
          .map((name) => (
            <button key={name} onClick={() => choose(name)} aria-pressed={name === filter}>
              {name === 'AI insights' && <Sparkles />}
              {name === 'Saved' && <Bookmark />}
              {name}
            </button>
          ))}
      </div>
      <div className="paperTools">
        <button
          className="readyToggle"
          aria-pressed={filter === 'Trade-ready'}
          onClick={() => choose(filter === 'Trade-ready' ? 'Latest' : 'Trade-ready')}
        >
          <Zap /> Trade-ready
        </button>
        <div className="newsSelect">
          <span>
            Order<span className="sizeLabel"> size</span>
          </span>{' '}
          <b>${amount}</b>
          <ChevronDown />
          <select aria-label="Order size" value={amount} onChange={(e) => setAmount(Number(e.target.value))}>
            {paperSizes.map((n) => (
              <option key={n} value={n}>
                ${n}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="storyLayout" role="group" aria-label="Story layout">
        <button
          aria-label="List view"
          title="List view"
          aria-pressed={layout === 'list'}
          onClick={() => changeLayout('list')}
        >
          <List /> <span>List</span>
        </button>
        <button
          aria-label="Grid view"
          title="Grid view"
          aria-pressed={layout === 'grid'}
          onClick={() => changeLayout('grid')}
        >
          <LayoutGrid /> <span>Grid</span>
        </button>
      </div>
    </div>
  )
}

function NewsSpark({ data, change }: { data: number[]; change: number | null }) {
  const gradient = useId()
  if (!Array.isArray(data) || data.length < 2 || !data.every((p) => Number.isFinite(p) && p > 0)) return null
  const samples = data.slice(-24)
  const low = Math.min(...samples),
    range = Math.max(...samples) - low
  const ys = samples.map((p) => (range ? 46 - 40 * ((p - low) / range) : 26))
  const line =
    'M' + ys.map((y, i) => (2 + (172 * i) / (ys.length - 1)).toFixed(2) + ',' + y.toFixed(2)).join('L')
  return (
    <svg
      className="newsSpark"
      viewBox="0 0 180 53"
      preserveAspectRatio="none"
      fill="none"
      aria-hidden
      data-tone={tone(change ?? samples[samples.length - 1] - samples[0])}
    >
      <defs>
        <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".21" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={'M0 ' + ys[0] + 'H180'} stroke="currentColor" strokeOpacity=".24" strokeDasharray="2 3" />
      <path d={line + 'V53H2Z'} fill={'url(#' + gradient + ')'} />
      <path
        d={line}
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx="174" cy={ys.at(-1)} r="5" fill="currentColor" fillOpacity=".18" />
      <circle cx="174" cy={ys.at(-1)} r="2.3" fill="currentColor" />
    </svg>
  )
}

function CardQuote({
  market,
  priced,
  visit,
}: {
  market: Market
  priced: boolean
  visit: (symbol: string) => void
}) {
  const change = priced && Number.isFinite(market.change) ? market.change : null
  const quote = priced ? price(market.price) : 'Cached'
  const basis = categoryOf(market) === 'Crypto' ? 'Spot' : 'Tokenized reference'
  return (
    <button
      className="newsQuote storyChart"
      onClick={() => visit(market.symbol)}
      aria-label={'Open ' + market.symbol + ' chart'}
      aria-description={
        priced
          ? basis + ' ' + quote + ', 24h change ' + (change === null ? 'unavailable' : percent(change))
          : 'Cached quote. Current price unavailable.'
      }
      title={market.name + ' · ' + basis + ' · Open chart'}
    >
      <span className="storyPrice">
        <b>{quote}</b>
        <small>
          {change === null ? (
            '24h change unavailable'
          ) : (
            <>
              <strong data-tone={tone(change)}>{percent(change)}</strong> 24h
            </>
          )}
        </small>
      </span>
      {priced && <NewsSpark data={market.spark} change={change} />}
    </button>
  )
}

type CardProps = {
  card: StoryCard
  scope: string
  amount: number
  actions: NewsActions
  saved: boolean
  bookmark: () => void
  visit: (symbol: string) => void
  choose: (symbol: string) => void
  confirmed: Record<string, string>
  confirm: (key: string, user: string) => void
  children: ReactNode
}

export function NewsCard({
  card,
  scope,
  amount,
  actions,
  saved,
  bookmark,
  visit,
  choose,
  confirmed,
  confirm,
  children,
}: CardProps) {
  const { item, choices, selected, until } = card
  const { market, priced = false, read, setup, reason } = selected ?? {}
  const symbol = market?.symbol ?? ''
  const live = !!market && !liveRestriction(market)
  const thread = symbol + '-breakout'
  const key = setup ? setup.signalId : thread
  const done = !!actions.viewer && confirmed[key] === actions.viewer
  const watching = done || actions.watching.includes(thread)
  const order = setup && newsOrder(item, scope, symbol, setup, amount)
  // Re-check the exact card after guest creation or a signal lookup. A refresh can replace a setup in place.
  const signature = JSON.stringify(order ?? [scope, thread])
  // A new order needs a new DOM button. It must not inherit focus or a press from the previous order.
  const actionKey = JSON.stringify([actions.viewer, signature, live])
  const latest = useRef<{ signature: string; until: number }>(null)
  useLayoutEffect(() => {
    latest.current = { signature, until }
    return () => {
      latest.current = null
    }
  }, [signature, until])
  const current = () =>
    latest.current?.signature === signature &&
    !document.hidden &&
    navigator.onLine &&
    (!setup || (Date.now() >= Math.max(item.at, setup.started) && Date.now() < latest.current.until))

  const signal = read?.tone
  return (
    <article
      className="newsStory"
      data-kind={item.kind}
      data-symbol={market?.symbol}
      data-tone={signal}
      data-ready={!!setup}
    >
      <div className="storyCopy">
        <div className="newsAsset">
          {market ? (
            <>
              <Token symbol={symbol} />
              {choices.length > 1 ? (
                <div className="newsSelect storyMarket">
                  <b>{symbol}</b>
                  <ChevronDown />
                  <select aria-label="Story market" value={symbol} onChange={(e) => choose(e.target.value)}>
                    {choices.map((m) => (
                      <option key={m.symbol} value={m.symbol}>
                        {m.symbol} · {m.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <b>{symbol}</b>
              )}
              <small>{market.name}</small>
            </>
          ) : (
            <span className="generalStory">
              <Newspaper /> Market news
            </span>
          )}
          {signal && (
            <span className="newsTone" title="Trigger’s rules-based read of this story">
              {signal === 'Bullish' ? <TrendingUp /> : signal === 'Bearish' ? <TrendingDown /> : <Minus />}
              {signal}
            </span>
          )}
          <button
            className="newsSave icon"
            aria-label={saved ? 'Remove saved story' : 'Save story'}
            aria-pressed={saved}
            onClick={bookmark}
          >
            <Bookmark fill={saved ? 'currentColor' : 'none'} />
          </button>
        </div>
        {children}
        {read && (
          <p className="newsRead">
            <b>Trigger’s read</b> · {read.why}
          </p>
        )}
      </div>
      {market && (
        <div className="storyActions">
          <div className="storyMarketPanel">
            <CardQuote market={market} priced={priced} visit={visit} />
            {setup && (
              <div
                className="newsLevels"
                data-long-values={[setup.entry, setup.stop, setup.target].some(
                  (value) => levelPrice(value).length > 9,
                )}
              >
                <div>
                  <small>Signal entry</small>
                  <b>{levelPrice(setup.entry)}</b>
                </div>
                <div>
                  <small>Take profit</small>
                  <b data-tone="gain">{levelPrice(setup.target)}</b>
                </div>
                <div>
                  <small>Stop loss</small>
                  <b data-tone="loss">{levelPrice(setup.stop)}</b>
                </div>
              </div>
            )}
          </div>
          {setup && order ? (
            <>
              <PerpReview
                key={'phoenix:' + actionKey}
                market={market}
                side={setup.side}
                setup={setup}
                amount={amount}
                disabled={actions.busy}
                review={() => actions.review(symbol, setup.id, setup.signalId, current, setup, amount)}
              />
              <div className="newsOrderActions">
                {done ? (
                  <button className="secondary newsPositions" onClick={actions.positions}>
                    <Layers /> View positions
                  </button>
                ) : (
                  <button
                    key={'paper:' + actionKey}
                    className={(live ? 'secondary' : 'primary') + ' newsPaper'}
                    disabled={actions.busy}
                    onClick={() =>
                      actions.submit('paper', order, current, (id) => {
                        confirm(key, id)
                        actions.notify(
                          'Paper ' + setup.side.toLowerCase() + ' opened · Portfolio → Positions',
                        )
                      })
                    }
                  >
                    <span>
                      Paper {setup.side.toLowerCase()} {symbol} · ${amount}
                    </span>
                  </button>
                )}
                <button
                  key={'review:' + actionKey}
                  className="secondary newsReview"
                  disabled={actions.busy}
                  onClick={() =>
                    actions.review(
                      symbol,
                      setup.id,
                      setup.signalId,
                      current,
                      live ? setup : undefined,
                      amount,
                    )
                  }
                >
                  Setup <ArrowUpRight />
                </button>
              </div>
              <small className="newsDisclosure">
                {done ? (
                  <>
                    <Check /> Paper {setup.side.toLowerCase()} opened
                  </>
                ) : live ? (
                  'Phoenix opens a live ticket for wallet approval. Paper opens a public paper position at 1× in one tap.'
                ) : (
                  'Paper opens a public paper position at 1× in one tap. Adjust leverage in Setup.'
                )}
              </small>
            </>
          ) : (
            <>
              <button
                key={'watch:' + actionKey}
                className="secondary newsWatch"
                disabled={actions.busy || watching}
                aria-pressed={watching}
                onClick={() =>
                  actions.submit('watch', { thread, enabled: true }, current, (id) => {
                    confirm(key, id)
                    actions.notify('Watching ' + symbol + ' Breakout · Notifications')
                  })
                }
              >
                {watching ? (
                  <>
                    <BellRing /> Watching
                  </>
                ) : (
                  <>
                    <Bell /> Watch
                  </>
                )}{' '}
                {symbol} Breakout
              </button>
              <small className="newsDisclosure">{reason}</small>
            </>
          )}
        </div>
      )}
    </article>
  )
}
