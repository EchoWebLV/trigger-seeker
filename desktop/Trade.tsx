import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { currentSource, currentSpot, type CopyItem } from './copy'
import { ExitChart, Projection } from './ExitChart'
import { EventStrip } from './News'
import { riskSize, validLevels, requireFreshMark } from './risk'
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
import { allowsGuide, readGuide } from './guide'
import { AccountLink, PhoenixPanel } from './Phoenix'
import { pendingFunds, usePhoenixAccount, useReceipt, withWalletLock } from './phoenixAccount'
import { currentAccount, shortfall, type PhoenixAccount } from './funds'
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
  price,
  sameSession,
  short,
  walletConnected,
  sendOrder,
  storage,
  save,
  type Market,
  type Side,
  type Setup,
  type Session,
  type Preview,
} from './model'

export type TradeDraft = {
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
  strategy?: Setup
  latest?: Setup
  updateSetup: (s: Setup, mode: 'paper' | 'phoenix') => void
  draft?: TradeDraft
  initialSide?: Side
  initialMode?: 'paper' | 'phoenix'
  initialUsd?: number
  session: Session | null
  send: <T>(path: string, body: object, guard?: () => void) => Promise<T>
  onWallet: (draft: TradeDraft) => void
  onDone: () => void
}
type Approval = { preview: Preview; exposure?: Exposure; revoked?: boolean }
type OrderReceipt = { id: string; started: number; signature?: string }

