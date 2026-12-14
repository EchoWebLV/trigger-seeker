import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { currentSource, currentSpot, type CopyItem } from './copy'
import { ExitChart, Projection } from './ExitChart'
import { EventStrip } from './News'
import {
  currentMark,
  marketEstimate,
  marketLotsFor,
  marketPrices,
  marketStopPct,
  riskSize,
  validLevels,
  validMarketLevels,
  requireFreshMark,
} from './risk'
import { maxSizingLeverage, validSizing, type SizingConfig } from './phoenixSizing'
import {
  currentExposure,
  exposureWindow,
  newestExposure,
  newestSizing,
  orderSizing,
  requirePaperSizing,
  requirePreviewSizing,
  reviewChange,
  sizingIssue,
  type Exposure,
} from './leverage'
import { CrossEstimate, LeverageControl, StopWarning, useTicketData } from './leverageControls'
import { LeverageSuggestion } from './LeverageSuggestion'
import { Scorecard } from './Scorecard'
import { allowsGuide, readGuide } from './guide'
import { AccountLink, PhoenixPanel } from './Phoenix'
import { pendingFunds, usePhoenixAccount, useReceipt, withWalletLock } from './phoenixAccount'
import { canClose, currentAccount, shortfall, type Holding, type PhoenixAccount } from './funds'
import { HoldingPnl } from './HoldingPnl'
import { orderLookup, readOrderReceipt, type OrderReceipt } from './marketReceipt'
import { OrderStatus } from './OrderStatus'
import './leverage.css'
import { categoryOf, liveRestriction, ownershipLabel } from './markets'
import { ArrowUpRight, ShieldCheck } from 'lucide-react'
import {
  api,
  activeSession,
  assertSession,
  currency,
  levelPrice,
  number,
  sameSession,
  short,
  walletConnected,
  sendOrder,
  save,
  type Market,
  type Side,
  type Setup,
  type Session,
  type Preview,
} from './model'

export type TradeDraft = {
  execution: 'market' | 'limit'
  order: string
  leverage: number
  side: Side
  budget: string
  riskMode: boolean
  entry: string
  stop: string
  target: string
}
type Props = {
  series: [number, number][]
  market: Market
  stale: boolean
  copy?: CopyItem
  increase?: { address: string; holding: Holding }
  strategy?: Setup
  latest?: Setup
  updateSetup: (s: Setup | undefined, mode: 'paper' | 'phoenix', side: Side, amount: string) => void
  draft?: TradeDraft
  initialSide?: Side
  initialMode?: 'paper' | 'phoenix'
  initialUsd?: number | string
  session: Session | null
  send: <T>(path: string, body: object, guard?: () => void) => Promise<T>
  onWallet: (draft: TradeDraft) => void
  onPositions: () => void
  onDone: () => void
}
type Approval = { preview: Preview; exposure?: Exposure; revoked?: boolean }
type Panel = 'overview' | 'register' | 'deposit' | Holding
type Outcome = 'confirmed' | 'failed'
// A receipt is only familiar within the session that displayed it. Nothing
// here survives a reload, can establish settlement, or authorizes a trade.
const seenOrders = new WeakMap<Session, Map<string, { version: string; outcome: Outcome }>>()

function matchesSetup(strategy: Setup, latest?: Setup, now = Date.now()) {
  return (
    strategy.status === 'Triggered' &&
    !!strategy.signalId &&
    latest?.status === 'Triggered' &&
    latest.id === strategy.id &&
    latest.side === strategy.side &&
    latest.signalId === strategy.signalId &&
    strategy.expires > now &&
    latest.expires > now &&
    latest.entry === strategy.entry &&
    latest.target === strategy.target &&
    latest.stop === strategy.stop
  )
}

function defaultExits(base: number, side: Side) {
  const d = side === 'Long' ? 1 : -1
  return {
    stop: +(base * (1 - 0.02 * d)).toPrecision(6),
    target: +(base * (1 + 0.04 * d)).toPrecision(6),
  }
}

