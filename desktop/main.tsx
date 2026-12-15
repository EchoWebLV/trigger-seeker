import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserWalletHelp, linkedMarket } from './BrowserWalletHelp'
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  ArrowRight,
  Bell,
  BellRing,
  ChartCandlestick,
  ChevronDown,
  ChevronRight,
  History,
  Info,
  Layers,
  LoaderCircle,
  Megaphone,
  MessageCircle,
  Newspaper,
  Orbit,
  PenLine,
  Radar,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  SmilePlus,
  Star,
  UsersRound,
  Wallet,
  X,
} from 'lucide-react'
import { Chart, Intro, Logo, Mini, Pattern, Token, Returns, tone } from './Art'
import { Discovery } from './Discovery'
import { HomePage } from './Home'
import { CalloutsPage } from './Callouts.tsx'
import { calloutScope, calloutUrl, type CalloutScope } from './callouts.ts'
import { Trade, type TradeDraft } from './Trade'
import { AccountShortcut, PhoenixAccountPage } from './Phoenix'
import { LivePositions } from './LivePositions'
import type { Holding } from './funds'
import { requirePaperSizing } from './leverage'
import { PerpReview } from './PerpReview'
import { EventCalendar, EventStrip, NewsPage, type NewsScope } from './News'
import type { NewsActions } from './NewsCard'
import { CopyTrade } from './CopyTrade'
import { currentSpot, type CopyItem } from './copy'
import { currentMark } from './risk'
import {
  categories,
  categoryOf,
  liveRestriction,
  matches,
  referenceAsset,
  type MarketFilter,
} from './markets'
import { Scorecard, Participation, Indicators, Timeline, RecordSummary, Opportunities } from './Insights'
import {
  activeSession,
  age,
  api,
  assertSession,
  compact,
  currency,
  installed,
  canTrade,
  number,
  percent,
  price,
  levelPrice,
  reactions,
  sameSession,
  save,
  short,
  syncDelayed,
  signIn,
  stamp,
  storage,
  thesisAttachments,
  unlink,
} from './model'
import type {
  Alert,
  Fill,
  Market,
  Position,
  Post,
  Profile,
  Replay,
  Score,
  Room,
  Session,
  Setup,
  Side,
  Thread,
  User,
} from './model'
import '@fontsource-variable/inter'
import '@fontsource/ibm-plex-mono/latin-400.css'
import './style.css'
import './insights.css'
import './copy.css'
import './news.css'
import './callouts.css'
import './perps.css'
import './homeNav.css'

type TradeModal = {
  type: 'trade'
  increase?: { address: string; holding: Holding }
  strategy?: Setup
  side?: Side
  copy?: CopyItem
  initialMode?: 'paper' | 'phoenix'
  initialUsd?: number | string
  draft?: TradeDraft
}
type Modal =
  | { type: 'wallet'; returnTo?: TradeModal | { type: 'funds' } }
  | { type: 'funds'; position?: { holding: Holding; owner: Session } }
  | {
      type:
        | 'search'
        | 'notifications'
        | 'opportunities'
        | 'pools'
        | 'signals'
        | 'publish'
        | 'about'
        | 'following'
        | 'portfolio'
        | 'sync'
        | 'account'
        | 'watchlist'
    }
  | { type: 'profile'; id: string }
  | { type: 'thread'; item: Setup | Post }
  | TradeModal
  | { type: 'history'; item: Setup }
  | { type: 'position'; item: Position }
  | { type: 'exit'; item: Position; thesis?: Post }