function matchesSetup(strategy: Setup, latest?: Setup, now = Date.now()) {
  return (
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

export function Trade({
  market: m,
  series,
  stale,
  copy,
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
  const changed = !!strategy && !matchesSetup(strategy, latest)
  const [mode, choose] = useState(restriction && !draft ? 'paper' : initialMode)
  const [side, direct] = useState<Side>(copy?.side || strategy?.side || draft?.side || initialSide || 'Long')
  const [sourceRejected, rejectSource] = useState(false)
  const [order, amount] = useState(draft?.order ?? String(initialUsd))
  const [leverage, setLeverage] = useState(draft?.leverage ?? 1)
  const [riskMode, setRiskMode] = useState(draft?.riskMode ?? false)
  const [budget, setBudget] = useState(draft?.budget ?? '5')
  const [entry, limit] = useState(draft?.entry ?? String(strategy?.limit || m.mark || m.price))
  const [stop, cut] = useState(
    draft?.stop ?? String(strategy?.stop || +(+entry * (side === 'Long' ? 0.98 : 1.02)).toPrecision(6)),
  )
  const [target, take] = useState(
    draft?.target ?? String(strategy?.target || +(+entry * (side === 'Long' ? 1.04 : 0.96)).toPrecision(6)),
  )
  const [busy, setBusy] = useState(false)
  const [approval, accept] = useState<Approval>()
  const [error, warn] = useState('')
  const receiptKey = 'pending:' + user?.address + ':' + m.symbol
  const [openedAt] = useState(Date.now)
  const [verifiedOrder, verifyOrder] = useState('')
  const [clearing, setClearing] = useState(false)
  // Earlier versions stored just a signature or 'pending'. Start their wait at reopen.
  const marker = user?.address ? storage<string | OrderReceipt | null>(receiptKey, null) : null
  const sent = typeof marker === 'string' ? marker : marker ? marker.signature || 'pending' : ''
  const started = marker && typeof marker !== 'string' ? marker.started : openedAt
  const orderVersion = JSON.stringify(marker)
  function recordOrder(value: OrderReceipt | null) {
    save(receiptKey, value)
    window.dispatchEvent(new Event('triggerFundsChanged'))
  }
  const exact = (value: number) => '$' + value.toLocaleString('en-US', { maximumFractionDigits: 12 })
  const [preview, set] = useState<Preview>()
  const [time, tick] = useState(Date.now())
  const live = mode === 'phoenix'
  const wallet = !!session?.user.address
  const connect = () => onWallet({ order, leverage, side, budget, riskMode, entry, stop, target })
  const [panel, manage] = useState<'overview' | 'register' | 'deposit'>()
  const receiptStatus = useReceipt(session, sent && sent !== 'pending' ? sent : undefined)
  const uncertain = sent === 'pending' || receiptStatus.state === 'unknown'
  const settled =
    sent !== 'pending' && (receiptStatus.state === 'confirmed' || receiptStatus.state === 'failed')
  const snapshot = usePhoenixAccount((live || sent) && wallet ? session : null)
  const { refreshAfterReceipt, snapshotId } = snapshot
  const [orderRead, setOrderRead] = useState<{ version: string; id: number }>()
  useLayoutEffect(() => {
    if (settled) setOrderRead({ version: orderVersion, id: refreshAfterReceipt() })
  }, [settled, orderVersion, refreshAfterReceipt])
  const awaitingRead = settled && (orderRead?.version !== orderVersion || snapshotId < orderRead.id)
  const funds = awaitingRead ? { ...snapshot, account: undefined } : snapshot
  const { account, pending } = funds
  const canVerify = uncertain && !!account && Date.now() >= started + 90_000
  const canClear = (settled && !!account) || (canVerify && verifiedOrder === orderVersion)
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
      : rawExposure && Date.now() - rawExposure.asOf >= exposureWindow
        ? 'Cross account data is stale. Only 1× sizing is available.'
        : 'Cross account unavailable. Only 1× sizing is available until the next check.'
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
  const risk = exits && riskMode
  const reference = live ? +entry : m.price
  const sizing = risk
    ? { usd: riskSize(+budget, reference, +stop), riskUsd: +budget }
    : orderSizing(+order, leverage)
  const { usd } = sizing
  const overCollateral = live && wallet && !!exposure && +order > exposure.collateralUsd
  const accountLimited = live && wallet && (!exposure || overCollateral)
  const maximum =
    config && !risk && !accountLimited
      ? maxSizingLeverage(config, +order, reference, side, live, exposure?.netBaseLots)
      : 1
  const invalid = exits && !validLevels(side, reference, +stop, +target)
  const oversized = usd < 1 || usd > (live ? 100000 : 1000000) || !Number.isFinite(usd)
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
    if (!account.registered) return 'Set up Phoenix'
    if (needsDeposit(account)) return 'Deposit ' + (suggested ? suggested + ' ' : '') + 'USDC'
    return !account.walletSol ? 'Check wallet SOL' : ''
  }
  const step = fundingStep()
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
  }
  function openPanel(page: 'overview' | 'register' | 'deposit') {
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
        : 'Market limits unavailable. Only 1× sizing is available.'
    if (overCollateral) return 'Sizing amount exceeds your cross collateral. Only 1× sizing is available.'
    if (accountLimited) return ''
    if (maximum === 1 && !oversized && !invalid) return 'Only 1× is available for this position size.'
    return live && !wallet ? 'Estimated market limit before account checks.' : ''
  }
  const params = {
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
  const issue = sizingIssue(request, config, live, exposure)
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
    (!!copy && live && !(m.mark > 0 && Math.abs(Date.now() - m.markTime) < 20000))
  function ticketGuide() {
    if (!strategy || !latest || !latest.leverageGuide || copy || risk || busy || panel || preview || sent)
      return
    const now = Date.now()
    if (
      strategy.status !== 'Triggered' ||
      !matchesSetup(strategy, latest, now) ||
      strategy.limit !== latest.limit ||
      side !== latest.side ||
      +entry !== latest.limit ||
      +stop !== latest.stop ||
      +target !== latest.target ||
      restriction ||
      m.liveEnabled !== true ||
      stale ||
      !navigator.onLine ||
      !currentSpot(m, now) ||
      !Number.isSafeInteger(m.markTime) ||
      m.markTime > now + 5000 ||
      now - m.markTime >= 20_000 ||
      !(m.mark > 0 && Math.abs(1 - latest.limit / m.mark) < 0.15) ||
      (side === 'Long' ? latest.limit > m.mark : latest.limit < m.mark)
    )
      return
    const guide = readGuide(latest, m.symbol, m.price, now)
    if (!guide?.leverage || guide.leverage > maximum) return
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
    return allowsGuide(latest, config, +order, live, exposure?.netBaseLots ?? 0, now, m.price)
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
  function requireActiveReview() {
    if (!mounted.current) throw Error('The review was closed.')
    const { m: market, stale: delayed } = marketState.current
    if (market.symbol !== m.symbol || (live && !sameSession(session, current.current.session)))
      throw Error('The market or account changed. Review this ticket again.')
    if (live) requireFunded()
    if (delayed || !navigator.onLine || !currentSpot(market)) throw Error('Waiting for fresh prices.')
    const reason = live && liveRestriction(market)
    if (reason) throw Error(reason)
    if (strategy && !matchesSetup(strategy, current.current.latest))
      throw Error('This setup changed. Choose a fresh card before continuing.')
    if (sizing.leverage && (!live || wallet)) {
      const problem = sizingIssue(
        { ...request, entry: live ? +entry : market.price },
        current.current.config,
        live,
        current.current.exposure,
      )
      if (problem) throw Error(problem)
    }
    if (!copy) return
    if (sourceRejected || copy.side !== side || !currentSource(copy, market.symbol))
      throw Error('Choose a fresh position from Copy Trade.')
  }
  function switchSide(d: Side) {
    if (d !== side) {
      cut(target)
      take(stop)
      direct(d)
    }
  }
  async function submit() {
    if (
      busy ||
      changed ||
      priceStale ||
      copyExpired ||
      invalid ||
      oversized ||
      (blocked && !step) ||
      !!panel ||
      (live && restriction)
    )
      return
    setBusy(true)
    warn('')
    try {
      if (live && step) {
        if (pending) openPanel('overview')
        else if (!connected) connect()
        else if (!account) await funds.refresh()
        else if (!account.registered) openPanel('register')
        else openPanel(needsDeposit(account) ? 'deposit' : 'overview')
        return
      }
      requireActiveReview()
      if (!live) {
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
      } else if (!user?.address) connect()
      else if (preview && remaining) {
        if (!approved || !approval || (sizing.leverage && !approval.exposure))
          throw Error('Please confirm the risk first.')
        const fresh = await api<import('./model').Room>('room/' + m.symbol + '?range=1M', session)
        if (!mounted.current) return
        const reason = liveRestriction(fresh.market)
        if (reason) throw Error(reason)
        if (fresh.stale || !currentSpot(fresh.market)) throw Error('Waiting for fresh prices.')
        requireFreshMark(preview, fresh.market)
        if (copy) {
          requireActiveReview()
          const checked = await api<{ ok: boolean }>(
            'copy-check/' + m.symbol + '?id=' + encodeURIComponent(copy.id),
            session,
          )
          requireActiveReview()
          if (checked.ok !== true)
            throw Object.assign(Error('The source could not be verified.'), { status: 409 })
        }
        const freshSetup = strategy && fresh.strategies.find((s) => matchesSetup(strategy, s))
        if (strategy && !freshSetup) throw Error('This setup changed. Choose a fresh card before signing.')
        const [freshAccount, latestExposure, latestConfig] = await Promise.all([
          funds.refresh(),
          sizing.leverage
            ? api<Exposure>('exposure/' + m.symbol, session).catch((error) => {
                publishExposure(null)
                throw error
              })
            : undefined,
          sizing.leverage
            ? api<SizingConfig>('sizing/' + m.symbol, session).catch((error) => {
                publishConfig(null)
                throw error
              })
            : undefined,
        ])
        if (sizing.leverage) {
          publishExposure(latestExposure ?? null)
          publishConfig(latestConfig ?? null)
        }
        const checkReview = () => {
          assertSession(session)
          requireActiveReview()
          if (!freshAccount) throw Error('Could not verify available funds. Review your account again.')
          requireFunded(freshAccount)
          if (approvedReview.current !== approval || preview.expires <= Date.now())
            throw Error('Your review changed or expired. Review the order again.')
          if (strategy && !matchesSetup(strategy, freshSetup))
            throw Error('This setup expired. Choose a fresh card before signing.')
          requirePreviewSizing(request, preview, current.current.config)
          if (sizing.leverage) {
            for (const snapshot of [current.current.exposure, latestExposure]) {
              const rounded = { ...preview, exposure: snapshot }
              requirePreviewSizing(request, rounded, current.current.config)
              requirePreviewSizing(request, rounded, latestConfig)
              const problem = snapshot && reviewChange(preview, snapshot, approval.exposure)
              if (problem) throw Error(problem)
            }
          }
          if (!currentSpot(fresh.market)) throw Error('Waiting for fresh prices.')
          requireFreshMark(preview, fresh.market)
        }
        checkReview()
        await withWalletLock(user.address, async () => {
          const tracked = { id: crypto.randomUUID(), started: Date.now() }
          const signature = await sendOrder(preview, request, () => {
            checkReview()
            if (storage(receiptKey, ''))
              throw Error('A previous order may still be pending. Check Phoenix first.')
            recordOrder(tracked)
            set(undefined)
            accept(undefined)
          })
          recordOrder({ ...tracked, signature })
        })
      } else {
        const result = await send<Preview>(
          'preview',
          {
            symbol: m.symbol,
            side,
            ...params,
            entry: +entry,
            stop: +stop,
            target: +target,
          },
          requireActiveReview,
        )
        const { checkedOrder } = await import('./order')
        requireActiveReview()
        checkedOrder(result, request)
        requirePreviewSizing(request, result, current.current.config)
        if (result.leverage && result.exposure) publishExposure(result.exposure)
        set(result)
        accept(undefined)
        tick(Date.now())
      }
    } catch (e) {
      if (!mounted.current) return
      if (copy || (live && sizing.leverage)) {
        if (copy && (e as { status?: number }).status === 409) rejectSource(true)
        set(undefined)
        accept(undefined)
      }
      warn((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function clearOrder() {
    if (busy || clearing || !canClear || !user?.address) return
    verifyOrder('')
    setClearing(true)
    warn('')
    try {
      await withWalletLock(user.address, async () => {
        assertSession(session)
        if (uncertain) {
          const fresh = await funds.refresh()
          if (!currentAccount(fresh, user.address) || Date.now() < started + 90_000)
            throw Error('Refresh your Phoenix account before clearing this order.')
        }
        assertSession(session)
        if (!mounted.current || JSON.stringify(storage(receiptKey, null)) !== orderVersion)
          throw Error('The previous order changed. Check its status again.')
        recordOrder(null)
        setLeverage(1)
      })
    } catch (e) {
      warn((e as Error).message)
    } finally {
      setClearing(false)
    }
  }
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
  const link = (
    <a
      className="link external"
      href={'https://www.phoenix.trade/markets/' + m.symbol}
      target="_blank"
      rel="noreferrer"
    >
      View orders on Phoenix <ArrowUpRight />
    </a>
  )
  if (sent)
    return (
      <>
        {sent === 'pending' ? (
          <>
            <h3>{busy ? 'Waiting for wallet' : 'Check Phoenix before retrying'}</h3>
            <p>
              {busy
                ? 'Review the transaction in your wallet.'
                : 'Trigger received no confirmation. The order may still have been sent. Check your wallet and open Phoenix orders to avoid submitting a duplicate.'}
            </p>
          </>
        ) : (
          <>
            <h3 role="status">
              {receiptStatus.state === 'confirmed'
                ? 'Confirmed on Solana'
                : receiptStatus.state === 'failed'
                  ? 'Failed on Solana'
                  : receiptStatus.state === 'unknown'
                    ? 'Status unknown'
                    : 'Submitted to Solana'}
            </h3>
            <p>
              A passive limit can rest without filling. Check positions and resting orders before placing
              another order.
            </p>
            <a
              className="secondary wide"
              href={'https://solscan.io/tx/' + sent}
              target="_blank"
              rel="noreferrer"
            >
              Check transaction ↗
            </a>
            {receiptStatus.state === 'unknown' && (
              <button className="link" onClick={receiptStatus.retry}>
                Check status again
              </button>
            )}
          </>
        )}
        <button className="primary wide" disabled={busy || clearing} onClick={() => openPanel('overview')}>
          My Phoenix account
        </button>
        <small>
          {settled && !account
            ? funds.loading
              ? 'Checking Phoenix for positions and resting orders…'
              : 'Open My Phoenix account to refresh your balance.'
            : 'Close a filled position on Phoenix, then withdraw USDC to your wallet.'}
        </small>
        {link}
        {uncertain &&
          !busy &&
          !clearing &&
          (canVerify ? (
            <label className="accept">
              <input
                type="checkbox"
                checked={verifiedOrder === orderVersion}
                onChange={(e) => verifyOrder(e.target.checked ? orderVersion : '')}
              />
              I checked my wallet and Phoenix for this order.
            </label>
          ) : (
            <small>
              {Date.now() < started + 90_000
                ? 'Wait 90 seconds before clearing an uncertain order.'
                : 'Open My Phoenix account to refresh your balance.'}
            </small>
          ))}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="secondary wide" disabled={busy || clearing || !canClear} onClick={clearOrder}>
          {clearing ? 'Checking Phoenix…' : 'I checked Phoenix · New order'}
        </button>
      </>
    )
  return (
    <form
      className="tradeForm"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <EventStrip symbol={m.symbol} />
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
              <small>{live ? 'Your limit' : 'Your estimate'}</small>
              {live
                ? +entry > 0
                  ? levelPrice(preview?.entry ?? +entry)
                  : 'N/A'
                : !priceStale
                  ? levelPrice(m.price)
                  : 'N/A'}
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
        <fieldset disabled={busy}>
          <div className="pills large tradeMode" role="group" aria-label="Trade mode">
            <button
              type="button"
              aria-pressed={live}
              disabled={!!restriction}
              aria-describedby={restriction ? 'liveRestriction' : undefined}
              onClick={() => {
                if (!live) setLeverage(1)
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
                if (live) setLeverage(1)
                choose('paper')
                warn('')
              }}
            >
              Paper trade
            </button>
          </div>
          {live &&
            !restriction &&
            (wallet ? (
              <AccountLink state={funds} open={() => openPanel('overview')} />
            ) : (
              <small className="tradeGuide">
                Connect your wallet, add USDC and review your order. Closing keeps funds on Phoenix. Withdraw
                to send them back to your wallet.
              </small>
            ))}
          {strategy ? (
            <div className="orderSetup">
              <h3>
                {strategy.name} · <span className={'side ' + strategy.side}>{strategy.side}</span>
              </h3>
              <p>{strategy.ta}</p>
            </div>
          ) : (
            !copy && (
              <div className="sides">
                {(['Long', 'Short'] as const).map((s) => (
                  <button type="button" key={s} onClick={() => switchSide(s)} aria-pressed={s === side}>
                    {s}
                  </button>
                ))}
              </div>
            )
          )}
          {exits && (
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
              {risk ? 'Risk at stop (USD)' : leverage > 1 ? 'Sizing amount (USD)' : 'Order value (USD)'}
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
            {!oversized && !invalid && reference > 0 && (
              <div className="right">
                <small>{risk ? 'Order value' : 'Estimated size'}</small>
                <b>{risk ? '$' + number(usd) : number(usd / reference, 5) + ' ' + m.symbol}</b>
              </div>
            )}
          </div>
          {oversized && (
            <small data-tone="loss">
              {leverage > 1 && usd === 0 ? (
                'Enter a sizing amount of at least $1 with up to two decimal places.'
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
          {guide && (
            <LeverageSuggestion
              guide={guide}
              selected={leverage}
              apply={() => {
                if (!guide.leverage || guide !== ticketGuide() || !sameSession(session, activeSession()))
                  return
                setLeverage(guide.leverage)
                warn('')
              }}
            />
          )}
          {exits && (
            <>
              <ExitChart
                series={series}
                side={side}
                entry={reference}
                target={+target}
                stop={+stop}
                move={(k, n) => (k === 'TP' ? take : cut)(String(n))}
                reset={() => {
                  const d = side === 'Long' ? 1 : -1
                  const base = strategy?.limit || m.mark || m.price
                  limit(String(base))
                  cut(String(strategy?.stop || +(base * (1 - 0.02 * d)).toPrecision(6)))
                  take(String(strategy?.target || +(base * (1 + 0.04 * d)).toPrecision(6)))
                }}
              />
              <div className="tradeInputs">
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
                <label className="Stop">
                  Stop ($)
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
                  Target ($)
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
              {invalid && (
                <small data-tone="loss">
                  Place the stop {side === 'Long' ? 'below' : 'above'} entry and the target{' '}
                  {side === 'Long' ? 'above' : 'below'} entry. All prices must be positive.
                </small>
              )}
            </>
          )}
          {!invalid && !oversized && reference > 0 && (
            <div className="ticketEstimates" aria-live="polite">
              {!risk && (
                <div>
                  <small>Position value</small>
                  <b>${number(usd)}</b>
                </div>
              )}
              {exits ? (
                <Projection entry={reference} target={+target} stop={+stop} size={usd / reference} />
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
          {exits && !invalid && !oversized && (
            <StopWarning
              loss={Math.abs(reference - +stop) * (usd / reference)}
              sizingUsd={sizing.sizingUsd}
            />
          )}
          {live ? (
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
                Phoenix mark {m.mark ? price(m.mark) : 'unavailable'} · Cross margin. Use a passive limit.
                Your full cross collateral is at risk. Stops can fail. Estimates exclude fees, funding, gaps
                and slippage.
              </small>
            </>
          ) : (
            <small>
              Public simulation at {tokenized ? 'the tokenized reference price' : 'CoinGecko spot'}. Simulated
              sizing only. No funds, liquidation, fees or funding.{' '}
              {strategy
                ? 'Closes at the first observed price past an exit. Gaps or delays can exceed the risk estimate.'
                : 'Close manually in Positions.'}
            </small>
          )}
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
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {blocked && !step && (preview || !overCollateral) && (
        <small className="sizingWarning" role="status" data-tone="loss">
          {issue}
        </small>
      )}
      {copyExpired && (
        <div className="note" role="status">
          This position needs a fresh check. Close this ticket and select it again in Copy Trade.
        </div>
      )}
      {changed && (
        <div className="note" role="status">
          This setup changed.{' '}
          {latest?.status === 'Triggered' ? (
            <button className="link" type="button" onClick={() => updateSetup(latest, mode)}>
              Review new levels ↗
            </button>
          ) : (
            'Return to the market for current ideas.'
          )}
        </div>
      )}
      <div className="ticketAction">
        {live &&
          wallet &&
          !restriction &&
          !changed &&
          !copyExpired &&
          !priceStale &&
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
            needsDeposit(account) && (
              <small>Wallet · {account.walletUsd} USDC. Review a deposit separately before trading.</small>
            )
          ))}
        <button
          key={mode + ':' + (step || (preview ? 'sign' : 'preview'))}
          className="primary wide"
          disabled={
            changed ||
            priceStale ||
            (live && !!restriction) ||
            copyExpired ||
            busy ||
            invalid ||
            oversized ||
            (blocked && !step) ||
            (live && connected && !account && funds.loading && !pending) ||
            !!(!step && preview && remaining && !approved)
          }
        >
          {live && restriction
            ? 'Live orders unavailable'
            : copyExpired
              ? 'Review expired'
              : priceStale
                ? 'Waiting for fresh prices'
                : busy
                  ? 'Please wait…'
                  : !live
                    ? 'Open paper ' + side.toLowerCase()
                    : step
                      ? step
                      : !preview
                        ? 'Simulate & review order'
                        : remaining
                          ? 'Review in wallet · ' + remaining + 's'
                          : 'Refresh preview'}
          <ShieldCheck />
        </button>
      </div>
    </form>
  )
}