export function Trade({
  market: m,
  series,
  stale,
  copy,
  increase,
  strategy,
  latest,
  updateSetup,
  initialSide,
  initialMode = 'phoenix',
  initialUsd = 10,
  draft,
  session,
  send,
  onWallet,
  onPositions,
  onDone,
}: Props) {
  const mounted = useRef(false)
  const marketState = useRef({ m, stale })
  useLayoutEffect(() => {
    marketState.current = { m, stale }
  }, [m, stale])
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const user = session?.user
  const tokenized = categoryOf(m) !== 'Crypto'
  const restriction = liveRestriction(m)
  const [setupRejected, rejectSetup] = useState(false)
  const changed = !!strategy && (setupRejected || !matchesSetup(strategy, latest))
  const [mode, choose] = useState(restriction && !draft && !increase ? 'paper' : initialMode)
  const [execution, setExecution] = useState(draft?.execution ?? 'market')
  const live = mode === 'phoenix'
  const marketOrder = live && execution === 'market'
  const [side, direct] = useState<Side>(copy?.side || strategy?.side || draft?.side || initialSide || 'Long')
  const [sourceRejected, rejectSource] = useState(false)
  const [order, amount] = useState(draft?.order ?? String(initialUsd))
  const [leverage, setLeverage] = useState(draft?.leverage ?? 1)
  const [riskMode, setRiskMode] = useState(draft?.riskMode ?? false)
  const [budget, setBudget] = useState(draft?.budget ?? '5')
  const [entry, limit] = useState(draft?.entry ?? String(strategy?.limit || m.mark || m.price))
  const defaults = defaultExits(+entry, side)
  const [stop, cut] = useState(draft?.stop ?? String(strategy?.stop || defaults.stop))
  const [target, take] = useState(draft?.target ?? String(strategy?.target || defaults.target))
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const [lockedMark, lockMark] = useState<number>()
  const marketIntent = useRef<{
    draft: string
    revoked: boolean
    market: Market
    exposure: Exposure
    entryUsd?: number
  } | null>(null)
  const [approval, accept] = useState<Approval>()
  const [error, warn] = useState('')
  const receiptKey = 'pending:' + user?.address + ':' + m.symbol
  const [openedAt] = useState(Date.now)
  const [verifiedOrder, verifyOrder] = useState<string>()
  const [clearing, setClearing] = useState(false)
  const clearingOrder = useRef(false)
  const [lastOrder, setLastOrder] = useState<{ session: Session; outcome: Outcome }>()
  const [temporary, keepTemporary] = useState<{ key: string; saved: string; value: OrderReceipt }>()
  // Earlier versions stored just a signature or 'pending'. Start their wait at reopen.
  const {
    marker: stored,
    version: storedVersion,
    unavailable,
  } = user?.address ? readOrderReceipt(receiptKey) : { marker: null, version: 'null' }
  const unsaved = temporary?.key === receiptKey && temporary.saved === storedVersion
  const marker = unsaved ? temporary.value : stored
  const sent = !!marker
  const marketReceipt = typeof marker === 'object' && marker?.execution === 'market'
  const lookup = orderLookup(marker)
  const started =
    marker && typeof marker === 'object' && Number.isSafeInteger(marker.started) && marker.started > 0
      ? marker.started
      : openedAt
  const orderVersion = unsaved ? JSON.stringify(marker) : storedVersion
  // Capture eligibility once, before this ticket can send anything or show a
  // first-time result. A new marker while the sheet is open always needs review.
  const [previous, setPrevious] = useState(() => {
    const seen = session && seenOrders.get(session)?.get(receiptKey)
    if (seen?.version === orderVersion) return { ...seen, session }
  })
  function recordOrder(value: OrderReceipt | null) {
    save(receiptKey, value)
    window.dispatchEvent(new Event('triggerFundsChanged'))
  }
  const exact = (value: number) => '$' + value.toLocaleString('en-US', { maximumFractionDigits: 12 })
  const [preview, set] = useState<Preview>()
  const [time, tick] = useState(Date.now())
  const wallet = !!session?.user.address
  const connect = () => onWallet({ execution, order, leverage, side, budget, riskMode, entry, stop, target })
  const [panel, manage] = useState<Panel>()
  const receiptStatus = useReceipt(session, busy ? undefined : lookup, orderVersion)
  const uncertain = sent && !busy && receiptStatus.state === 'unknown'
  const settled =
    receiptStatus.state === 'confirmed' || receiptStatus.state === 'failed' ? receiptStatus.state : undefined
  const snapshot = usePhoenixAccount((live || sent) && wallet ? session : null)
  const { refreshAfterReceipt, snapshotId } = snapshot
  // Neither the account seen before wallet handoff nor the one seen while
  // checking a receipt can stand in for a read after settlement.
  const readVersion = sent && !busy ? (settled ? 'settled:' : 'returned:') + orderVersion : ''
  const [orderRead, setOrderRead] = useState<{ version: string; id: number }>()
  useLayoutEffect(() => {
    if (readVersion) setOrderRead({ version: readVersion, id: refreshAfterReceipt() })
  }, [readVersion, refreshAfterReceipt])
  const awaitingRead =
    sent && (!readVersion || orderRead?.version !== readVersion || snapshotId < orderRead.id)
  const funds = awaitingRead ? { ...snapshot, loading: true, account: undefined } : snapshot
  const { account, pending } = funds
  const holding = account?.positions.find((p) => p.symbol === m.symbol)
  const holdingSide = holding && (holding.netBaseLots > 0 ? 'Long' : 'Short')
  const opposite = marketOrder && !!holdingSide && holdingSide !== side
  // An Add ticket is scoped to the original wallet, instrument and signed size.
  // An empty account must never turn this into an order to open a new position.
  function sameHolding(a: PhoenixAccount) {
    if (!increase) return true
    const expected = increase.holding
    const item = a.positions.find((p) => p.symbol === expected.symbol)
    return (
      marketOrder &&
      a.address === increase.address &&
      expected.symbol === m.symbol &&
      !!item &&
      canClose(item) &&
      item.netBaseLots === expected.netBaseLots &&
      item.entryUsd === expected.entryUsd &&
      side === (item.netBaseLots > 0 ? 'Long' : 'Short')
    )
  }
  const [addExpired, expireAdd] = useState(false)
  const changedHolding =
    !!increase && (addExpired || increase.address !== user?.address || (!!account && !sameHolding(account)))
  useLayoutEffect(() => {
    if (changedHolding) expireAdd(true)
  }, [changedHolding])
  const wait = Math.max(0, Math.ceil((started + 90_000 - Date.now()) / 1000))
  const canVerify = uncertain && !unavailable && !!account && wait === 0
  const canClear =
    (!!settled && !!account) || (canVerify && (marketReceipt || verifiedOrder === orderVersion))
  const reopening =
    !!previous &&
    previous.session === session &&
    previous.version === orderVersion &&
    !unsaved &&
    !pending &&
    !panel &&
    (receiptStatus.state === 'checking' || (settled === previous.outcome && (!!account || funds.loading)))
  useEffect(() => {
    if (reopening) {
      if (settled && account) void clearOrder(true)
      return
    }
    // Pending, changed and unavailable results stay on the receipt, even
    // when a later poll on this same ticket succeeds.
    if (previous) setPrevious(undefined)
    if (!session || !marketReceipt || !settled || !account || unsaved || panel || document.hidden) return
    const seen = seenOrders.get(session) ?? new Map()
    seen.set(receiptKey, { version: orderVersion, outcome: settled })
    seenOrders.set(session, seen)
  }, [
    reopening,
    previous,
    session,
    receiptKey,
    orderVersion,
    marketReceipt,
    settled,
    account,
    unsaved,
    panel,
  ])
  const [rawConfig, publishConfig] = useTicketData<SizingConfig>(
    sent ? null : 'sizing/' + m.symbol,
    session,
    30_000,
    newestSizing,
  )
  const [rawExposure, publishExposure] = useTicketData<Exposure>(
    live && wallet && account?.registered && account.collateralUsd > 0 && !restriction && !sent && !panel
      ? 'exposure/' + m.symbol
      : null,
    session,
    10_000,
    newestExposure,
  )
  const config = validSizing(rawConfig, m.symbol) ? rawConfig : undefined
  const exposure = currentExposure(rawExposure, m.symbol) ? rawExposure : undefined
  const exposureStatus =
    rawExposure === undefined
      ? 'Checking Phoenix cross collateral…'
      : (rawExposure && Date.now() - rawExposure.asOf >= exposureWindow
          ? 'Cross account data is stale. '
          : 'Cross account unavailable. ') +
        (marketOrder ? 'Waiting for fresh positions.' : 'Only 1× sizing is available.')
  const current = useRef({ config, exposure, session, latest, account })
  useLayoutEffect(() => {
    current.current = { config, exposure, session, latest, account }
  }, [config, exposure, session, latest, account])
  const firstRender = useRef(true)
  useLayoutEffect(() => {
    set(undefined)
    accept(undefined)
    if (!firstRender.current) setLeverage(1)
    firstRender.current = false
  }, [m.symbol, wallet ? session.token : null, user?.address || ''])
  // A session closing mid-review invalidates the preview. Keep the chosen mode
  // until the trader explicitly selects paper, even if an order was in flight.
  useLayoutEffect(() => {
    if (restriction) {
      set(undefined)
      accept(undefined)
    }
  }, [restriction])
  const exits = live || !!strategy
  const risk = exits && !marketOrder && riskMode
  const reference = marketOrder ? (lockedMark ?? m.mark) : live ? +entry : m.price
  const prices = marketOrder ? marketPrices(m.symbol, side, reference) : null
  const sizing = risk
    ? { usd: riskSize(+budget, reference, +stop), riskUsd: +budget }
    : orderSizing(+order, leverage)
  const { usd } = sizing
  const overCollateral = live && wallet && !!exposure && +order > exposure.collateralUsd
  const accountLimited = live && wallet && (!exposure || overCollateral)
  const exactLots = marketOrder ? marketLotsFor(m.symbol, side, reference, +order) : undefined
  const maximum =
    config && !risk && !accountLimited
      ? maxSizingLeverage(config, +order, reference, side, live, exposure?.netBaseLots, exactLots)
      : 1
  const invalid =
    exits &&
    !(marketOrder
      ? validMarketLevels(m.symbol, side, reference, +stop, +target)
      : validLevels(side, reference, +stop, +target))
  const oversized = usd < 1 || usd > (live ? 100000 : 1000000) || !Number.isFinite(usd)
  const estimate =
    !oversized && prices && exactLots
      ? marketEstimate(m.symbol, prices.entry, exactLots(leverage), +stop, +target)
      : null
  const projection = marketOrder
    ? estimate
    : { entry: reference, target: +target, stop: +stop, size: usd / reference }
  const sizingAmount = risk || oversized ? 0 : (sizing.sizingUsd ?? usd)
  const missing = (a: PhoenixAccount) => shortfall(sizingAmount, a.availableUsd)
  const needsDeposit = (a: PhoenixAccount) => !a.collateralUsd || !a.availableUsd || missing(a) > 0
  const suggested = account ? missing(account) : 0
  const connected = wallet && walletConnected(session.user.address)
  function fundingStep() {
    if (!live) return ''
    if (!wallet) return 'Connect wallet'
    if (pending) return 'Check previous transaction'
    if (!connected) return 'Reconnect wallet'
    if (!account) return funds.loading ? 'Checking Phoenix…' : 'Refresh Phoenix account'
    if (opposite) return ''
    if (!account.registered) return 'Set up Phoenix'
    if (needsDeposit(account)) return 'Deposit ' + (suggested ? suggested + ' ' : '') + 'USDC'
    return !account.walletSol ? 'Check wallet SOL' : ''
  }
  const step = fundingStep()
  function accountPosition(a?: PhoenixAccount) {
    return a?.positions.find((holding) => holding.symbol === m.symbol)?.netBaseLots ?? 0
  }
  function requireFunded(a = current.current.account) {
    if (
      !user?.address ||
      !walletConnected(user.address) ||
      pendingFunds(user.address) ||
      !currentAccount(a, user.address) ||
      !a.registered ||
      !a.walletSol ||
      needsDeposit(a)
    )
      throw Error('Your Phoenix account changed. Check available funds and review again.')
    if (marketOrder) {
      const currentHolding = a.positions.find((p) => p.symbol === m.symbol)
      const intent = marketIntent.current
      if (
        !intent ||
        (currentHolding?.netBaseLots ?? 0) !== intent.exposure.netBaseLots ||
        currentHolding?.entryUsd !== intent.entryUsd
      )
        throw Error('Your open position changed. Check your Phoenix account again.')
    }
    if (changedHolding || !sameHolding(a))
      throw Error('Your position changed. Return to Positions and start again.')
  }
  function openPanel(page: Panel) {
    set(undefined)
    accept(undefined)
    warn('')
    manage(page)
  }
  function leverageNotice() {
    if (live && wallet && !account)
      return funds.loading ? 'Checking Phoenix…' : 'Only 1× sizing is available until your balance refreshes.'
    if (live && wallet && account && (!account.registered || !account.collateralUsd))
      return 'Leverage stays at 1× until you fund your Phoenix account.'
    if (!config)
      return rawConfig === undefined
        ? 'Checking market limits…'
        : marketOrder
          ? 'Market limits unavailable. Waiting for fresh limits.'
          : 'Market limits unavailable. Only 1× sizing is available.'
    if (overCollateral)
      return marketOrder
        ? 'Amount exceeds your cross collateral. Check your Phoenix account.'
        : 'Sizing amount exceeds your cross collateral. Only 1× sizing is available.'
    if (accountLimited) return ''
    if (maximum === 1 && !oversized && !invalid) return 'Only 1× is available for this position size.'
    return live && !wallet ? 'Estimated market limit before account checks.' : ''
  }
  const params = {
    ...(marketOrder ? { execution: 'market' as const } : {}),
    ...(copy ? { copyId: copy.id } : {}),
    ...sizing,
    ...(strategy
      ? {
          setupId: strategy.id,
          signalId: strategy.signalId,
          originalEntry: strategy.entry,
          originalStop: strategy.stop,
          originalTarget: strategy.target,
        }
      : {}),
  }
  const request = {
    ...params,
    address: user?.address || '',
    symbol: m.symbol,
    side,
    entry: reference,
    stop: +stop,
    target: +target,
  }
  const issue =
    (opposite ? 'Close the opposite position before opening this side.' : '') ||
    sizingIssue(request, config, live, exposure) ||
    (marketOrder && exposure && account && accountPosition(account) !== exposure.netBaseLots
      ? 'Waiting for your latest Phoenix position.'
      : '')
  const blocked = !!issue && (!live || wallet)
  const approved = !!approval && approval.preview === preview && !approval.revoked
  const accountChange = preview && exposure ? reviewChange(preview, exposure, approval?.exposure) : ''
  const expires =
    preview && sizing.leverage && preview.exposure
      ? Math.min(preview.expires, preview.exposure.asOf + exposureWindow)
      : preview?.expires
  const remaining = expires && !accountChange ? Math.max(0, Math.floor((expires - time) / 1000)) : 0
  useEffect(() => {
    if (sent) return
    const id = setInterval(() => tick(Date.now()), preview ? 500 : 1000)
    return () => clearInterval(id)
  }, [preview, sent])
  const copyExpired = !!copy && (sourceRejected || !currentSource(copy, m.symbol))
  const priceStale =
    stale ||
    !navigator.onLine ||
    !currentSpot(m) ||
    (marketOrder && (m.liveEnabled !== true || !currentMark(m))) ||
    (!!copy && live && !currentMark(m))
  const stopPct = prices ? marketStopPct(m.symbol, reference, prices.entry, +stop) : 0
  function ticketGuide() {
    if (
      !strategy ||
      !latest ||
      !latest.leverageGuide ||
      changed ||
      copy ||
      risk ||
      busy ||
      panel ||
      preview ||
      sent
    )
      return
    const now = Date.now()
    if (
      strategy.status !== 'Triggered' ||
      !matchesSetup(strategy, latest, now) ||
      (!marketOrder && strategy.limit !== latest.limit) ||
      side !== latest.side ||
      (!marketOrder && +entry !== latest.limit) ||
      +stop !== latest.stop ||
      +target !== latest.target ||
      restriction ||
      m.liveEnabled !== true ||
      stale ||
      !navigator.onLine ||
      !currentSpot(m, now) ||
      !currentMark(m, now) ||
      (!marketOrder && Math.abs(1 - latest.limit / m.mark) >= 0.15) ||
      (!marketOrder && (side === 'Long' ? latest.limit > m.mark : latest.limit < m.mark))
    )
      return
    const guide = readGuide(latest, m.symbol, m.price, now)
    if (!guide?.leverage || guide.leverage > maximum) return
    if (
      marketOrder &&
      (!prices ||
        invalid ||
        stopPct * guide.leverage > 6 + 1e-10 ||
        (exposure && accountPosition(account) !== exposure.netBaseLots) ||
        (wallet &&
          sizingIssue({ ...request, ...orderSizing(+order, guide.leverage) }, config, true, exposure, now)))
    )
      return
    if (
      live &&
      wallet &&
      (step ||
        !currentAccount(account, session.user.address, now) ||
        // An oversized current order suppresses its deposit step. Check the candidate independently.
        shortfall(+order, account.availableUsd) > 0 ||
        !currentExposure(exposure, m.symbol, now) ||
        +order > exposure.collateralUsd ||
        !walletConnected(session.user.address) ||
        pendingFunds(session.user.address))
    )
      return
    return allowsGuide(
      latest,
      config,
      +order,
      live,
      exposure?.netBaseLots ?? 0,
      now,
      m.price,
      marketOrder ? reference : undefined,
    )
      ? guide
      : undefined
  }
  const guide = ticketGuide()
  // A poll can revoke consent while a separate final check is still in flight.
  // Clearing approval also prevents a later recovery from reviving that consent.
  const approvedReview = useRef<Approval | undefined>(undefined)
  const canApprove = !!(
    preview &&
    remaining &&
    !blocked &&
    !changed &&
    !copyExpired &&
    !priceStale &&
    !restriction &&
    !step &&
    !sent &&
    !panel
  )
  useLayoutEffect(() => {
    approvedReview.current = approved && canApprove ? approval : undefined
    // Keep the warning visible until refresh, even after consent was revoked.
    if (!canApprove && approval && !approval.revoked) accept({ ...approval, revoked: true })
  }, [approval, approved, canApprove])
  // Bind the in-flight check to the tap. A poll can invalidate it, but a
  // subsequent poll, login or return to this tab cannot authorize a retry.
  const draftKey = JSON.stringify([mode, execution, order, leverage, entry, stop, target, request])
  useLayoutEffect(() => {
    const intent = marketIntent.current
    if (!intent || intent.revoked) return
    if (
      intent.draft !== draftKey ||
      changedHolding ||
      !marketOrder ||
      sent ||
      panel ||
      step ||
      changed ||
      priceStale ||
      copyExpired ||
      invalid ||
      oversized ||
      blocked
    ) {
      intent.revoked = true
      return
    }
    try {
      requireActiveReview()
    } catch {
      intent.revoked = true
    }
  })
  useEffect(() => {
    const cancel = () => {
      if (marketIntent.current) marketIntent.current.revoked = true
    }
    const hide = () => {
      if (document.hidden) cancel()
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', cancel)
    window.addEventListener('offline', cancel)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', cancel)
      window.removeEventListener('offline', cancel)
    }
  }, [])

  function requireActiveReview() {
    if (!mounted.current) throw Error('The review was closed.')
    const { m: market, stale: delayed } = marketState.current
    if (market.symbol !== m.symbol || (live && !sameSession(session, current.current.session)))
      throw Error('The market or account changed. Review this ticket again.')
    if (live) {
      assertSession(session)
      requireFunded()
      if (readOrderReceipt(receiptKey).marker)
        throw Error('A previous order may still be pending. Check Phoenix first.')
    }
    if (delayed || !navigator.onLine || !currentSpot(market)) throw Error('Waiting for fresh prices.')
    const reason = live && liveRestriction(market)
    if (reason) throw Error(reason)
    if (strategy && !matchesSetup(strategy, current.current.latest))
      throw Error('This setup changed. Choose a fresh card before continuing.')
    if (marketOrder) {
      const intent = marketIntent.current
      if (
        !intent ||
        intent.revoked ||
        intent.draft !== draftKey ||
        document.hidden ||
        market.liveEnabled !== true ||
        !currentMark(intent.market) ||
        !prices ||
        !currentExposure(intent.exposure, m.symbol)
      )
        throw Error('The ticket changed or expired. Check your order again.')
      requireFreshMark({ ...request, limit: prices.limit }, market)
      const next = current.current.exposure
      const change = next && reviewChange({ ...request, exposure: intent.exposure }, next)
      if (change) throw Error(change)
    }
    if ((marketOrder || sizing.leverage) && (!live || wallet)) {
      const problem = sizingIssue(
        { ...request, entry: live ? reference : market.price },
        current.current.config,
        live,
        current.current.exposure,
      )
      if (problem) throw Error(problem)
    }
    if (copy && (sourceRejected || copy.side !== side || !currentSource(copy, market.symbol)))
      throw Error('Choose a fresh position from Copy Trade.')
  }

  function switchSide(d: Side) {
    if (d === side) return
    const reset = defaultExits(reference, d)
    cut(marketOrder ? String(reset.stop) : target)
    take(marketOrder ? String(reset.target) : stop)
    direct(d)
    warn('')
  }

  async function getQuote() {
    requireActiveReview()
    const result = await api<Preview>('preview', session, {
      symbol: m.symbol,
      side,
      ...params,
      entry: reference,
      stop: +stop,
      target: +target,
    })
    const { checkedOrder } = await import('./order')
    requireActiveReview()
    checkedOrder(result, request)
    requirePreviewSizing(request, result, current.current.config)
    if (marketOrder && result.exposure) {
      const change = reviewChange({ ...request, exposure }, result.exposure)
      if (change) throw Error(change)
    }
    if (result.exposure) publishExposure(result.exposure)
    return result
  }

  async function openLive(address: string, quote: Preview) {
    const checkExposure = marketOrder || !!sizing.leverage
    const atConsent = marketOrder ? exposure : approval?.exposure
    if ((!marketOrder && (!approval || !approved)) || (checkExposure && !atConsent))
      throw Error('Please confirm the risk first.')
    const fresh = await api<import('./model').Room>('room/' + m.symbol + '?range=1M', session)
    requireActiveReview()
    const reason = liveRestriction(fresh.market)
    if (reason) throw Error(reason)
    if (fresh.stale || !currentSpot(fresh.market) || (marketOrder && fresh.market.liveEnabled !== true))
      throw Error('Waiting for fresh prices.')
    const checkPrice = () => {
      if (marketOrder) requireFreshMark({ ...request, limit: quote.limit }, fresh.market)
      requireFreshMark(quote, fresh.market, Date.now(), reference)
    }
    checkPrice()
    const freshSetup = strategy && fresh.strategies.find((s) => matchesSetup(strategy, s))
    if (strategy && !freshSetup) throw Error('This setup changed. Choose a fresh card before signing.')
    if (copy) {
      const checked = await api<{ ok: boolean }>(
        'copy-check/' + m.symbol + '?id=' + encodeURIComponent(copy.id),
        session,
      )
      requireActiveReview()
      if (checked.ok !== true)
        throw Object.assign(Error('The source could not be verified.'), { status: 409 })
    }
    const [freshAccount, latestExposure, latestConfig] = await Promise.all([
      funds.refresh(),
      checkExposure
        ? api<Exposure>('exposure/' + m.symbol, session).catch((error) => {
            publishExposure(null)
            throw error
          })
        : undefined,
      checkExposure
        ? api<SizingConfig>('sizing/' + m.symbol, session).catch((error) => {
            publishConfig(null)
            throw error
          })
        : undefined,
    ])
    if (checkExposure) {
      publishExposure(latestExposure ?? null)
      publishConfig(latestConfig ?? null)
    }
    const checkReview = () => {
      requireActiveReview()
      if (!freshAccount) throw Error('Could not verify available funds. Review your account again.')
      requireFunded(freshAccount)
      if ((!marketOrder && approvedReview.current !== approval) || quote.expires <= Date.now())
        throw Error('Your review changed or expired. Review the order again.')
      if (strategy && !matchesSetup(strategy, freshSetup))
        throw Error('This setup expired. Choose a fresh card before signing.')
      requirePreviewSizing(request, quote, current.current.config)
      if (checkExposure) {
        for (const snapshot of [current.current.exposure, latestExposure]) {
          const rounded = { ...quote, exposure: snapshot }
          requirePreviewSizing(request, rounded, current.current.config)
          requirePreviewSizing(request, rounded, latestConfig)
          const problem = snapshot && reviewChange(quote, snapshot, atConsent)
          if (problem) throw Error(problem)
        }
      }
      if (!currentSpot(fresh.market)) throw Error('Waiting for fresh prices.')
      checkPrice()
      if (marketOrder) requireFreshMark(quote, marketState.current.m, Date.now(), reference)
    }
    checkReview()
    await withWalletLock(address, async () => {
      const tracked = { id: crypto.randomUUID(), started: Date.now(), execution: quote.execution }
      await sendOrder(
        quote,
        request,
        () => {
          checkReview()
          recordOrder(tracked)
          set(undefined)
          accept(undefined)
        },
        (result) => {
          const { marker: previous, version } = readOrderReceipt(receiptKey)
          if (typeof previous !== 'object' || previous?.id !== tracked.id) return
          const value = { ...tracked, ...result }
          try {
            recordOrder(value)
          } catch (error) {
            // Only the larger wallet response can fall back to this ticket.
            // The pre-dispatch write above must always succeed.
            if (!result.candidate && !result.signature) throw error
            keepTemporary({ key: receiptKey, saved: version, value })
          }
        },
      )
    })
  }

  // Funding and login only navigate. They never inherit an order submission,
  // even when an account refresh resolves while the user is pressing a button.
  const orderBlocked =
    changed ||
    priceStale ||
    copyExpired ||
    invalid ||
    oversized ||
    blocked ||
    (live && !!restriction) ||
    !!(preview && remaining && !approved)
  const disabled =
    busy || !!sent || !!panel || (step ? connected && !account && funds.loading && !pending : orderBlocked)
  async function submit() {
    if (disabled || sending.current) return
    sending.current = true
    setBusy(true)
    warn('')
    try {
      if (step) {
        if (pending) openPanel('overview')
        else if (!connected) connect()
        else if (!account) await funds.refresh()
        else if (!account.registered) openPanel('register')
        else openPanel(needsDeposit(account) ? 'deposit' : 'overview')
        return
      }
      if (!live) {
        requireActiveReview()
        const result = await send<{ id: string; leverage?: number; sizingUsd?: number }>(
          'paper',
          {
            symbol: m.symbol,
            side,
            ...params,
            ...(strategy ? { stop: +stop, target: +target } : {}),
          },
          requireActiveReview,
        )
        requirePaperSizing(request, result)
        if (mounted.current) onDone()
      } else if (user?.address) {
        if (marketOrder) {
          if (!exposure) throw Error('Waiting for fresh Phoenix positions.')
          marketIntent.current = {
            draft: draftKey,
            revoked: false,
            market: m,
            exposure,
            entryUsd: holding?.entryUsd,
          }
          lockMark(reference)
          const quote = await getQuote()
          await openLive(user.address, quote)
        } else if (preview && remaining) {
          await openLive(user.address, preview)
        } else {
          const result = await getQuote()
          set(result)
          accept(undefined)
          tick(Date.now())
        }
      }
    } catch (e) {
      if (!mounted.current) return
      const { message, status } = e as Error & { status?: number }
      if (strategy && live && /setup (changed|expired)|signal (changed|expired)/i.test(message))
        rejectSetup(true)
      if (copy || (live && (marketOrder || sizing.leverage))) {
        if (copy && status === 409 && (!marketOrder || !/price|mark/i.test(message))) rejectSource(true)
        set(undefined)
        accept(undefined)
      }
      warn(message)
    } finally {
      sending.current = false
      marketIntent.current = null
      lockMark(undefined)
      setBusy(false)
    }
  }
  async function clearOrder(automatic = false) {
    if (busy || clearingOrder.current || !canClear || !session || !user?.address) return
    clearingOrder.current = true
    verifyOrder(undefined)
    setClearing(true)
    warn('')
    try {
      await withWalletLock(user.address, async () => {
        assertSession(session)
        if (uncertain) {
          const fresh = await funds.refresh()
          if (!currentAccount(fresh, user.address) || Date.now() < started + 90_000)
            throw Error('Refresh your Phoenix account before starting a new ticket.')
        } else if (!currentAccount(current.current.account, user.address)) {
          throw Error('Refresh your Phoenix account before starting a new ticket.')
        }
        assertSession(session)
        const latest = readOrderReceipt(receiptKey)
        if (
          !mounted.current ||
          !sameSession(session, current.current.session) ||
          latest.unavailable ||
          latest.version !== storedVersion
        )
          throw Error('The previous order changed. Check its status again.')
        if (automatic && (document.hidden || !walletConnected(user.address) || pendingFunds(user.address)))
          return
        recordOrder(null)
        seenOrders.get(session)?.delete(receiptKey)
        if (increase && !automatic && settled && unsaved) return onPositions()
        setLastOrder(marketReceipt && settled ? { session, outcome: settled } : undefined)
        if (!automatic) setLeverage(1)
      })
    } catch (e) {
      warn((e as Error).message)
    } finally {
      clearingOrder.current = false
      setPrevious(undefined)
      setClearing(false)
    }
  }
  if (reopening) return <p role="status">Checking your previous order and position…</p>
  if (panel && session?.user.address)
    return (
      <PhoenixPanel
        state={funds}
        session={session}
        reconnect={connect}
        initial={panel}
        sizingAmount={sizingAmount}
        back={() => manage(undefined)}
      />
    )
  if (sent)
    return (
      <>
        <OrderStatus
          symbol={m.symbol}
          onPositions={onPositions}
          marker={marker}
          unsaved={unsaved}
          lookup={lookup}
          receipt={receiptStatus}
          funds={funds}
          busy={busy}
          clearing={clearing}
          open={openPanel}
        />
        {uncertain &&
          !clearing &&
          (unavailable ? (
            <small>Allow browser storage to check the previous order before trading.</small>
          ) : marketReceipt ? (
            <small>
              Check your wallet and position to avoid a duplicate.
              {wait > 0
                ? ' Wait ' + wait + 's before starting a new ticket.'
                : !account && ' Refresh your position first.'}
            </small>
          ) : canVerify ? (
            <label className="accept">
              <input
                type="checkbox"
                checked={verifiedOrder === orderVersion}
                onChange={(e) => verifyOrder(e.target.checked ? orderVersion : undefined)}
              />
              I checked my wallet and Phoenix for this order.
            </label>
          ) : wait > 0 ? (
            <small>To avoid a duplicate, you can clear this order in {wait}s.</small>
          ) : (
            <small>Refresh your position before clearing this order.</small>
          ))}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {(!increase || !marketReceipt || !settled || unsaved) && (!marketReceipt || settled || uncertain) && (
          <button
            key={JSON.stringify([orderVersion, receiptStatus.state, canClear])}
            type="button"
            className="secondary wide"
            disabled={busy || clearing || !canClear}
            onClick={() => void clearOrder()}
          >
            {clearing
              ? 'Checking Phoenix…'
              : settled
                ? increase && unsaved
                  ? 'Finish and view positions'
                  : 'New order'
                : marketReceipt
                  ? 'I checked my wallet · New ticket'
                  : 'Clear checked order'}
          </button>
        )}
      </>
    )
  if (changedHolding || (increase && restriction))
    return (
      <div className="note">
        <p role="status">
          {restriction || 'Your position or wallet changed. Check Positions before adding.'}
        </p>
        <button type="button" className="primary wide" onClick={onPositions}>
          View positions
        </button>
      </div>
    )
  function actionLabel() {
    if (busy) return marketOrder ? 'Checking Phoenix…' : 'Please wait…'
    if (step) return step
    if (live && restriction) return 'Live orders unavailable'
    if (changed) return 'Setup changed'
    if (copyExpired) return 'Review expired'
    if (priceStale) return 'Waiting for fresh prices'
    if (!live) return 'Open paper ' + side.toLowerCase()
    if (marketOrder) return (increase ? 'Add to ' : 'Open ') + side.toLowerCase() + ' on Phoenix'
    if (!preview) return 'Review limit order'
    return remaining ? 'Review in wallet · ' + remaining + 's' : 'Refresh preview'
  }
  return (
    <form className="tradeForm" data-market={marketOrder} onSubmit={(e) => e.preventDefault()}>
      {lastOrder && lastOrder.session === session && (
        <small className="tradeGuide" role="status">
          Last {m.symbol} market order{' '}
          {lastOrder.outcome === 'confirmed' ? 'filled in full.' : 'failed. No entry filled.'}
        </small>
      )}
      {changed && strategy && (
        <div className="note changedSetup" role="status">
          <strong>This setup changed.</strong> The old levels can’t be traded.
          {!restriction && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => updateSetup(undefined, 'phoenix', side, order)}
            >
              Open manual market ticket <ArrowUpRight />
            </button>
          )}
          {latest?.status === 'Triggered' &&
            latest.expires > Date.now() &&
            !matchesSetup(strategy, latest) && (
              <button
                className="link"
                type="button"
                disabled={busy}
                onClick={() => updateSetup(latest, mode, latest.side, order)}
              >
                Review new levels ↗
              </button>
            )}
        </div>
      )}
      {copy && (
        <div className="copyTicket">
          <div className="copyHead">
            <div>
              <span className={'side ' + copy.side}>{copy.side}</span>
              <strong>{copy.venue}</strong>
              <code title={copy.wallet}>{short(copy.wallet)}</code>
            </div>
          </div>
          <div className="copyPrices">
            <span>
              <small>Their average</small>
              {levelPrice(copy.entry)}
            </span>
            <span>
              <small>{tokenized ? 'Reference' : 'Spot now'}</small>
              {!stale && currentSpot(m) ? levelPrice(m.price) : 'Unavailable'}
            </span>
            <span>
              <small>{marketOrder ? 'Phoenix mark' : live ? 'Your limit' : 'Your estimate'}</small>
              {!priceStale && reference > 0 ? levelPrice(preview?.entry ?? reference) : 'N/A'}
            </span>
          </div>
          <small>
            One-time copy · Choose your own size. The trader’s next move won’t change your position.
          </small>
        </div>
      )}
      {tokenized && (
        <small className="tradeBasis">
          Charts and paper trades use CoinGecko’s tokenized reference price. Live orders use Phoenix perpetual
          contracts. Prices can differ. {ownershipLabel(m)}.
        </small>
      )}
      {restriction && (
        <div className="note" role="status" id="liveRestriction">
          <strong>Paper only</strong> · {restriction}
        </div>
      )}
      {!preview ? (
        <fieldset disabled={busy} onChange={() => warn('')}>
          <div className="ticketGrid">
            <div className="ticketSizing">
              {increase ? (
                <div className="addHeading">
                  <span className={'side ' + side}>{side}</span>
                  <span>Phoenix · Live · Market</span>
                </div>
              ) : (
                <div className="pills large tradeMode" role="group" aria-label="Trade mode">
                  <button
                    type="button"
                    aria-pressed={live}
                    disabled={!!restriction}
                    aria-describedby={restriction ? 'liveRestriction' : undefined}
                    onClick={() => {
                      if (!live) {
                        setLeverage(1)
                        setRiskMode(false)
                      }
                      choose('phoenix')
                      warn('')
                    }}
                  >
                    Phoenix · Live
                  </button>
                  <button
                    type="button"
                    aria-pressed={!live}
                    onClick={() => {
                      if (live) {
                        setLeverage(1)
                        setRiskMode(false)
                      }
                      choose('paper')
                      warn('')
                    }}
                  >
                    Paper trade
                  </button>
                </div>
              )}
              {live &&
                !restriction &&
                (wallet ? (
                  <AccountLink state={funds} open={() => openPanel('overview')} />
                ) : (
                  <small className="tradeGuide">Trade real USDC. Approve each order in your wallet.</small>
                ))}
              {live && !restriction && (
                <div className="orderType">
                  {increase ? (
                    <strong>Additional size</strong>
                  ) : (
                    <div className="pills" role="group" aria-label="Order type">
                      {(['market', 'limit'] as const).map((kind) => (
                        <button
                          type="button"
                          key={kind}
                          aria-pressed={kind === execution}
                          onClick={() => {
                            if (kind === execution) return
                            setExecution(kind)
                            setRiskMode(false)
                            warn('')
                          }}
                        >
                          {kind === 'market' ? 'Market' : 'Limit'}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="right">
                    <small>Phoenix mark</small>
                    <strong>
                      {currentMark(m) ? '$' + (marketOrder ? reference : m.mark) : 'Unavailable'}
                    </strong>
                  </div>
                </div>
              )}
              {marketOrder && holding && (
                <div className="ticketHolding">
                  <div>
                    <b>
                      <span className={'side ' + holdingSide}>{holdingSide}</span>{' '}
                      {holding.size.toLocaleString('en-US', { maximumFractionDigits: 12 })} {m.symbol}
                    </b>
                    <HoldingPnl holding={holding} inline />
                  </div>
                  {increase ? (
                    <button type="button" className="link" onClick={onPositions}>
                      View positions
                    </button>
                  ) : (
                    canClose(holding) && (
                      <button
                        type="button"
                        key={holding.netBaseLots}
                        aria-label={'Close ' + m.symbol + ' position'}
                        className="secondary"
                        disabled={!!pending}
                        onClick={() => openPanel(holding)}
                      >
                        Close
                      </button>
                    )
                  )}
                </div>
              )}
              {strategy ? (
                <div className="orderSetup">
                  <h3>
                    {strategy.name} · <span className={'side ' + strategy.side}>{strategy.side}</span>
                  </h3>
                  <p>{strategy.ta}</p>
                </div>
              ) : (
                !copy &&
                !increase && (
                  <div className="sides">
                    {(['Long', 'Short'] as const).map((s) => (
                      <button type="button" key={s} onClick={() => switchSide(s)} aria-pressed={s === side}>
                        {s}
                      </button>
                    ))}
                  </div>
                )
              )}
              {exits && !marketOrder && (
                <div className="pills riskSwitch">
                  <button type="button" aria-pressed={!risk} onClick={() => setRiskMode(false)}>
                    Order value
                  </button>
                  <button
                    type="button"
                    aria-pressed={risk}
                    onClick={() => {
                      setLeverage(1)
                      setRiskMode(true)
                    }}
                  >
                    Dollar risk
                  </button>
                </div>
              )}
              <div className="budgetRow">
                <label>
                  {risk
                    ? 'Risk at stop (USD)'
                    : marketOrder
                      ? 'Amount (USD)'
                      : leverage > 1
                        ? 'Sizing amount (USD)'
                        : 'Order value (USD)'}
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min={risk ? 0.01 : 1}
                    required
                    max={risk || live ? 100000 : 1000000}
                    value={risk ? budget : order}
                    onChange={(e) => (risk ? setBudget : amount)(e.target.value)}
                  />
                </label>
                {!oversized && reference > 0 && (
                  <div className={marketOrder ? 'right ticketEstimates' : 'right'}>
                    <small>
                      {risk
                        ? 'Order value'
                        : marketOrder
                          ? 'Requested value · ' + leverage + '×'
                          : 'Estimated size'}
                    </small>
                    <b>
                      {risk || marketOrder ? '$' + number(usd) : number(usd / reference, 5) + ' ' + m.symbol}
                    </b>
                  </div>
                )}
              </div>
              {marketOrder && (
                <div className="ticketAmounts" role="group" aria-label="Amount presets">
                  {[10, 25, 50, 100].map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={+order === value}
                      onClick={() => {
                        amount(String(value))
                        warn('')
                      }}
                    >
                      ${value}
                    </button>
                  ))}
                </div>
              )}
              {estimate ? (
                <small className="roundedOrder" data-size={estimate.size} data-value={estimate.usd}>
                  <span>After lot rounding</span>
                  <strong>
                    {estimate.size.toLocaleString('en-US', { maximumFractionDigits: 8 })} {m.symbol} ≈ $
                    {number(estimate.usd)}
                  </strong>
                </small>
              ) : (
                !oversized && prices && <small data-tone="loss">Below one Phoenix lot.</small>
              )}
              {estimate && holding && holdingSide === side && !blocked && !invalid && (
                <small className="combinedSize">
                  <b>
                    After fill ·{' '}
                    {(holding.size + estimate.size).toLocaleString('en-US', { maximumFractionDigits: 12 })}{' '}
                    {m.symbol}
                  </b>
                  Exit orders and estimated profit or loss cover only the added size.
                </small>
              )}
              {oversized && (
                <small data-tone="loss">
                  {!risk && usd === 0 ? (
                    'Enter an amount of at least $1 with up to two decimal places.'
                  ) : (
                    <>
                      Choose an order value of $1 to {live ? '$100,000' : '$1,000,000'}
                      {risk ? ' by adjusting risk or stop distance' : ''}.
                    </>
                  )}
                </small>
              )}
              <LeverageControl
                value={leverage}
                maximum={maximum}
                risk={risk}
                change={(n) => {
                  setLeverage(n)
                  warn('')
                }}
                notice={leverageNotice()}
              />
              {guide ? (
                <LeverageSuggestion
                  key={JSON.stringify([
                    marketOrder ? reference : null,
                    side,
                    guide.leverage,
                    guide.strength,
                    guide.reason,
                    guide.cap,
                    latest?.score,
                  ])}
                  guide={stopPct > guide.stopPct ? { ...guide, stopPct } : guide}
                  score={latest?.score}
                  selected={leverage}
                  apply={() => {
                    if (!guide.leverage || guide !== ticketGuide() || !sameSession(session, activeSession()))
                      return
                    setLeverage(guide.leverage)
                    warn('')
                  }}
                />
              ) : (
                strategy &&
                !changed &&
                latest && (
                  <div className="ticketReplay">
                    <Scorecard stats={latest.score} short />
                    <small>Strategy history at 1×, across both directions. Custom exits are excluded.</small>
                  </div>
                )
              )}
            </div>
            <div className="ticketOutcome">
              {exits && (
                <>
                  <div className={marketOrder ? 'tradeInputs marketExits' : 'tradeInputs'}>
                    {!marketOrder && (
                      <label>
                        {live ? 'Limit' : tokenized ? 'Reference' : 'Spot'} ($)
                        <input
                          type="number"
                          inputMode="decimal"
                          step="any"
                          min={0}
                          required
                          readOnly={!live || !!strategy}
                          value={live ? entry : Number(m.price.toPrecision(7))}
                          onChange={(e) => limit(e.target.value)}
                        />
                      </label>
                    )}
                    <label className="Stop">
                      {marketOrder ? 'Stop loss ($)' : 'Stop ($)'}
                      <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        required
                        step="any"
                        value={stop}
                        onChange={(e) => cut(e.target.value)}
                      />
                    </label>
                    <label className="Target">
                      {marketOrder ? 'Take profit ($)' : 'Target ($)'}
                      <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        required
                        step="any"
                        value={target}
                        onChange={(e) => take(e.target.value)}
                      />
                    </label>
                  </div>
                  {invalid && !priceStale && (
                    <small data-tone="loss">
                      Place the stop {side === 'Long' ? 'below' : 'above'}{' '}
                      {marketOrder ? 'the mark' : 'entry'} and the target{' '}
                      {side === 'Long' ? 'above' : 'below'}{' '}
                      {marketOrder ? 'the worst entry price after rounding' : 'entry'}. All prices must be
                      positive.
                    </small>
                  )}
                </>
              )}
              {!invalid && !oversized && reference > 0 && projection && (
                <div className="ticketEstimates" aria-live="polite">
                  {!risk && !marketOrder && (
                    <div>
                      <small>Position value</small>
                      <b>${number(usd)}</b>
                    </div>
                  )}
                  {exits ? (
                    <Projection {...projection} />
                  ) : (
                    <>
                      <div>
                        <small>1% adverse move</small>
                        <b data-tone="loss">{currency(-usd / 100)}</b>
                      </div>
                      <div>
                        <small>Exit</small>
                        <b>Manual close</b>
                      </div>
                    </>
                  )}
                </div>
              )}
              {exits && !invalid && !oversized && projection && (
                <StopWarning
                  loss={Math.abs(projection.entry - projection.stop) * projection.size}
                  sizingUsd={sizing.sizingUsd}
                />
              )}
              {marketOrder && account?.registered && account.collateralUsd > 0 && (
                <CrossEstimate
                  exposure={exposure}
                  side={side}
                  usd={!oversized && !invalid ? estimate?.usd : undefined}
                  wallet={wallet}
                  unavailable={exposureStatus}
                />
              )}
              {marketOrder && prices && (
                <div className="marketTerms">
                  <strong>
                    Full fill or cancel · {side === 'Long' ? 'Max' : 'Min'} entry {exact(prices.limit)}
                  </strong>
                  <small>
                    Up to 0.30% from the rounded mark of {exact(prices.entry)}. Estimates use whole lots and
                    exclude fees, funding, gaps and slippage.
                  </small>
                  <small>
                    Phoenix mark triggers both exits. Take profit uses a limit. Stop loss allows 1% slippage.
                    Either can fail to fill.
                  </small>
                </div>
              )}
              {exits && (
                <ExitChart
                  series={series}
                  side={side}
                  entry={reference}
                  target={+target}
                  stop={+stop}
                  move={(k, n) => (k === 'TP' ? take : cut)(String(n))}
                  reset={() => {
                    const base = strategy?.limit || m.mark || m.price
                    const levels = defaultExits(base, side)
                    limit(String(base))
                    cut(String(strategy?.stop || levels.stop))
                    take(String(strategy?.target || levels.target))
                  }}
                />
              )}
              {!marketOrder &&
                (live ? (
                  <>
                    {account?.registered && account.collateralUsd > 0 && (
                      <CrossEstimate
                        exposure={exposure}
                        side={side}
                        usd={!oversized && !invalid ? usd : undefined}
                        wallet={wallet}
                        unavailable={exposureStatus}
                      />
                    )}
                    <small>
                      A passive limit can rest without filling. Stops can fail. Your full cross collateral is
                      at risk. Estimates exclude fees, funding, gaps and slippage.
                    </small>
                  </>
                ) : (
                  <small>
                    Public simulation at {tokenized ? 'the tokenized reference price' : 'CoinGecko spot'}.
                    Simulated sizing only. No funds, liquidation, fees or funding.{' '}
                    {strategy
                      ? 'Closes at the first observed price past an exit. Gaps or delays can exceed the risk estimate.'
                      : 'Close manually in Positions.'}
                  </small>
                ))}
            </div>
          </div>
        </fieldset>
      ) : (
        <>
          <h3>
            <span className={'side ' + preview.side}>{preview.side}</span> · {number(preview.size, 8)}{' '}
            {preview.symbol}
          </h3>
          <div className="levels">
            {(
              [
                ['Limit', preview.entry],
                ['Stop', preview.stop],
                ['Target', preview.target],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className={k}>
                <small>{k}</small>
                {exact(v)}
              </div>
            ))}
          </div>
          <Projection {...preview} />
          <StopWarning
            loss={Math.abs(preview.entry - preview.stop) * preview.size}
            sizingUsd={preview.sizingUsd}
          />
          <small>Estimates exclude fees, funding and fill differences.</small>
          {preview.leverage && preview.sizingUsd && (
            <div className="event">
              Sizing amount × leverage
              <b>
                ${number(preview.sizingUsd)} × {preview.leverage}
              </b>
            </div>
          )}
          <div className="event">
            Order value<b>{exact(preview.usd)}</b>
          </div>
          <div className="event">
            Estimated entry fee<b>{exact(preview.fee)}</b>
          </div>
          <CrossEstimate
            exposure={exposure}
            side={preview.side}
            usd={preview.usd}
            wallet={wallet}
            unavailable={exposureStatus}
          />
          {accountChange && <small role="status">{accountChange}</small>}
          <p>
            Real order on Solana mainnet. Your cross-margin collateral is at risk of liquidation. Triggers use
            the Phoenix mark. Take profit uses a limit, the stop allows 1% slippage. Either exit can fail to
            fill. Network fees{preview.createsAccount ? ' and account rent' : ''} apply.
          </p>
          <label className="accept">
            <input
              type="checkbox"
              disabled={busy || !canApprove}
              checked={approved && canApprove}
              onChange={(e) =>
                accept(
                  e.target.checked
                    ? { preview, exposure: preview.leverage ? exposure : undefined }
                    : undefined,
                )
              }
            />
            I reviewed the amounts and risk. My wallet will ask for approval.
          </label>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => {
              set(undefined)
              accept(undefined)
              warn('')
            }}
          >
            Edit order
          </button>
        </>
      )}
      <EventStrip symbol={m.symbol} />
      {copyExpired && (
        <div className="note" role="status">
          This position needs a fresh check. Close this ticket and select it again in Copy Trade.
        </div>
      )}
      <div className="ticketAction">
        {live &&
          wallet &&
          (pending ? (
            <small>Review your last wallet action before continuing.</small>
          ) : !connected ? (
            <small>Reconnect the wallet for {short(session.user.address)}.</small>
          ) : !account ? (
            !funds.loading && (
              <small role="status">Balance unavailable or out of date. Refresh to try again.</small>
            )
          ) : !account.registered ? (
            <small>Register once, then add USDC. Each step needs wallet approval.</small>
          ) : !account.walletSol ? (
            <small>Add SOL to your wallet for network fees.</small>
          ) : (
            !opposite &&
            needsDeposit(account) && (
              <small>Wallet · {account.walletUsd} USDC. Review a deposit separately before trading.</small>
            )
          ))}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {blocked && !step && (opposite || (!oversized && !invalid && (preview || !overCollateral))) && (
          <small className="sizingWarning" role="status" data-tone="loss">
            {issue}
          </small>
        )}
        {marketOrder && !changed && !priceStale && !copyExpired && !restriction && !step && (
          <small className="liveWarning">
            {prices && estimate && !blocked && !invalid && !oversized && (
              <b className="liveSummary">
                <span>
                  {holdingSide === side && 'Add '}
                  {estimate.size} {m.symbol} · {leverage}×
                </span>
                <span>
                  {side === 'Long' ? 'Max' : 'Min'} entry {exact(prices.limit)}
                </span>
                <span data-tone="loss">
                  At stop {currency(-Math.abs(estimate.stop - estimate.entry) * estimate.size)}
                </span>
              </b>
            )}
            <strong>Real money</strong> · All cross collateral is at risk. Fees, funding and rent may apply.
            Approve in wallet.
          </small>
        )}
        <button
          key={JSON.stringify([
            mode,
            execution,
            side,
            marketOrder ? holding?.netBaseLots : null,
            marketOrder ? holding?.entryUsd : null,
            step,
            preview ? (remaining ? 'approve' : 'refresh') : 'open',
            marketOrder ? draftKey : null,
          ])}
          className="primary wide"
          type="button"
          disabled={disabled}
          onClick={(event) => {
            if (step || event.currentTarget.form?.reportValidity()) void submit()
          }}
        >
          {actionLabel()}
          <ShieldCheck />
        </button>
      </div>
    </form>
  )
}