function Sheet({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="sheet">
        <div className="sheetTitle">
          <h2>{title}</h2>
          <button aria-label="Close dialog" className="icon" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
function Badge({ user }: { user: User }) {
  return (
    <span className="avatar">
      {user.name
        .replace(/^(guest_|trader_)/, '')
        .slice(0, 2)
        .toUpperCase()}
    </span>
  )
}
function Direction({ side }: { side: string }) {
  return (
    <span className={'direction ' + side}>
      {side === 'Long' ? <ArrowUpRight /> : side === 'Short' ? <ArrowDownRight /> : <Activity />}
      {side}
    </span>
  )
}
function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}
function MarketFilters({ value, change }: { value: MarketFilter; change: (next: MarketFilter) => void }) {
  return (
    <div className="marketFilters" role="group" aria-label="Market category">
      {categories.map((name) => (
        <button key={name} aria-pressed={value === name} onClick={() => change(name)}>
          {name}
        </button>
      ))}
    </div>
  )
}
const path = window.location.pathname.replace(/\/$/, '')
const copyLanding = path === '/copy'
const positionsLanding = path === '' && new URLSearchParams(location.search).get('positions') === '1'
const stocksLanding = path === '/stocks'
const newsLanding = path === '/news'
const calloutsLanding = path === '/callouts'
const marketLink = linkedMarket()
const homeLanding = path === '' && !positionsLanding && !marketLink
const marketUrl = (symbol: string) => '/?market=' + encodeURIComponent(symbol)
function App() {
  const marketRoute = useRef<string | null>(null)
  const [symbol, choose] = useState(() =>
    stocksLanding ? 'NVDA' : copyLanding ? 'SOL' : (marketLink ?? storage<string>('symbol', 'SOL')),
  )
  const [page, setPage] = useState<'Home' | 'Markets' | NewsScope | CalloutScope>(() => {
    if (calloutsLanding) return calloutScope(location.search)
    if (newsLanding) return { market: symbol, focused: false }
    return homeLanding ? 'Home' : 'Markets'
  })
  const news = typeof page === 'object' && 'focused' in page ? page : null
  const callouts = typeof page === 'object' && 'mode' in page ? page : null
  const home = page === 'Home'
  const overview = home || !!callouts
  const activePage = typeof page === 'string' ? page : callouts ? 'Callouts' : 'News'
  const [category, setCategory] = useState<MarketFilter>(stocksLanding ? 'Stocks' : 'All')
  const [searchCategory, setSearchCategory] = useState<MarketFilter>('All')
  const [range, period] = useState('1D')
  const [displayedRange, displayRange] = useState('1D')
  const [markets, setMarkets] = useState<Market[]>([])
  const [listUnavailable, setListUnavailable] = useState(false)
  const [room, setRoom] = useState<Room>()
  const [tape, setTape] = useState<Fill[]>([])
  const [session, setSession] = useState<Session | null>(activeSession)
  const [intro, setIntro] = useState(true)
  const [offline, setOffline] = useState('')
  const [flash, notify] = useState('')
  const [modal, open] = useState<Modal | null>(null)
  const [tab, setTab] = useState(copyLanding ? 'Copy Trade' : positionsLanding ? 'Positions' : 'Strategies')
  const [saved, setSaved] = useState<string[]>(storage('saved', []))
  const [favOnly, favs] = useState(false)
  const availableMarkets = markets.filter((m) => !favOnly || saved.includes(m.symbol))
  const visibleMarkets = availableMarkets.filter((m) => matches(m, category))
  const marketList = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const list = marketList.current
    if (!list) return
    const selected = list.querySelector('.selected')
    if (selected) selected.scrollIntoView({ block: 'nearest' })
    else list.scrollTop = 0
  }, [symbol, category, favOnly, visibleMarkets.length, page])
  const [expanded, enlarge] = useState(false)
  const [filter, search] = useState('')
  const results = useRef<HTMLDivElement>(null)
  useEffect(() => {
    results.current?.scrollTo({ top: 0 })
  }, [searchCategory, filter])
  const [version, redraw] = useState(0)
  const [alerts, inbox] = useState<Alert[]>([])
  const [readAt, read] = useState(() => storage('read:' + session?.user.id, 0))
  const [profile, setProfile] = useState<Profile>()
  const [backtest, setReplay] = useState<{ trades: Replay[]; score: Score }>()
  const replay = backtest?.trades
  const scene = useRef(0)
  const homeIntent = useRef(0)
  const invalidateHomeIntent = useCallback(() => {
    homeIntent.current++
  }, [])
  const [error, warn] = useState('')
  const [busy, working] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const draftKey = JSON.stringify([session?.user.id, symbol])
  const draft = drafts[draftKey] || ''
  const write = (value: string) => setDrafts((all) => ({ ...all, [draftKey]: value }))
  const [stance, bias] = useState<Side | 'Neutral'>('Long')
  const [attach, link] = useState('')
  const [comment, reply] = useState('')
  const [emoji, pick] = useState('')
  const [handle, rename] = useState('')
  const col = useRef<HTMLDivElement>(null)
  const lower = useRef<HTMLElement>(null)
  useEffect(() => {
    if (tab === 'Copy Trade' || tab === 'Positions') lower.current?.scrollIntoView({ block: 'start' })
  }, [tab, room?.market.symbol, page])
  const user = session?.user
  const refresh = () => redraw((v) => v + 1)
  const applySession = (s: Session | null) => {
    if (!sameSession(session, s)) {
      setRoom(undefined)
      setProfile(undefined)
      inbox([])
      read(storage('read:' + s?.user.id, 0))
      setDrafts({})
      bias('Long')
      link('')
      reply('')
      pick('')
      rename(s?.user.name || '')
    }
    setSession(s)
    refresh()
  }
  const saveSession = (s: Session | null) => {
    assertSession(session)
    save('session', s)
    applySession(s)
  }
  const account = async (guard?: () => void) => {
    assertSession(session)
    if (session) return session
    const s = await api<Session>('guest', session, {})
    // A first guest action keeps the visible draft and ticket until the write succeeds.
    guard?.()
    assertSession(session)
    save('session', s)
    setDrafts((all) => ({ ...all, [JSON.stringify([s.user.id, symbol])]: all[draftKey] || '' }))
    setSession(s)
    refresh()
    return s
  }
  const send = async <T = any,>(action: string, payload: object, guard?: () => void): Promise<T> => {
    const from = scene.current
    const displayed = await account(guard)
    guard?.()
    let r: T
    try {
      r = await api<T>(action, displayed, payload)
      if (action === 'paper') requirePaperSizing(payload, r)
    } catch (e) {
      const { status } = e as { status?: number }
      if (action !== 'paper' || (status && status < 500)) throw e
      // The write may have succeeded even if its receipt was lost. Never
      // invite a resubmission or dismiss a different ticket the user opened.
      refresh()
      const message = 'Paper trade unconfirmed. Check Positions before trying again.'
      if (modal?.type === 'trade' && scene.current === from) {
        show(null)
        setTab('Positions')
        notify(message)
      }
      throw Error(message)
    }
    if (action === 'post') setDrafts((all) => ({ ...all, [JSON.stringify([displayed.user.id, symbol])]: '' }))
    refresh()
    return r
  }
  const perform = async (action: () => Promise<unknown>) => {
    if (busy) return
    working(true)
    warn('')
    try {
      await action()
    } catch (e) {
      if (modal) warn((e as Error).message)
      else notify((e as Error).message)
    } finally {
      working(false)
    }
  }
  function show(next: Modal | null) {
    scene.current++
    open(next)
    warn('')
    pick('')
    reply('')
    search('')
    setSearchCategory('All')
    setReplay(undefined)
    setProfile(undefined)
    rename(user?.name || '')
  }
  function myPositions(portfolio: boolean) {
    if (!session?.user.address) return null
    return (
      <LivePositions
        key={session.user.address}
        session={session}
        portfolio={portfolio}
        current={symbol}
        available={markets.map(m => m.symbol)}
        visit={s => select(s)}
        increase={(holding) => {
          if (!sameSession(session, activeSession())) return
          reviewRoom(holding.symbol, (next, nextRange) => {
            if (!sameSession(session, activeSession())) return
            const reason = liveRestriction(next.market)
            if (reason || next.stale || !currentSpot(next.market) || !currentMark(next.market) ||
                !navigator.onLine || next.market.liveEnabled !== true) {
              const message = reason || 'Waiting for fresh ' + holding.symbol + ' prices. Try again shortly.'
              return modal ? warn(message) : notify(message)
            }
            showReviewedMarket(next, nextRange)
            show({
              type: 'trade',
              increase: { address: session.user.address, holding },
              side: holding.netBaseLots > 0 ? 'Long' : 'Short',
              initialMode: 'phoenix',
            })
          })
        }}
        manage={holding => {
          if (!sameSession(session, activeSession())) return
          show({ type: 'funds', position: holding ? { holding, owner: session } : undefined })
        }}
      />
    )
  }
  function openHome() {
    show(null)
    if (home) return
    window.history.pushState(null, '', '/')
    setPage('Home')
  }
  function openNews(scope: 'all' | 'market', asset = symbol) {
    if (news) return
    show(null)
    marketRoute.current = overview ? null : location.pathname + location.search + location.hash
    window.history.pushState(null, '', '/news')
    setPage({ market: asset, focused: scope === 'market' })
  }
  function openCallouts(asset = '') {
    if (callouts) return
    show(null)
    const scope = calloutScope('?symbol=' + encodeURIComponent(asset))
    window.history.pushState(null, '', calloutUrl(scope))
    setPage(scope)
  }
  function returnToMarket(route: string) {
    if (page === 'Markets') return
    scene.current++
    window.history.pushState(null, '', route)
    setPage('Markets')
  }
  function changeMarket(s: string) {
    if (s === symbol) return
    save('symbol', s)
    choose(s)
    setRoom(undefined)
    setTape([])
    setOffline('')
    period('1D')
  }
  function select(s: string, nextTab = 'Strategies', filter = category) {
    show(null)
    if (page === 'Markets' && s !== symbol && window.location.pathname === '/')
      window.history.replaceState(window.history.state, '', marketUrl(s))
    else returnToMarket(marketUrl(s))
    const target = categoryOf(markets.find((market) => market.symbol === s) ?? { symbol: s })
    setCategory(filter === 'All' ? 'All' : target)
    if (!saved.includes(s)) favs(false)
    setTab(nextTab)
    enlarge(false)
    changeMarket(s)
    if (s === symbol && nextTab === 'Copy Trade') lower.current?.scrollIntoView({ block: 'start' })
    else col.current?.scrollTo({ top: 0 })
  }
  const marketTab = !overview && tab === 'Copy Trade' ? tab : 'Strategies'
  function switchCategory(next: MarketFilter) {
    // The compact layout uses the search sheet in place of the sidebar list.
    if (window.matchMedia('(max-width: 870px)').matches) {
      show({ type: 'search' })
      setSearchCategory(next)
      return
    }
    const candidates = availableMarkets.filter((market) => matches(market, next))
    if (candidates.length && !candidates.some((market) => market.symbol === symbol))
      select(candidates[0].symbol, marketTab, next)
    else setCategory(next)
  }
  // The URL alone cannot distinguish which market, subtab and filters a history entry represented.
  useLayoutEffect(() => {
    const view = {
      symbol, tab, category, range, favOnly, expanded, home, news, callouts, marketRoute: marketRoute.current,
    }
    const url = callouts ? calloutUrl(callouts) : undefined
    window.history.replaceState({ ...window.history.state, trigger: view }, '', url)
    const navigate = (event: PopStateEvent) => {
      const next: typeof view | undefined = event.state?.trigger
      if (!next) return
      show(null)
      marketRoute.current = next.marketRoute
      changeMarket(next.symbol)
      setTab(next.tab)
      setCategory(next.category)
      period(next.range)
      favs(next.favOnly)
      enlarge(next.expanded)
      setPage(next.callouts ?? next.news ?? (next.home ? 'Home' : 'Markets'))
    }
    window.addEventListener('popstate', navigate)
    return () => window.removeEventListener('popstate', navigate)
  }, [symbol, tab, category, range, favOnly, expanded, page])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') enlarge(false)
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        show({ type: 'search' })
      }
    }
    document.addEventListener('keydown', onKey)
    const t = setTimeout(() => setIntro(false), 1450)
    return () => {
      clearTimeout(t)
      document.removeEventListener('keydown', onKey)
    }
  }, [])
  useEffect(() => {
    const reconcile = () => {
      const current = activeSession()
      if (sameSession(current, session)) {
        if (current?.user.name !== session?.user.name) applySession(current)
        return
      }
      unlink()
      show(null)
      working(false)
      applySession(current)
      notify('Account changed. Review your account before continuing.')
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'trigger:session' || event.key === null) reconcile()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('triggerSessionChanged', reconcile)
    reconcile()
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('triggerSessionChanged', reconcile)
    }
  }, [session])
  useEffect(() => {
    let live = true
    function load() {
      api<{ markets: Market[] }>('markets', session)
        .then((a) => {
          if (!live) return
          setMarkets(a.markets)
          setListUnavailable(!a.markets.length)
        })
        .catch(() => {
          if (live) setListUnavailable(true)
        })
      // Following and watch alerts still need the viewer's room on Home and Callouts.
      if (!overview || user)
        api<Room>('room/' + symbol + '?range=' + range, session)
          .then((a) => {
            if (live && a.market.symbol === symbol) {
              setRoom(a)
              displayRange(range)
              setOffline('')
            }
          })
          .catch((e) => {
            if (live) setOffline(e.message)
          })
      if (!overview)
        api<{ trades: Fill[] }>('tape/' + symbol, session)
          .then((a) => {
            if (live) setTape(a.trades)
          })
          .catch(() => {
            if (live) setTape([])
          })
      if (user)
        api<{ alerts: Alert[] }>('alerts', session)
          .then((a) => {
            if (live) inbox(a.alerts)
          })
          .catch(() => {})
    }
    load()
    const t = setInterval(() => {
      if (!document.hidden) load()
    }, 15000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [symbol, range, version, session, overview])
  useEffect(() => {
    if (!modal) return
    let live = true
    const fail = (e: Error) => {
      if (live) warn(e.message)
    }
    if (modal.type === 'profile' || (modal.type === 'portfolio' && user))
      api<Profile>('profile/' + (modal.type === 'profile' ? modal.id : user?.id), session)
        .then((p) => {
          if (live) setProfile(p)
        })
        .catch(fail)
    if (modal.type === 'thread' && 'author' in modal.item && modal.item.symbol !== symbol)
      api<Profile>('profile/' + modal.item.author.id, session)
        .then((p) => {
          if (live) setProfile(p)
        })
        .catch(fail)
    if (modal.type === 'history')
      api<{ trades: Replay[]; score: Score }>('replay/' + modal.item.id, session)
        .then((p) => {
          if (live) setReplay(p)
        })
        .catch(fail)
    return () => {
      live = false
    }
  }, [modal, version, session])
  useEffect(() => {
    if (flash) {
      const t = setTimeout(() => notify(''), 3600)
      return () => clearTimeout(t)
    }
  }, [flash])
  useEffect(() => {
    document.title =
      activePage !== 'Markets'
        ? activePage + ' · Pings'
        : room
          ? price(room.market.price) + ' · ' + symbol + ' · Pings'
          : 'Pings · Markets'
  }, [room, symbol, activePage])
  const saveCoin = (s: string) => {
    const a = saved.includes(s) ? saved.filter((v) => v !== s) : [...saved, s]
    save('saved', a)
    setSaved(a)
  }
  const openTrade = (
    strategy?: Setup,
    side?: Side,
    initialMode: 'paper' | 'phoenix' = 'phoenix',
    initialUsd?: number,
  ) => show({ type: 'trade', strategy, side, initialMode, initialUsd })
  const newsPending = useRef(false)
  const submitNews: NewsActions['submit'] = (action, body, current, done) => {
    if (busy || newsPending.current || !news || modal) return
    const from = scene.current
    const guard = () => {
      if (scene.current !== from || !current()) throw Error('This news card changed. Review it again.')
    }
    newsPending.current = true
    void perform(async () => {
      guard()
      const result = await send<{ id?: string; ok?: boolean }>(action, body, guard)
      if (scene.current !== from) return
      if (action === 'paper' ? !result.id : result.ok !== true)
        throw Error('Could not confirm. Check Portfolio or Notifications before trying again.')
      const viewer = activeSession()?.user.id
      if (viewer) done(viewer)
    }).finally(() => {
      newsPending.current = false
    })
  }
  function reviewRoom(asset: string, ready: (next: Room, nextRange: string) => void) {
    const from = scene.current
    // Choosing another bubble can change the intended trade without changing the app route.
    const intent = home && !modal ? homeIntent.current : undefined
    const current = () => scene.current === from && (intent === undefined || intent === homeIntent.current)
    perform(async () => {
      const nextRange = symbol === asset ? range : '1D'
      const next = await api<Room>('room/' + asset + '?range=' + nextRange, session).catch((error) => {
        if (current()) throw error
      })
      if (!current() || !next) return
      if (next.market?.symbol !== asset) return notify('The market changed. Refresh and try again.')
      if (intent !== undefined && (!navigator.onLine || next.stale !== false || !currentSpot(next.market)))
        return notify('Waiting for a fresh ' + asset + ' price. Try again shortly.')
      ready(next, nextRange)
    })
  }
  function showReviewedMarket(next: Room, nextRange: string) {
    select(next.market.symbol, 'Strategies', home ? 'All' : category)
    setRoom(next)
    setOffline('')
    displayRange(nextRange)
  }
  function tradeFromHome(asset: string) {
    reviewRoom(asset, (next, nextRange) => {
      showReviewedMarket(next, nextRange)
      openTrade()
    })
  }
  function visitSignal(
    asset: string,
    id: string,
    signalId: string,
    current?: () => boolean,
    choice?: Pick<Setup, 'side' | 'entry' | 'stop' | 'target' | 'expires'> | 'paper',
    initialUsd?: number,
  ) {
    reviewRoom(asset, (next, nextRange) => {
      if (current && !current()) return notify('That news setup changed. Review the latest card.')
      const plan = next.strategies.find(
        (s) => s.id === id && s.signalId === signalId && s.status === 'Triggered' && s.expires > Date.now(),
      )
      const restriction = liveRestriction(next.market)
      if (choice && choice !== 'paper') {
        if (restriction) return notify(restriction)
        if (
          !plan ||
          choice.expires <= Date.now() ||
          plan.side !== choice.side ||
          plan.entry !== choice.entry ||
          plan.stop !== choice.stop ||
          plan.target !== choice.target
        ) {
          return notify('The setup changed. Check the latest levels before reviewing on Phoenix.')
        }
      }
      showReviewedMarket(next, nextRange)
      if (!next.stale && currentSpot(next.market) && plan)
        openTrade(plan, undefined, choice === 'paper' || restriction ? 'paper' : 'phoenix', initialUsd)
      else notify('That signal ended or is stale. Review the current setups.')
    })
  }
  function visitExit(alert: Alert) {
    const from = scene.current
    perform(async () => {
      const [writer, next] = await Promise.all([
        api<Profile>('profile/' + alert.authorId, session),
        api<Room>('room/' + alert.symbol + '?range=1D', session),
      ])
      if (scene.current !== from) return
      const item = writer.positions.find(
        (p) =>
          p.id === alert.positionId &&
          p.author.id === alert.authorId &&
          p.symbol === alert.symbol &&
          p.closed,
      )
      if (!item) throw new Error('The original exit could not be verified. Refresh notifications.')
      select(alert.symbol)
      period('1D')
      setRoom(next)
      displayRange('1D')
      refresh()
      show({
        type: 'exit',
        item,
        thesis: writer.posts
          .filter((p) => p.positionId === item.id && p.created <= item.closed)
          .sort((a, b) => a.created - b.created)[0],
      })
    })
  }
  const watch = (s: Setup) =>
    perform(async () => {
      await send('watch', { thread: s.id })
      notify(
        room?.watching.includes(s.id) ? 'Alert removed' : 'Watching ' + symbol + ' ' + s.name.toLowerCase(),
      )
    })
  const profileOf = (u: User) => show({ type: 'profile', id: u.id })
  const author = (u: User) => (
    <button onClick={() => profileOf(u)} className="author">
      <Badge user={u} />
      <b>@{u.name}</b>
      {u.address && <ShieldCheck size={15} />}
    </button>
  )
  const publish = (p?: Position) => {
    link(p?.id || '')
    bias(p?.side || 'Long')
    show({ type: 'publish' })
  }
  function tools(t: Thread, inDialog = false) {
    const key = t.id + (inDialog ? 'modal' : '')
    return (
      <div className="tools">
        <button
          title="Comments"
          onClick={() =>
            inDialog
              ? document.getElementById('comment')?.focus()
              : show({ type: 'thread', item: t as Setup | Post })
          }
        >
          <MessageCircle />
          {t.comments.length || 'Reply'}
        </button>
        {t.reactions.map((r) => (
          <button key={r.emoji} aria-pressed={r.mine} onClick={() => addReact(t, r.emoji)}>
            {r.emoji} {r.count}
          </button>
        ))}
        <button aria-label="React" onClick={() => pick(emoji === key ? '' : key)}>
          <SmilePlus />
        </button>
        {emoji === key && (
          <div className="picker">
            {reactions.map((r) => (
              <button key={r} onClick={() => addReact(t, r)}>
                {r}
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }
  function addReact(t: Thread, r: string) {
    pick('')
    perform(() => send('react', { thread: t.id, emoji: r }))
  }
  function post(p: Post, inDialog = false) {
    const position =
      room?.positions.find((i) => i.id === p.positionId) ||
      profile?.positions.find((i) => i.id === p.positionId)
    return (
      <article className="post" key={p.id}>
        <div className="flex">
          {author(p.author)}
          <span className="sub">{age(p.created)}</span>
        </div>
        <div className="flex postTags">
          <b>{p.symbol}</b>
          <Direction side={p.side} />
        </div>
        <p>{p.text}</p>
        {position && (
          <button className="postLink" onClick={() => show({ type: 'position', item: position })}>
            {position.mode === 'paper' ? paperLabel(position) : 'Phoenix'} ·{' '}
            {position.closed ? 'Closed' : syncDelayed(position) ? 'Sync delayed' : 'Open'} ·{' '}
            {price(position.entry)}{' '}
            {position.closed ? <b data-tone={tone(position.pnl)}>{currency(position.pnl)}</b> : null}{' '}
            <ChevronRight size={14} />
          </button>
        )}
        {tools(p, inDialog)}
      </article>
    )
  }
  function paperLabel(p: Position) {
    return p.leverage && p.leverage > 1 ? 'Paper · ' + p.leverage + '×' : 'Paper'
  }
  function pos(p: Position) {
    return (
      <div className="position" key={p.id}>
        {author(p.author)}
        <button onClick={() => show({ type: 'position', item: p })}>
          <div>
            <b>
              {p.symbol} · <span className={'side ' + p.side}>{p.side}</span>
            </b>
            <small>
              {p.mode === 'paper' ? paperLabel(p) : 'Phoenix'} ·{' '}
              {p.closed
                ? 'Closed'
                : syncDelayed(p)
                  ? 'Last synced ' + (p.verifiedAt ? stamp(p.verifiedAt) : 'unknown')
                  : 'Open'}
            </small>
          </div>
          <div className="right">
            <b data-tone={p.unpriced ? undefined : tone(p.pnl)}>
              {syncDelayed(p) ? 'Unverified' : p.unpriced ? 'No mark' : currency(p.pnl)}
            </b>
            <small>@ {price(p.entry)}</small>
          </div>
          <ChevronRight size={15} />
        </button>
      </div>
    )
  }
  const fresh = !!room && !room.stale && currentSpot(room.market) && !offline
  const activePlans = room?.strategies.filter((s) => s.status === 'Triggered') ?? []
  const waitingPlans = room?.strategies.filter((s) => s.status !== 'Triggered') ?? []
  function levels(s: Setup) {
    return (
      <span className="levels">
        <span>
          <small>{s.status === 'Triggered' ? 'Entry' : 'Watch'}</small>
          <b>{levelPrice(s.entry)}</b>
        </span>
        <span>
          <small title="Take profit">TP</small>
          <b className="Target">{levelPrice(s.target)}</b>
        </span>
        <span>
          <small title="Stop loss">SL</small>
          <b className="Stop">{levelPrice(s.stop)}</b>
        </span>
      </span>
    )
  }
  function watchButton(s: Setup) {
    const watching = room?.watching.includes(s.id)
    return (
      <button
        className="icon"
        aria-label={(watching ? 'Remove alert for ' : 'Watch ') + s.name}
        aria-pressed={watching}
        onClick={() => watch(s)}
      >
        {watching ? <BellRing /> : <Bell />}
      </button>
    )
  }
  function strategy(s: Setup, full = false, replaced = false) {
    const ready = s.status === 'Triggered' && !replaced
    const details = () => show({ type: 'thread', item: s })
    const open = () => openTrade(s)
    const liveReview = ready && (
      <PerpReview
        market={room?.market}
        setup={s}
        side={s.side}
        disabled={!fresh || busy}
        review={() => visitSignal(symbol, s.id, s.signalId, undefined, s)}
      />
    )
    const launch = (
      <span className={'ideaCTA ' + s.side}>
        Open {s.side.toLowerCase()}{' '}
        {s.side === 'Long' ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
      </span>
    )
    const replay = (
      <button className="link" onClick={() => show({ type: 'history', item: s })}>
        <History />
        30d replay
      </button>
    )
    if (full)
      return (
        <article key={s.id} className="setup full">
          <div className="setupRow">
            <div className="setupName">
              <Pattern name={s.name} />
              <span>
                <b>{s.name}</b>
                <span className="under">
                  <Direction side={s.side} /> · {replaced ? 'Signal ended' : ready ? 'Active' : 'Watching'}
                </span>
              </span>
            </div>
            {watchButton(s)}
            {ready && (
              <button disabled={!fresh} onClick={open}>
                {launch}
              </button>
            )}
          </div>
          {levels(s)}
          {liveReview}
          {ready && (
            <>
              <Participation s={s} />
              <small>
                First observed {stamp(s.started)} · Expires {stamp(s.expires)}
              </small>
            </>
          )}
          <p>
            {s.ta}
            <br />
            {s.reason}
          </p>
          <small>
            Calculated from CoinGecko hourly prices. A hypothetical plan with a 2 to 1 reward-to-risk ratio at
            the reference entry. Levels can change with the reference price.
          </small>
          <Indicators s={s} />
          <Scorecard stats={s.score} />
          <div className="setupBar">
            {tools(s, true)}
            {replay}
          </div>
        </article>
      )
    if (!ready)
      return (
        <article key={s.id} className="setup waiting">
          <button className="setupName" onClick={details}>
            <Pattern name={s.name} />
            <span>
              <b>{s.name}</b>
              <span className="under">
                <Direction side={s.side} /> · Watch {levelPrice(s.entry)}
              </span>
            </span>
          </button>
          <button
            className="waitingScore"
            onClick={() => show({ type: 'history', item: s })}
            aria-label={s.name + ' scorecard'}
          >
            <Scorecard stats={s.score} short />
          </button>
          {replay}
          {watchButton(s)}
          <button className="icon" onClick={details} aria-label={s.name + ' discussion'}>
            <MessageCircle />
          </button>
        </article>
      )
    return (
      <article key={s.id} className={'setup idea ' + s.side}>
        <button
          className="ideaBody"
          onClick={open}
          aria-label={'Open ' + s.side.toLowerCase() + ' · ' + s.name}
          disabled={!fresh}
        >
          <span className="ideaHeading">
            <span className="ideaTitle">
              <b>{s.name}</b>
              <Direction side={s.side} />
            </span>
            {launch}
          </span>
          <span className="ta">
            <span>Indicators</span> {s.ta}
          </span>
          {levels(s)}
          <Scorecard stats={s.score} short />
          <Participation s={s} />
        </button>
        {liveReview}
        <div className="setupBar">
          {tools(s)}
          {replay}
          {watchButton(s)}
          <button
            className="link more"
            title="Strategy details"
            aria-label={s.name + ' details'}
            onClick={details}
          >
            <ChevronRight />
          </button>
        </div>
      </article>
    )
  }
  const spinner = (
    <div className="spinner">
      <LoaderCircle className="spinning" /> Loading
    </div>
  )
  const listStatus = listUnavailable ? (
    <Empty>
      Market list unavailable.{' '}
      <button className="link" onClick={refresh}>
        Retry
      </button>
    </Empty>
  ) : (
    spinner
  )
  function list(items: Market[], inSearch = false) {
    return items.map((m) => (
      <button
        key={m.symbol}
        onClick={() => select(m.symbol, marketTab, inSearch ? searchCategory : category)}
        className={'coinRow ' + (m.symbol === symbol ? 'selected' : '')}
        aria-current={m.symbol === symbol ? 'true' : undefined}
        title={m.name + ' · ' + categoryOf(m)}
      >
        <Token symbol={m.symbol} />
        <span className="marketName">
          <b className={m.symbol.length > 6 ? 'longSymbol' : ''}>{m.symbol}</b>
          {inSearch && <small>{m.name}</small>}
        </span>
        <Mini data={m.spark?.length ? [...m.spark.slice(-24), m.price] : []} change={m.change ?? undefined} />
        <span className="right">
          {price(m.price)}
          {listUnavailable || !currentSpot(m) ? (
            <small>Cached</small>
          ) : m.change == null ? (
            <small>N/A</small>
          ) : (
            <small data-tone={tone(m.change)}>{percent(m.change)}</small>
          )}
        </span>
      </button>
    ))
  }
  const m = room?.market
  const tokenized = !!m && categoryOf(m) !== 'Crypto'
  const mine = room?.positions.filter((p) => p.author.id === user?.id) || []
  const share = (
    <button className="secondary wide" onClick={() => show({ type: user?.address ? 'sync' : 'wallet' })}>
      <RefreshCw />
      Share Phoenix positions
    </button>
  )
  const renderDialog = () => {
    if (!modal) return
    const display = (title: string, body: ReactNode) => (
      <Sheet
        title={title}
        key={modal.type}
        close={() =>
          show(modal.type === 'wallet' && modal.returnTo?.type === 'trade' ? modal.returnTo : null)
        }
      >
        {body}
        {busy && (
          <div className="sub busy">
            <LoaderCircle className="spinning" size={14} /> Working…
          </div>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {['exit', 'thread', 'trade', 'search', 'position', 'profile', 'portfolio'].includes(modal.type) && (
          <div className="sheetCredit">
            <Credit />
          </div>
        )}
      </Sheet>
    )
    const goWallet = () => show({ type: 'wallet' })
    const practice = () =>
      perform(async () => {
        await account()
        show(null)
        notify('Ready for paper trades')
      })
    const connectFunds = () => show({ type: 'wallet', returnTo: { type: 'funds' } })
    const openFunds = () => (user?.address ? show({ type: 'funds' }) : connectFunds())
    const shortcut = session?.user.address ? (
      <AccountShortcut session={session} open={openFunds} />
    ) : (
      <button className="primary wide" onClick={connectFunds}>
        Connect wallet for Phoenix <Wallet />
      </button>
    )

    switch (modal.type) {
      case 'funds':
        return display(
          'Your funds',
          session?.user.address ? (
            <PhoenixAccountPage
              key={session.user.address}
              session={session}
              reconnect={connectFunds}
              initial={modal.position && sameSession(session,modal.position.owner) ? modal.position.holding : undefined}
            />
          ) : (
            shortcut
          ),
        )
      case 'pools':
      case 'opportunities':
        return display(
          'Opportunities',
          <>
            <div className="pills large">
              <button
                aria-pressed={modal.type === 'opportunities'}
                onClick={() => show({ type: 'opportunities' })}
              >
                Setups
              </button>
              <button aria-pressed={modal.type === 'pools'} onClick={() => show({ type: 'pools' })}>
                Solana pools
              </button>
            </div>
            {modal.type === 'pools' ? (
              <Discovery session={session} />
            ) : (
              <Opportunities
                session={session}
                markets={markets}
                watching={room?.watching || []}
                busy={busy}
                visit={select}
                ticket={(asset, plan, live) =>
                  visitSignal(asset, plan.id, plan.signalId, undefined, live ? plan : 'paper')
                }
              />
            )}
            <Credit />
          </>,
        )
      case 'signals':
        return display(symbol + ' · Original plans', <Timeline history={room?.history || []} />)
      case 'search':
        return display(
          'Find a market',
          <>
            <input
              autoFocus
              aria-label="Search name or symbol"
              placeholder="Search name or symbol"
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
            <MarketFilters value={searchCategory} change={setSearchCategory} />
            <div className="results" ref={results}>
              {markets.length
                ? list(
                    markets.filter((i) => matches(i, searchCategory, filter)),
                    true,
                  )
                : listStatus}
            </div>
          </>,
        )
      case 'about':
        return display(
          'How Pings works',
          <div className="read">
            <a className="link" href="/seeker" target="_blank" rel="noreferrer">
              Get the Seeker app and watch the demo <ArrowUpRight />
            </a>
            <b>Theses and positions</b>
            <p>
              Share a thesis, compare positions and follow the people behind them. Wallet signatures prove
              control of an address. They don’t verify opinions.
            </p>
            <b>Copy Trade</b>
            <p>
              Compare a sample of public positions from Phoenix and Hyperliquid. Market context comes from
              CoinGecko. Only the trader can explain their reasons. Each copy opens a separate ticket using
              your amount at current prices. Hyperliquid is read-only. Live orders require a Phoenix account
              and your wallet approval. Watching an exit sends an alert and never places a trade.
            </p>
            <b>How trade ideas appear</b>
            <p>
              Pings computes setups from CoinGecko prices and rolling 24h volume. It checks the 9 and 21
              period EMAs, 14 period RSI, recent range and volatility. Breakouts need a volume increase,
              pullbacks need a bounce, and a reversal requires a stretched RSI without a competing signal.
              Some hours have no active setup.
            </p>
            <p>
              TP means take profit. SL means stop loss. Base risk is one standard deviation of price, limited
              to 0.4% to 8%. Each setup adjusts that distance and targets twice the modeled risk. This is
              hypothetical technical analysis.
            </p>
            <b>Two trade modes</b>
            <p>
              Charts and paper trades use CoinGecko spot prices for crypto and tokenized reference prices for
              stocks, ETFs and commodities. Paper trades exclude fees and funding. Live Phoenix orders trade
              perpetual contracts on Solana with liquidation risk. Neither mode gives you ownership of the
              underlying asset. Always review wallet details before signing.
            </p>
            <Credit />
          </div>,
        )
      case 'wallet': {
        const allWallets = installed()
        const wallets = modal.returnTo ? allWallets.filter(canTrade) : allWallets
        const from = scene.current
        const guard = () => {
          if (scene.current !== from) throw Error('Wallet connection closed.')
        }
        return display(
          'Connect a wallet',
          <>
            <p>
              {user?.address
                ? 'Reconnect ' + short(user.address) + '. A different account requires a new sign-in.'
                : 'Sign a message to prove ownership of your Solana address. This is free and moves no funds.'}{' '}
              {user && !user.address
                ? 'Connecting replaces this guest session. Guest activity stays public and you will lose access to it.'
                : 'Each transaction requires separate approval.'}
            </p>
            {wallets.map((w) => (
              <button
                key={w.name}
                className="primary wide"
                disabled={busy}
                onClick={() =>
                  perform(async () => {
                    const s = await signIn(w, session, guard)
                    guard()
                    if (!sameSession(session, s)) {
                      if (session) void api('logout', session, {}).catch(() => {})
                      saveSession(s)
                    }
                    show(modal.returnTo || null)
                    notify('Connected ' + short(s.user.address))
                  })
                }
              >
                <Wallet />
                {w.name} <ArrowRight />
              </button>
            ))}
            {!wallets.length && <BrowserWalletHelp symbol={symbol} loginOnly={!!allWallets.length} />}
            {!modal.returnTo && !user?.address && (
              <button className="secondary wide" onClick={practice}>
                Practice with {user?.name || 'a guest profile'}
              </button>
            )}
            {modal.returnTo?.type === 'trade' && (
              <button className="secondary wide" disabled={busy} onClick={() => show(modal.returnTo!)}>
                Back to ticket
              </button>
            )}
          </>,
        )
      }
      case 'account':
        return display(
          'Your account',
          <>
            {shortcut}
            <p>
              {user?.address
                ? short(user.address) + ' · Wallet verified'
                : 'Guest session on this device. Your handle and activity are public.'}
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                perform(async () => {
                  const r = await send('name', { name: handle })
                  saveSession({ ...session!, user: r.user })
                  show(null)
                  notify('Handle updated')
                })
              }}
            >
              <label>
                Handle
                <input
                  required
                  maxLength={20}
                  minLength={3}
                  value={handle}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
              <button className="secondary wide">Save handle</button>
            </form>
            {user?.address && (
              <button className="secondary wide" onClick={goWallet}>
                Reconnect wallet
              </button>
            )}
            <button
              className="secondary wide"
              onClick={() =>
                perform(async () => {
                  assertSession(session)
                  void api('logout', session, {}).catch(() => {})
                  unlink()
                  saveSession(null)
                  show(null)
                })
              }
            >
              Sign out locally
            </button>
            {!user?.address && <small>Signing out loses access to this guest identity.</small>}
          </>,
        )
      case 'notifications':
        return display(
          'Notifications',
          <>
            <p>Follow traders, watch an exit in Copy Trade or tap the bell on a setup for updates.</p>
            {alerts.length ? (
              alerts.map((a) => (
                <button
                  key={a.id}
                  className="notice"
                  onClick={() =>
                    a.positionId && a.authorId
                      ? visitExit(a)
                      : a.setupId && a.signalId
                        ? visitSignal(a.symbol, a.setupId, a.signalId)
                        : select(a.symbol, a.copyExit ? 'Copy Trade' : 'Strategies')
                  }
                >
                  <span>
                    {a.text} {a.positionId && a.authorId ? <b>Review exit ↗</b> : null}
                  </span>
                  <small>{stamp(a.time)}</small>
                </button>
              ))
            ) : (
              <Empty>No new activity yet.</Empty>
            )}
            {room && (
              <>
                <h3>Watching across markets</h3>
                {room.watching.map((w) => (
                  <button className="notice" key={w} onClick={() => select(w.split('-')[0])}>
                    {w.replace('-', ' · ')} <ArrowRight size={15} />
                  </button>
                ))}
              </>
            )}
          </>,
        )
      case 'sync':
        return display(
          'Share ' + symbol + ' positions',
          <>
            <p>
              Share the open {symbol} positions in {short(user?.address || '')} with everyone. This includes
              positions opened in other Phoenix apps.
            </p>
            <div className="note">
              Your wallet, size, entry, PnL and subsequent changes will be public. Closed positions stay in
              your history.
            </div>
            <button
              className="primary wide"
              onClick={() =>
                perform(async () => {
                  const result = await send('sync', { symbol })
                  show(null)
                  setTab('Positions')
                  notify(
                    result.count
                      ? result.count + ' positions synced'
                      : 'No open positions found for ' + symbol,
                  )
                })
              }
            >
              Confirm and sync
            </button>
          </>,
        )
      case 'publish': {
        const { available, expired } = thesisAttachments(mine, stance, attach)
        return display(
          'New thesis · ' + symbol,
          <>
            <div className="pills large">
              {(['Long', 'Neutral', 'Short'] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    bias(s)
                    link('')
                  }}
                  data-tone={s === 'Neutral' ? undefined : s === 'Long' ? 'gain' : 'loss'}
                  aria-pressed={s === stance}
                >
                  {s}
                </button>
              ))}
            </div>
            <textarea
              autoFocus
              maxLength={1200}
              rows={6}
              placeholder={'What’s your view on ' + symbol + '? What would change your mind?'}
              value={draft}
              onChange={(e) => write(e.target.value)}
            />
            {expired ? (
              <>
                <p className="error" role="alert">
                  The attached position is no longer available.
                </p>
                <button className="secondary wide" onClick={() => link('')}>
                  Remove attachment
                </button>
              </>
            ) : (
              available.length > 0 && (
                <select aria-label="Attach position" value={attach} onChange={(e) => link(e.target.value)}>
                  <option value="">Attach a position (optional)</option>
                  {available.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.mode} · {p.side} · {price(p.entry)} · Open
                    </option>
                  ))}
                </select>
              )
            )}
            <small>
              Public under {user ? '@' + user.name : 'a new guest handle'}. Posted theses are timestamped and
              cannot be edited.
            </small>
            <button
              disabled={busy || expired || !draft.trim()}
              className="primary wide"
              onClick={() =>
                perform(async () => {
                  await send('post', { symbol, side: stance, text: draft, positionId: attach })
                  write('')
                  show(null)
                  setTab('Theses')
                  notify('Thesis published')
                })
              }
            >
              Publish thesis <Send />
            </button>
          </>,
        )
      }
      case 'thread': {
        const t =
          [...(room?.posts || []), ...(room?.strategies || []), ...(profile?.posts || [])].find(
            (t) => t.id === modal.item.id,
          ) || modal.item
        const replaced =
          'reason' in modal.item &&
          !!modal.item.signalId &&
          !room?.strategies.some(
            (s) =>
              s.signalId === ('reason' in modal.item ? modal.item.signalId : '') && s.status === 'Triggered',
          )
        return display(
          'Discussion',
          <>
            {replaced && (
              <div className="note">
                This signal ended.{' '}
                <button className="link" onClick={() => select(symbol)}>
                  See current setups
                </button>
              </div>
            )}
            {'reason' in t
              ? strategy(replaced && 'reason' in modal.item ? modal.item : t, true, replaced)
              : post(t, true)}
            {!replaced && 'reason' in t && t.signalId && (
              <>
                <h3>Open positions on this signal</h3>
                <small>
                  Each count represents distinct accounts. Phoenix positions are verified within three minutes
                  and linked by the trader.
                </small>
                {room?.positions
                  .filter(
                    (p) =>
                      !p.closed &&
                      p.signalId === t.signalId &&
                      (p.mode === 'paper' || Date.now() - (p.verifiedAt || 0) <= 180000),
                  )
                  .map(pos)}
                {mine
                  .filter(
                    (p) =>
                      !p.closed &&
                      p.mode === 'phoenix' &&
                      !p.signalId &&
                      p.opened >= t.started &&
                      p.side === t.side,
                  )
                  .map((p) => (
                    <button
                      className="secondary wide"
                      disabled={busy || !fresh}
                      key={p.id}
                      onClick={() =>
                        perform(async () => {
                          await send('link', {
                            symbol,
                            setupId: t.id,
                            signalId: t.signalId,
                            positionId: p.id,
                          })
                          notify('Position linked')
                        })
                      }
                    >
                      Link Phoenix {p.side.toLowerCase()} at {levelPrice(p.entry)} permanently
                    </button>
                  ))}
                {share}
              </>
            )}
            <h3>Replies · {t.comments.length}</h3>
            {t.comments.map((c) => (
              <div key={c.id} className="reply">
                <div className="flex">
                  {author(c.author)}
                  <small>{age(c.created)}</small>
                </div>
                <p>{c.text}</p>
              </div>
            ))}
            <form
              className="replyBox"
              onSubmit={(e) => {
                e.preventDefault()
                perform(async () => {
                  await send('comment', { thread: t.id, text: comment })
                  reply('')
                })
              }}
            >
              <input
                required
                id="comment"
                maxLength={600}
                placeholder="Write a reply…"
                value={comment}
                onChange={(e) => reply(e.target.value)}
              />
              <button className="primary" aria-label="Send reply" disabled={busy || !comment.trim()}>
                <Send />
              </button>
            </form>
            {'reason' in t && <Timeline history={(room?.history || []).filter((s) => s.setupId === t.id)} />}
          </>,
        )
      }
      case 'exit': {
        const { item: p, thesis } = modal
        const shared = mine.filter((v) => !v.closed && v.symbol === p.symbol)
        const current = shared.filter((v) => !syncDelayed(v)),
          delayed = shared.filter((v) => syncDelayed(v))
        return display(
          p.symbol + ' · Trade closed',
          <>
            <div className="flex">
              {author(p.author)}
              <Direction side={p.side} />
            </div>
            <small>
              {p.mode === 'paper' ? 'Paper · Simulated' : 'Phoenix · Shared position'} · Closed{' '}
              {stamp(p.closed)}
            </small>
            <div className="levels">
              <div>
                <small>Entry</small>
                {levelPrice(p.entry)}
              </div>
              <div>
                <small>Exit</small>
                {levelPrice(p.mark)}
              </div>
              <div data-tone={tone(p.pnl)}>
                <small>USD PnL</small>
                {currency(p.pnl)}
              </div>
            </div>
            {thesis ? (
              <>
                <h3>Original thesis</h3>
                <div className="note">{thesis.text}</div>
                <small>Posted {stamp(thesis.created)}</small>
              </>
            ) : (
              <small>No linked thesis available.</small>
            )}
            <button className="secondary wide" onClick={() => show({ type: 'position', item: p })}>
              See trade history
            </button>
            <h3>Your open {p.symbol} positions</h3>
            {current.length ? (
              current.map(pos)
            ) : (
              <small>No currently confirmed open {p.symbol} positions.</small>
            )}
            {!!delayed.length && (
              <>
                <h3>Awaiting Phoenix sync</h3>
                <small>Check Phoenix for the latest status of these positions.</small>
                {delayed.map(pos)}
              </>
            )}
            <small>Following sends updates. Your trades stay under your control.</small>
          </>,
        )
      }
      case 'position': {
        const p = room?.positions.find((p) => p.id === modal.item.id) || modal.item
        return display(
          p.symbol + ' · ' + p.side,
          <>
            {author(p.author)}
            <p>
              {p.mode === 'paper'
                ? referenceAsset(p.symbol)
                  ? 'Paper trade · Simulated PnL at tokenized reference prices, no costs'
                  : 'Paper trade · Simulated spot PnL, no costs'
                : 'Phoenix perpetual · Last synced ' + stamp(p.verifiedAt || 0)}
            </p>
            <div className="levels">
              <div>
                <small>Entry</small>
                {price(p.entry)}
              </div>
              <div>
                <small>{p.closed ? 'Exit' : 'Mark'}</small>
                {p.mark ? price(p.mark) : 'Pending'}
              </div>
              <div data-tone={p.unpriced ? undefined : tone(p.pnl)}>
                <small>USD PnL</small>
                {syncDelayed(p) ? 'Unverified' : p.unpriced ? 'Pending' : currency(p.pnl)}
              </div>
            </div>
            <p>
              {number(p.size, 6)} {p.symbol} ·{' '}
              {p.closed
                ? 'Closed'
                : syncDelayed(p)
                  ? 'Last synced ' + (p.verifiedAt ? stamp(p.verifiedAt) : 'unknown')
                  : 'Open'}
            </p>
            {p.mode === 'paper' && !!p.leverage && p.leverage > 1 && !!p.sizingUsd && (
              <p className="paperSizing">
                ${number(p.sizingUsd)} × {p.leverage} = ${number(p.entry * p.size)} at entry. Practice only.
                No liquidation, fees or funding simulated.
              </p>
            )}
            {p.setupId && p.target && p.stop ? (
              <p className="positionPlan">
                {p.setupId.split('-')[1]} {p.custom ? '· Edited exits' : ''} ·{' '}
                <span data-tone="gain">TP {levelPrice(p.target)}</span> ·{' '}
                <span data-tone="loss">SL {levelPrice(p.stop)}</span>
              </p>
            ) : null}
            {p.mode === 'phoenix' && p.setupId && <p>Linked by trader · {p.setupId}</p>}
            {p.events.map((e, i) => (
              <div className="event" key={i}>
                {e.text}
                <small>{stamp(e.time)}</small>
              </div>
            ))}
            {!p.closed && p.author.id === user?.id && p.symbol === symbol && (
              <button className="secondary wide" onClick={() => publish(p)}>
                Write a thesis
              </button>
            )}
            {p.mode === 'paper' && !p.closed && p.author.id === user?.id && (
              <button
                className="primary wide"
                disabled={p.unpriced || (p.symbol === symbol && !fresh)}
                onClick={() =>
                  perform(async () => {
                    await send('close', { id: p.id })
                    show(null)
                    notify('Paper position closed')
                  })
                }
              >
                {p.unpriced || (p.symbol === symbol && !fresh)
                  ? 'Waiting for fresh prices'
                  : 'Close paper position'}
              </button>
            )}
            {p.mode === 'phoenix' && !p.closed && p.author.id === user?.id && (
              <button className="primary wide" onClick={openFunds}>
                Manage my Phoenix position
              </button>
            )}
            {p.mode === 'phoenix' && (
              <a
                className="secondary wide"
                href={'https://www.phoenix.trade/markets/' + p.symbol}
                target="_blank"
                rel="noreferrer"
              >
                Manage on Phoenix ↗
              </a>
            )}
          </>,
        )
      }
      case 'history':
        return display(
          modal.item.name + ' · 30d replay',
          <>
            <p>
              This replay includes both long and short triggers for this strategy. It uses hourly CoinGecko{' '}
              {tokenized ? 'tokenized reference' : 'spot'} prices, one position at a time. Each trade exits
              at the first sampled stop or target, or after 12 hours.
            </p>
            <small>
              Hypothetical returns include 0.055% per side for assumed fees and slippage. No leverage, funding
              or intrahour moves. Past returns do not predict future results.
            </small>
            {!replay ? (
              spinner
            ) : (
              <>
                {backtest && <Scorecard stats={backtest.score} />}
                <small>
                  Max drawdown is the largest drop from a peak in compounded closed returns. The model requires a full
                  12-hour window for each entry.
                </small>
                <Returns trades={replay} />
                {replay.toReversed().map((t) => (
                  <div className="event" key={t.ts}>
                    <div>
                      <span className={'side ' + t.side}>{t.side}</span> · {price(t.px)} → {price(t.exit)}
                      <small>
                        {stamp(t.ts)} to {stamp(t.end)}
                      </small>
                    </div>
                    <b data-tone={tone(t.net)}>{percent(t.net)}</b>
                  </div>
                ))}
              </>
            )}
            <Credit />
          </>,
        )
      case 'trade':
        return display(
          (modal.increase ? 'Add to ' : modal.copy ? 'Copy ' : 'Trade ') + symbol,
          room ? (
            <Trade
              key={
                symbol +
                ':' +
                (modal.copy?.id ?? modal.strategy?.signalId) +
                ':' +
                modal.strategy?.entry +
                ':' +
                modal.strategy?.stop +
                ':' +
                modal.strategy?.target
              }
              market={room.market}
              series={room.chart}
              stale={!fresh}
              copy={modal.copy}
              increase={modal.increase}
              strategy={modal.strategy}
              latest={room.strategies.find((s) => s.id === modal.strategy?.id)}
              updateSetup={(s, initialMode, side, initialUsd) =>
                show({ type: 'trade', strategy: s, initialMode, side, initialUsd })
              }
              draft={modal.draft}
              initialSide={modal.side}
              initialMode={modal.initialMode}
              initialUsd={modal.initialUsd}
              session={session}
              send={send}
              onWallet={(draft) =>
                show({ type: 'wallet', returnTo: { ...modal, initialMode: 'phoenix', draft } })
              }
              onPositions={() => {
                show(null)
                enlarge(false)
                setTab('Positions')
                lower.current?.scrollIntoView({ block: 'start' })
              }}
              onDone={() => {
                show(null)
                setTab('Positions')
                notify(
                  modal.copy ? 'Paper copy opened · Close manually in Positions' : 'Paper position opened',
                )
              }}
            />
          ) : offline ? (
            <button className="secondary wide" onClick={refresh}>
              Refresh market
            </button>
          ) : (
            spinner
          ),
        )
      case 'following':
        return display(
          'Following',
          <>
            {room?.following.length ? (
              room.following.map((uid) => <FollowRow key={uid} id={uid} open={profileOf} session={session} />)
            ) : (
              <Empty>
                Open a trader’s profile from Theses or Positions to follow their theses and trades.
              </Empty>
            )}
          </>,
        )
      case 'profile':
      case 'portfolio': {
        if (modal.type === 'portfolio' && !user)
          return display(
            'Portfolio',
            <>
              <p>
                Connect your Solana wallet to manage USDC and Phoenix positions. Closing returns funds to
                Phoenix. Withdraw to move them to your wallet.
              </p>
              {shortcut}
              <button className="secondary wide" onClick={practice}>
                Practice with a guest profile
              </button>
            </>,
          )
        return display(
          modal.type === 'portfolio' ? 'Portfolio' : 'Trader profile',
          <>
            {modal.type === 'portfolio' && (session?.user.address ? myPositions(true) : shortcut)}
            {profile ? (
              <>
                <div className="flex">
                  {author(profile.user)}
                  {profile.user.id !== user?.id ? (
                    <button
                      className="secondary"
                      onClick={() => perform(() => send('follow', { userId: profile.user.id }))}
                    >
                      {profile.following ? 'Unfollow' : 'Follow'}
                    </button>
                  ) : (
                    <button className="secondary" onClick={() => show({ type: 'account' })}>
                      Edit profile
                    </button>
                  )}
                </div>
                <p>
                  {profile.user.address ? short(profile.user.address) + ' · Wallet verified' : 'Guest'} ·{' '}
                  {profile.followers} followers
                </p>
                <RecordSummary record={profile.reputation} />
                <h3>Shared positions · {profile.positions.length}</h3>
                {profile.positions.map(pos)}
                {profile.user.id === user?.id && share}
                <h3>Theses · {profile.posts.length}</h3>
                {profile.posts.map((p) => post(p))}
              </>
            ) : (
              spinner
            )}
          </>,
        )
      }
    }
  }
  const activity = m && (
    <>
      <div className="brief">
        <div className="flex">
          <div className="author">
            <img className="authorMark" src="/pings-symbol.svg" alt="Pings" /> <b>Market pulse</b>
          </div>
          <span className="sub">{age(m.updated)}</span>
        </div>
        <p>
          {m.symbol}
          {tokenized && ' tokenized reference'}{' '}
          {m.change == null ? (
            'is at ' + price(m.price)
          ) : (
            <>
              is{' '}
              <span data-tone={tone(m.change)}>
                {m.change > 0 ? 'up' : m.change < 0 ? 'down' : 'flat'} {number(Math.abs(m.change))}%
              </span>{' '}
              in 24 hours
            </>
          )}
          {m.change != null &&
            m.volume != null &&
            m.volume > 0 &&
            ' on ' + compact(m.volume) + (tokenized ? ' in token volume' : ' in spot volume')}
          .
          {m.mark > 0
            ? ' The Phoenix perpetual mark is ' +
              number(Math.abs(m.mark / m.price - 1) * 100, 2) +
              '% ' +
              (m.mark >= m.price ? 'above' : 'below') +
              (tokenized ? ' the reference.' : ' spot.')
            : ''}
        </p>
        {m.low != null && m.high != null && m.high >= m.low && (
          <>
            <div className="range">
              <i
                data-tone={tone(m.change ?? 0)}
                style={{
                  left: Math.max(0, Math.min(100, ((m.price - m.low) / (m.high - m.low || 1)) * 100)) + '%',
                }}
              />
            </div>
            <div className="flex rangeLabel">
              <span>{price(m.low)}</span>24H RANGE<span>{price(m.high)}</span>
            </div>
          </>
        )}
      </div>
      <div className="tape">
        <div className="sectionTitle">
          <h2>Recent trades</h2>
          <a href={'https://www.phoenix.trade/markets/' + symbol} target="_blank" rel="noreferrer">
            Phoenix <ArrowUpRight />
          </a>
        </div>
        <div className="tapeRow caps">
          <span>Price</span>
          <span>Size ({symbol})</span>
          <span>Time</span>
        </div>
        {tape.length ? (
          tape.map((t, i) => (
            <a
              key={t.transactionSignature + i}
              className="tapeRow"
              title="View this Phoenix fill on Solscan"
              target="_blank"
              rel="noreferrer"
              href={'https://solscan.io/tx/' + t.transactionSignature}
            >
              <span data-tone={tone(+t.baseQty)}>
                {+t.baseQty >= 0 ? <ArrowUpRight /> : <ArrowDownRight />}
                {price(+t.price)}
              </span>
              <span>{Math.abs(+t.baseQty).toLocaleString('en-US', { maximumFractionDigits: 6 })}</span>
              <span>{new Date(t.timestamp).toLocaleTimeString('en-GB')}</span>
            </a>
          ))
        ) : (
          <Empty>No recent Phoenix fills available.</Empty>
        )}
      </div>
    </>
  )
  const community = room && m && (
    <>
      <div className="sectionTitle">
        <h2>{symbol} activity</h2>
        <span className="live">
          <i /> {room.people.length} {room.people.length === 1 ? 'trader' : 'traders'}
        </span>
      </div>
      <button className="prompt" onClick={() => publish()}>
        <PenLine />
        <span>Write a thesis…</span>
        <Plus />
      </button>
      {room.posts.slice(0, 5).map((p) => post(p))}
      {activity}
    </>
  )
  function renderMarkets() {
    return (
      <main className={expanded ? 'expanded' : ''}>
        <aside className="left">
          <div className="sectionTitle">
            <h2>{favOnly ? 'Saved' : 'Markets'}</h2>
            <button
              className="icon"
              aria-label="Show saved markets"
              aria-pressed={favOnly}
              onClick={() => favs(!favOnly)}
            >
              <Star fill={favOnly ? 'white' : 'none'} />
            </button>
          </div>
          <MarketFilters value={category} change={switchCategory} />
          <div className="columnNames">
            <span>Asset</span>
            <span>Price / 24h</span>
          </div>
          <div className="scroll marketList" ref={marketList}>
            {list(visibleMarkets)}
            {!visibleMarkets.length &&
              (favOnly ? (
                <Empty>
                  {saved.length ? 'No saved markets in this category.' : 'Star a market to save it here.'}
                </Empty>
              ) : markets.length ? (
                <Empty>No quotes available in this category.</Empty>
              ) : (
                listStatus
              ))}
          </div>
        </aside>
        <div className="center scroll" ref={col}>
          {room && m ? (
            <div key={symbol} className="enter">
              {!fresh && (
                <div className="note">
                  Showing cached market data. Trading is paused. <button onClick={refresh}>Retry</button>
                </div>
              )}
              <section className="hero">
                <div className="assetHead">
                  <button className="assetPicker" onClick={() => show({ type: 'search' })}>
                    <Token symbol={m.symbol} />
                    <h1>{m.name}</h1>
                    <span>{symbol}</span>
                    <ChevronDown />
                  </button>
                  <button className="icon" onClick={() => saveCoin(symbol)} aria-label="Save market">
                    <Star fill={saved.includes(symbol) ? 'white' : 'none'} />
                  </button>
                </div>
                <Chart
                  series={room.chart}
                  market={m}
                  stale={!fresh}
                  range={displayedRange}
                  setRange={period}
                  expand={expanded}
                  onExpand={() => enlarge(!expanded)}
                  trade={() => openTrade()}
                />
                <EventStrip symbol={m.symbol} open={() => openNews('market')} />
              </section>
              <section className="lower" ref={lower}>
                <div className="tabs">
                  {['Strategies', 'Positions', 'Theses', 'Copy Trade'].map((t) => (
                    <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
                      {t}
                      {t === 'Positions' && !session?.user.address && !!room.positions.length && (
                        <span>{room.positions.filter((p) => !p.closed && !syncDelayed(p)).length}</span>
                      )}
                    </button>
                  ))}
                  <button
                    className="icon"
                    onClick={() => show({ type: 'about' })}
                    aria-label="How Pings works"
                  >
                    <Info />
                  </button>
                </div>
                {!modal && myPositions(false)}
                {tab === 'Strategies' &&
                  (room.strategies.length ? (
                    <div className="ideaSection">
                      <div className="ideaGrid">{activePlans.map((s) => strategy(s))}</div>
                      {!activePlans.length && (
                        <div className="noTrade">
                          <Radar size={23} />
                          <div>
                            <b>No active setup for {symbol}</b>
                            <small>Watch a strategy below for the next signal.</small>
                          </div>
                          <button className="secondary" onClick={() => show({ type: 'opportunities' })}>
                            Explore setups <ArrowRight size={14} />
                          </button>
                        </div>
                      )}
                      <div className="ideaSource">
                        <span>Hourly analysis · {activePlans.length} active</span>
                        <button className="link" onClick={() => show({ type: 'signals' })}>
                          <History /> Signal history
                        </button>
                        <Credit />
                      </div>
                      {waitingPlans.length > 0 && <div className="waitingHeading">Watching for a signal</div>}
                      {waitingPlans.map((s) => strategy(s))}
                    </div>
                  ) : (
                    <Empty>Waiting for more price history.</Empty>
                  ))}
                {tab === 'Positions' && (
                  <>
                    <div className="positionIntro">
                      <span>
                        Public positions · {room.positions.filter((p) => !p.closed && !syncDelayed(p)).length}{' '}
                        open
                      </span>
                      {share}
                    </div>
                    {!room.positions.length && <Empty>No public positions shared for {symbol}.</Empty>}
                    {room.positions.map(pos)}
                  </>
                )}
                {tab === 'Theses' && (
                  <div className="feed">
                    <button className="prompt" onClick={() => publish()}>
                      <PenLine /> Write a thesis <Plus />
                    </button>
                    {room.posts.length ? (
                      room.posts.map((p) => post(p))
                    ) : (
                      <Empty>Be the first to publish a view on {symbol}.</Empty>
                    )}
                    <section className="mobileActivity">
                      <div className="sectionTitle">
                        <h2>Market activity</h2>
                      </div>
                      {activity}
                    </section>
                  </div>
                )}
                {tab === 'Copy Trade' && (
                  <CopyTrade
                    market={m}
                    session={session}
                    stale={!fresh}
                    paused={!!modal}
                    send={send}
                    review={(copy, initialMode) => show({ type: 'trade', copy, initialMode })}
                    profile={(id) => show({ type: 'profile', id })}
                    notify={notify}
                  />
                )}
              </section>
            </div>
          ) : offline ? (
            <Empty>
              <p>{offline}</p>
              <button className="secondary" onClick={refresh}>
                Retry
              </button>
            </Empty>
          ) : (
            spinner
          )}
        </div>
        <aside className="rightCol scroll">{community}</aside>
      </main>
    )
  }
  return (
    <EventCalendar active={page === 'Markets'}>
      {intro && <Intro />}
      <header>
        <button onClick={openHome} aria-label="Pings home">
          <Logo />
        </button>
        <nav>
          {[
            ['Home', Orbit],
            ['Markets', ChartCandlestick],
            ['Opportunities', Radar],
            ['News', Newspaper],
            ['Callouts', Megaphone],
            ['Following', UsersRound],
            ['Portfolio', Layers],
          ].map(([t, I]) => (
            <button
              key={String(t)}
              className={t === activePage ? 'active' : ''}
              aria-current={t === activePage ? 'page' : undefined}
              onClick={() => {
                if (t === 'Home') return openHome()
                if (t === 'News') return openNews('all')
                if (t === 'Callouts') return openCallouts()
                if (t === 'Markets') {
                  if (news && marketRoute.current) return returnToMarket(marketRoute.current)
                  if (callouts) return select(callouts.symbol || symbol, 'Strategies', 'All')
                  if (news || home) return select(news?.market ?? symbol, 'Strategies', 'All')
                  return select(symbol)
                }
                show({
                  type:
                    t === 'Opportunities' ? 'opportunities' : t === 'Portfolio' ? 'portfolio' : 'following',
                })
              }}
            >
              <I size={16} />
              {String(t)}
            </button>
          ))}
        </nav>
        <button className="find" aria-label="Search markets" onClick={() => show({ type: 'search' })}>
          <Search />
          <span>Search markets</span>
          <kbd>⌘ K</kbd>
        </button>
        <button
          className="icon alertBtn"
          aria-label="Notifications"
          onClick={() => {
            const time = Date.now()
            save('read:' + user?.id, time)
            read(time)
            show({ type: 'notifications' })
          }}
        >
          <Bell />
          {alerts.some((a) => a.time > readAt) && <i />}
        </button>
        {user && (
          <button className="avatarBtn" onClick={() => show({ type: 'portfolio' })}>
            <Badge user={user} />
          </button>
        )}
        <button
          className="primary connect"
          onClick={() => show({ type: user?.address ? 'account' : 'wallet' })}
        >
          <Wallet />
          {user?.address ? short(user.address) : 'Connect wallet'}
        </button>
      </header>
      {home ? (
        <HomePage
          notice={flash}
          markets={markets}
          paused={!!modal}
          busy={busy}
          saved={saved}
          toggleSaved={saveCoin}
          visit={(asset, nextTab) => select(asset, nextTab, 'All')}
          news={(asset) => openNews('market', asset)}
          callouts={openCallouts}
          trade={tradeFromHome}
          review={(asset, setup) => visitSignal(asset, setup.id, setup.signalId, undefined, setup)}
          onIntentChange={invalidateHomeIntent}
        />
      ) : callouts ? (
        <CalloutsPage
          scope={callouts}
          changeScope={setPage}
          visit={(asset) => select(asset, 'Strategies', 'All')}
        />
      ) : news ? (
        <NewsPage
          scope={news}
          changeScope={setPage}
          callouts={openCallouts}
          markets={markets}
          stale={listUnavailable}
          visit={select}
          actions={{
            viewer: user?.id,
            watching: room?.watching ?? [],
            busy,
            review: visitSignal,
            submit: submitNews,
            positions: () => show({ type: 'portfolio' }),
            notify,
          }}
        />
      ) : (
        renderMarkets()
      )}
      <footer>
        <span className="live">
          <i />
          {(overview ? listUnavailable : offline || (room && !fresh))
            ? 'Cached'
            : (overview ? markets.some((market) => currentMark(market)) : m?.mark)
              ? 'Phoenix connected'
              : 'Connecting to Phoenix'}
        </span>
        <span className="footerText">Solana mainnet</span>
        <a className="link" href="/demo" target="_blank" rel="noreferrer">
          Demo <ArrowUpRight />
        </a>
        <a className="link" href="/seeker" target="_blank" rel="noreferrer">
          Seeker app <ArrowUpRight />
        </a>
        <Credit />
        <button className="link" onClick={() => show({ type: 'about' })}>
          <Info />
          About
        </button>
      </footer>
      {renderDialog()}
      {flash && (
        <div role="status" className="toast">
          {flash}
        </div>
      )}
    </EventCalendar>
  )
}
function Credit() {
  return (
    <a className="credit" target="_blank" rel="noreferrer" href="https://www.coingecko.com/en/api">
      Data by CoinGecko API <ArrowUpRight />
    </a>
  )
}
function FollowRow({ id, open, session }: { id: string; open: (u: User) => void; session: Session | null }) {
  const [p, set] = useState<Profile>()
  useEffect(() => {
    api<Profile>('profile/' + id, session)
      .then(set)
      .catch(() => {})
  }, [id, session])
  return p ? (
    <button className="notice" onClick={() => open(p.user)}>
      <Badge user={p.user} />@{p.user.name}
      <span>{p.positions.filter((x) => !x.closed && !syncDelayed(x)).length} open</span>
    </button>
  ) : null
}
createRoot(document.getElementById('root')!).render(<App />)
