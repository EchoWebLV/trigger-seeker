import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react'
import { api, assertSession, short, walletConnected, type Session } from './model'
import {
  accountIssue,
  canClose,
  currentAccount,
  maxWithdrawal,
  shortfall,
  transferAmount,
  type FundsPreview,
  type FundsRequest,
  type Holding,
  type PhoenixAccount,
} from './funds'
import {
  acknowledge,
  dispatch,
  pendingFunds,
  usePhoenixAccount,
  useReceipt,
  type AccountState,
} from './phoenixAccount'
import { entryPrice, HoldingPnl } from './HoldingPnl'
import './funds.css'

const usdc = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const decimal = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 12 })
const actionNames = { register: 'Registration', deposit: 'Deposit', withdraw: 'Withdrawal', close: 'Close' }
type Page = 'overview' | 'register' | 'deposit' | 'withdraw' | Holding
type Approval = { request: FundsRequest; preview: FundsPreview }

export function AccountLink({ state, open }: { state: AccountState; open: () => void }) {
  const { account, pending, loading } = state
  return (
    <button className="accountLink" type="button" onClick={open}>
      <Wallet />
      <span>
        <b>Phoenix account</b>
        <small>
          {pending
            ? 'Check transaction'
            : !account
              ? loading
                ? 'Checking balance…'
                : 'Balance unavailable'
              : !account.registered
                ? 'Set up to trade'
                : '$' + usdc(account.availableUsd) + ' available · Est.'}
        </small>
      </span>
      <span>
        {account?.registered && !pending ? 'Manage' : 'View'} <ChevronRight />
      </span>
    </button>
  )
}

export function AccountShortcut({ session, open }: { session: Session; open: () => void }) {
  const state = usePhoenixAccount(session)
  return <AccountLink state={state} open={open} />
}

export function PhoenixAccountPage({
  session,
  reconnect,
  initial,
}: {
  session: Session
  reconnect: () => void
  initial?: Page
}) {
  const state = usePhoenixAccount(session)
  return <PhoenixPanel state={state} session={session} reconnect={reconnect} initial={initial} />
}

function Balances({ a }: { a: PhoenixAccount }) {
  return (
    <div className="accountBalances">
      <div>
        <small>Available margin · Est.</small>
        <strong>{'$' + usdc(a.availableUsd)}</strong>
      </div>
      <div>
        <small>Cross collateral</small>
        <b>{'$' + usdc(a.collateralUsd)}</b>
      </div>
      <div>
        <small>Withdrawable · Est.</small>
        <b>{usdc(maxWithdrawal(a))} USDC</b>
      </div>
      <div className="walletBalance">
        <small>
          <Wallet /> Wallet
        </small>
        <b>{usdc(a.walletUsd)} USDC</b>
        <b>{decimal(a.walletSol)} SOL</b>
      </div>
    </div>
  )
}

function Overview({ a, go, reconnect }: { a: PhoenixAccount; go: (p: Page) => void; reconnect: () => void }) {
  const connected = walletConnected(a.address)
  return (
    <>
      <Balances a={a} />
      {!connected ? (
        <button type="button" className="primary wide" onClick={reconnect}>
          Reconnect wallet <Wallet />
        </button>
      ) : !a.registered ? (
        <button type="button" className="primary wide" onClick={() => go('register')}>
          Set up Phoenix <ChevronRight />
        </button>
      ) : (
        <div className="fundActions">
          <button type="button" className="primary" onClick={() => go('deposit')}>
            <ArrowDownLeft />
            Deposit
          </button>
          <button type="button" className="secondary" onClick={() => go('withdraw')}>
            <ArrowUpRight />
            Withdraw
          </button>
        </div>
      )}
      <small>
        {a.registered
          ? 'Closing a position leaves funds on Phoenix. Withdraw USDC to the same wallet in a separate step.'
          : 'Register once, deposit USDC, then review each order. Your wallet approves each step separately.'}
      </small>
      {a.registered && (
        <>
          <div className="holdingsTitle">
            <h3>Your positions</h3>
            <small>
              {a.openOrders} resting {a.openOrders === 1 ? 'order' : 'orders'}
            </small>
          </div>
          {!a.positions.length && <div className="emptyHoldings">No open cross positions</div>}
          {a.positions.map((p) => (
            <div className="holding" key={[p.symbol, p.netBaseLots, p.entryUsd].join(':')}>
              <div>
                <b>
                  {p.symbol}{' '}
                  <span className={'side ' + (p.netBaseLots > 0 ? 'Long' : 'Short')}>
                    {p.netBaseLots > 0 ? 'Long' : 'Short'}
                  </span>
                </b>
                <small>
                  {decimal(p.size)} {p.symbol} · Entry {entryPrice(p)} · Mark ${decimal(p.mark)}
                </small>
                <HoldingPnl holding={p} inline />
              </div>
              {canClose(p) ? (
                <button
                  type="button"
                  className="secondary"
                  aria-label={'Close ' + p.symbol + ' position'}
                  onClick={() => (connected ? go(p) : reconnect())}
                >
                  Close
                </button>
              ) : (
                <small>Read only</small>
              )}
            </div>
          ))}
          <small className="fundFoot">
            Default cross account only. Resting orders can fill later.{' '}
            <a href="https://www.phoenix.trade/" className="link" target="_blank" rel="noreferrer">
              View orders on Phoenix <ArrowUpRight />
            </a>
          </small>
        </>
      )}
    </>
  )
}

function ActionDetails({
  request,
  a,
  preview,
}: {
  request: FundsRequest
  a: PhoenixAccount
  preview?: FundsPreview
}) {
  if (request.action === 'register')
    return (
      <p>
        Create a Phoenix cross account for this wallet. Phoenix co-signs and submits this registration. No
        USDC moves and no order opens.
      </p>
    )
  if (request.action === 'close') {
    const p = a.positions.find(
      (row) => row.symbol === request.symbol && row.netBaseLots === request.netBaseLots,
    )
    const sell = request.netBaseLots > 0
    return (
      <>
        <div className="fundDetails closeQuote">
          <div>
            Full {sell ? 'long' : 'short'}
            <b>{p ? (sell ? 'Sell ' : 'Buy ') + decimal(p.size) + ' ' + request.symbol : 'Unavailable'}</b>
          </div>
          {p && <HoldingPnl holding={p} inline />}
          {p && (
            <div>
              Entry<b>{entryPrice(p)}</b>
            </div>
          )}
          <div>
            Reference mark<b>${decimal(request.mark)}</b>
          </div>
          {preview?.limit && (
            <div>
              {sell ? 'Minimum sell price' : 'Maximum buy price'}
              <b>${decimal(preview.limit)}</b>
            </div>
          )}
        </div>
        <small className="closeTerms">
          Reduce only. Phoenix must fill the full size immediately within 1% of the reference mark or cancel.{' '}
          Funds stay on Phoenix.{' '}
          {a.openOrders ? (
            <strong>
              {a.openOrders} resting {a.openOrders === 1 ? 'order' : 'orders'} can still fill.
            </strong>
          ) : (
            'Resting orders can still fill.'
          )}
        </small>
      </>
    )
  }
  const deposit = request.action === 'deposit'
  return (
    <>
      {preview && (
        <div className="fundDetails">
          <div>
            {deposit ? 'Deposit' : 'Withdraw'}
            <b>{usdc(request.amountUsd)} USDC</b>
          </div>
          <div>
            From<b>{deposit ? 'Wallet ' + short(a.address) : 'Phoenix cross'}</b>
          </div>
          <div>
            To<b>{deposit ? 'Phoenix cross' : 'Wallet ' + short(a.address)}</b>
          </div>
        </div>
      )}
      <p>
        {deposit
          ? 'Move USDC from this wallet into Phoenix cross collateral. All cross collateral is at risk of liquidation. Trading requires a separate approval.'
          : 'Return USDC to this wallet. The fee is additional. Withdrawing leaves less margin and can increase liquidation risk. Check your wallet for settlement.'}
      </p>
    </>
  )
}

type SettlementProps = {
  state: AccountState
  session: Session
  busy: boolean
  done: (next?: 'withdraw') => void
}
function Settlement({ state, session, busy, done }: SettlementProps) {
  const pending = state.pending!
  const { state: outcome, retry } = useReceipt(session, busy ? undefined : pending.signature)
  const [verified, verify] = useState(false)
  const [error, warn] = useState('')
  const clearing = useRef(false)
  const [requiredRead, setRequiredRead] = useState<number>()
  const terminal = outcome === 'confirmed' || outcome === 'failed'
  const { account, refreshAfterReceipt, snapshotId } = state
  useLayoutEffect(() => {
    if (terminal) setRequiredRead(refreshAfterReceipt())
  }, [terminal, refreshAfterReceipt])
  const refreshed = !!account && requiredRead !== undefined && snapshotId >= requiredRead
  const checking = !!pending.signature && (outcome === 'checking' || outcome === 'pending')
  const allowCheck = !checking && !busy && Date.now() >= pending.started + 90_000
  const canContinue = !busy && !!account && (terminal ? refreshed : allowCheck && verified)
  const showClose = pending.action === 'close' && outcome === 'confirmed' && refreshed
  const canWithdraw =
    showClose &&
    account.registered &&
    !account.positions.length &&
    !account.openOrders &&
    maxWithdrawal(account) > 0 &&
    walletConnected(account.address)
  async function finish(next?: 'withdraw') {
    if (clearing.current || !canContinue || (next && !canWithdraw)) return
    clearing.current = true
    try {
      await acknowledge(session, pending)
      done(next)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      clearing.current = false
    }
  }
  return (
    <div className="settlement">
      <h3 role="status">
        {actionNames[pending.action]} ·{' '}
        {busy
          ? 'Waiting for wallet'
          : outcome === 'confirmed'
            ? 'Confirmed on Solana'
            : outcome === 'failed'
              ? 'Failed on Solana'
              : checking
                ? 'Checking Solana…'
                : 'Status unknown'}
      </h3>
      <p>
        {busy
          ? 'Complete the request in your wallet.'
          : terminal && !refreshed
            ? 'Waiting for a fresh account balance.'
            : outcome === 'confirmed'
              ? showClose
                ? account.positions.length
                  ? 'Check the positions still open below. Funds stay on Phoenix.'
                  : 'No open cross positions. Funds stay on Phoenix until you withdraw.'
                : 'Check the updated balances below. Allow time for settlement before another transaction.'
              : outcome === 'failed'
                ? 'Check the latest balances and any network fees before continuing.'
                : 'This transaction may still settle. Check your wallet and Phoenix before acting again.'}
      </p>
      {pending.signature && (
        <a
          className="link"
          target="_blank"
          rel="noreferrer"
          href={'https://solscan.io/tx/' + pending.signature}
        >
          Check transaction <ArrowUpRight />
        </a>
      )}
      {account && (!terminal || refreshed) && (
        <>
          <Balances a={account} />
          <small>
            {account.registered ? 'Registered' : 'Registration not yet visible'} · {account.positions.length}{' '}
            open {account.positions.length === 1 ? 'position' : 'positions'} · {account.openOrders} resting{' '}
            {account.openOrders === 1 ? 'order' : 'orders'}
            {showClose && account.openOrders > 0 ? ' can still fill' : ''}
          </small>
          {pending.action === 'close' &&
            account.positions.map((p) => (
              <small key={p.symbol}>
                {decimal(p.size)} {p.symbol} {p.netBaseLots > 0 ? 'long' : 'short'}
                <HoldingPnl holding={p} inline />
              </small>
            ))}
        </>
      )}
      {!terminal && !busy && !checking && (
        <>
          {pending.signature && (
            <button className="secondary wide" type="button" onClick={retry}>
              Check status again
            </button>
          )}
          {allowCheck ? (
            <label className="accept">
              <input type="checkbox" checked={verified} onChange={(e) => verify(e.target.checked)} />I checked
              my wallet and Phoenix for this transaction.
            </label>
          ) : (
            <small>Wait 90 seconds before clearing an uncertain request.</small>
          )}
        </>
      )}
      {(terminal || allowCheck) && (
        <button className="primary wide" type="button" disabled={!canContinue} onClick={() => void finish()}>
          {terminal ? 'Continue' : 'Clear checked request'} <ChevronRight />
        </button>
      )}
      {canWithdraw && (
        <button
          type="button"
          className="secondary wide"
          disabled={!canContinue}
          onClick={() => void finish('withdraw')}
        >
          Withdraw USDC <ArrowUpRight />
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

type PanelProps = {
  session: Session
  state: AccountState
  reconnect: () => void
  initial?: Page
  sizingAmount?: number
  back?: () => void
}

export function PhoenixPanel({
  session,
  state,
  reconnect,
  initial = 'overview',
  sizingAmount = 0,
  back,
}: PanelProps) {
  const { account, loading, pending, refresh } = state
  const { address } = session.user
  const [page, change] = useState<Page>(initial)
  const [entered, edit] = useState<string>()
  const target = page === 'deposit' && entered === undefined ? sizingAmount : 0
  const suggested = account ? shortfall(target, account.availableUsd) : 0
  const amount = entered ?? (suggested ? String(suggested) : '')
  const [review, setReview] = useState<Approval>()
  const [accepted, accept] = useState(false)
  const [error, warn] = useState('')
  const [busy, working] = useState(false)
  const lock = useRef(false)
  const panel = useRef<HTMLElement>(null)
  const live = useRef({ account, review, accepted, session })
  const closeEpoch = useRef(0)
  // Only an explicit Close or Refresh close price opens a holding page.
  // Consume the intent once, even on failure. Polls must never retry it.
  const closeIntent = useRef(typeof initial === 'object' ? initial : undefined)
  const action = typeof page === 'string' ? page : 'close'
  const draft: FundsRequest | undefined =
    page === 'overview'
      ? undefined
      : typeof page === 'object'
        ? { action: 'close', symbol: page.symbol, netBaseLots: page.netBaseLots, mark: page.mark }
        : page === 'register'
          ? { action: 'register' }
          : { action: page, amountUsd: transferAmount(amount) }
  const request = review?.request ?? draft
  function reviewIssue(a: PhoenixAccount, r: FundsRequest, preview?: FundsPreview) {
    // The same number of lots can belong to a replacement position.
    if (
      r.action === 'close' &&
      typeof page === 'object' &&
      a.positions.find((p) => p.symbol === r.symbol)?.entryUsd !== page.entryUsd
    )
      return 'Your position changed. Review it again in your Phoenix account.'
    return accountIssue(a, r, preview, target)
  }
  const issue = request && account ? reviewIssue(account, request, review?.preview) : ''
  const remaining = review ? Math.max(0, Math.floor((review.preview.expires - Date.now()) / 1000)) : 0
  const canApprove = !!(review && account && remaining && !issue && !pending && walletConnected(address))
  const latestHolding =
    request?.action === 'close'
      ? account?.positions.find((p) => p.symbol === request.symbol && p.netBaseLots === request.netBaseLots)
      : undefined
  const reprice =
    request?.action === 'close' &&
    account &&
    latestHolding &&
    latestHolding.mark !== request.mark &&
    (issue || !remaining) &&
    !reviewIssue(account, { ...request, mark: latestHolding.mark }, review?.preview)
  useLayoutEffect(() => {
    live.current = { account, review, accepted: accepted && canApprove, session }
    if (!canApprove && accepted) accept(false)
  }, [account, review, accepted, canApprove, session])
  useLayoutEffect(() => {
    if (action !== 'close' || pending) return
    // Revoke the current approval synchronously, including while its final
    // balance read is in flight. A tab becoming visible cannot revive it.
    const revoke = () => {
      closeEpoch.current++
      live.current.accepted = false
      accept(false)
    }
    const hide = () => {
      if (document.hidden) revoke()
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', revoke)
    window.addEventListener('offline', revoke)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', revoke)
      window.removeEventListener('offline', revoke)
    }
  }, [action, pending])
  useLayoutEffect(() => {
    if (pending || !account || !target || review?.request.action !== 'deposit') return
    if (review.request.amountUsd !== suggested) {
      setReview(undefined)
      accept(false)
      warn('Available margin changed. Review the updated deposit.')
    }
  }, [pending, account, target, review, suggested])
  useLayoutEffect(() => {
    const sheet = panel.current?.closest('.sheet')
    if (sheet) sheet.scrollTop = 0
    panel.current?.focus({ preventScroll: true })
  }, [page, review, pending?.id])
  useLayoutEffect(() => {
    if (typeof page !== 'object' || closeIntent.current !== page) return
    if (!pending && !account && loading) return
    closeIntent.current = undefined
    if (!account || pending || review || issue || !walletConnected(address) || document.hidden) return
    void submit()
  })
  function go(next: Page) {
    closeIntent.current = typeof next === 'object' ? next : undefined
    change(next)
    setReview(undefined)
    accept(false)
    warn('')
    edit(undefined)
  }
  // Without an explicit, current approval this can only request a preview.
  async function submit(signing?: Approval) {
    if (!request || !account || lock.current || issue || pending) return
    if (signing && (signing !== review || !accepted || !canApprove)) return
    const epoch = closeEpoch.current
    function guard() {
      assertSession(session)
      const now = live.current
      if (signing?.request.action === 'close' && (document.hidden || epoch !== closeEpoch.current))
        throw Error('This close was interrupted. Review it again.')
      if (
        !panel.current ||
        now.session !== session ||
        !navigator.onLine ||
        !walletConnected(address) ||
        pendingFunds(address) ||
        !currentAccount(now.account, address)
      )
        throw Error('Your account changed or became unavailable. Review it again.')
      if (signing && (!now.accepted || now.review !== signing || signing.preview.expires <= Date.now()))
        throw Error('This review expired or changed. Review it again.')
      const reason = reviewIssue(now.account, request!, signing?.preview)
      if (reason) throw Error(reason)
    }
    lock.current = true
    working(true)
    warn('')
    try {
      guard()
      if (signing) {
        const a = await refresh()
        if (!a) throw Error('Could not verify the current account. Refresh and review it again.')
        const reason = reviewIssue(a, request, signing.preview)
        if (reason) throw Error(reason)
        guard()
        await dispatch(signing.preview, request, session, guard)
      } else {
        const preview = await api<FundsPreview>('phoenix-intent', session, request)
        const { checkedFunds } = await import('./fundsWire')
        await checkedFunds(preview, request, address)
        guard()
        setReview({ preview, request })
        accept(false)
      }
    } catch (e) {
      setReview(undefined)
      accept(false)
      warn((e as Error).message)
    } finally {
      working(false)
      lock.current = false
    }
  }
  const editing = page === 'deposit' || page === 'withdraw'
  const needsWallet = !walletConnected(address)
  const heading =
    action === 'register'
      ? 'Set up Phoenix'
      : action === 'deposit'
        ? 'Deposit USDC'
        : action === 'withdraw'
          ? 'Withdraw USDC'
          : typeof page === 'object'
            ? 'Close ' + page.symbol
            : 'Phoenix account'
  return (
    <section
      className="fundsPanel"
      data-close={action === 'close' && !pending}
      ref={panel}
      tabIndex={-1}
      aria-label={action === 'close' && !pending ? heading : 'Phoenix account'}
    >
      <div className="fundHeader">
        <div>
          <b>{pending ? 'Phoenix account' : heading}</b>
          <details className="fundAddress">
            <summary>Solana mainnet · {short(address)}</summary>
            <code>{address}</code>
          </details>
        </div>
        <button
          className="icon"
          aria-label="Refresh Phoenix account"
          type="button"
          onClick={() => void refresh()}
          disabled={loading || busy}
        >
          <RefreshCw className={loading ? 'spinning' : undefined} />
        </button>
      </div>
      {!account && (
        <div className="note" role="status">
          {loading ? 'Checking Phoenix…' : 'Account unavailable or out of date. Refresh before continuing.'}
        </div>
      )}
      {pending ? (
        <Settlement
          key={pending.id}
          session={session}
          state={state}
          busy={busy}
          done={(next) => {
            go(next ?? 'overview')
            if (!next && back) back()
          }}
        />
      ) : (
        account &&
        (!request ? (
          <Overview a={account} go={go} reconnect={reconnect} />
        ) : (
          <>
            {!review && editing && (
              <>
                <label className="fundInput">
                  Amount in USDC
                  <input
                    inputMode="decimal"
                    value={amount}
                    placeholder="0.00"
                    autoComplete="off"
                    disabled={busy}
                    maxLength={24}
                    onChange={(e) => {
                      edit(e.target.value)
                      warn('')
                    }}
                  />
                </label>
                <div className="fundHint">
                  <small>
                    {page === 'deposit' ? 'Wallet' : 'Withdrawable · Est.'} ·{' '}
                    {usdc(page === 'deposit' ? account.walletUsd : maxWithdrawal(account))} USDC
                  </small>
                  {page === 'withdraw' && (
                    <button
                      type="button"
                      className="link"
                      disabled={busy || !maxWithdrawal(account)}
                      onClick={() => edit(String(maxWithdrawal(account)))}
                    >
                      Max
                    </button>
                  )}
                </div>
                {page === 'withdraw' && account.withdrawFeeUsd !== undefined && (
                  <small>Withdrawal fee · {usdc(account.withdrawFeeUsd)} USDC</small>
                )}
                {page === 'deposit' && !!suggested && (
                  <small>
                    {usdc(suggested)} USDC is the estimated shortfall for your sizing amount. Fees and margin
                    requirements can change.
                  </small>
                )}
              </>
            )}
            <ActionDetails a={account} request={request} preview={review?.preview} />
            {review && (
              <>
                <div className="fundDetails">
                  <div>
                    Network fee · Est.<b>{decimal(review.preview.feeLamports / 1e9)} SOL</b>
                  </div>
                  <div>
                    Account rent · Est.<b>{decimal(review.preview.rentLamports / 1e9)} SOL</b>
                  </div>
                  <div>
                    {action === 'close' ? 'Phoenix standard fee' : 'Phoenix fee'} · Est.
                    <b>{decimal(review.preview.feeUsd)} USDC</b>
                  </div>
                  <div>
                    Wallet SOL<b>{decimal(account.walletSol)} SOL</b>
                  </div>
                </div>
                <label className="accept">
                  <input
                    type="checkbox"
                    disabled={busy || !canApprove}
                    checked={accepted && canApprove}
                    onChange={(e) => accept(e.target.checked)}
                  />
                  {action === 'close'
                    ? 'I reviewed the full close and estimated fees.'
                    : 'I reviewed this ' +
                      actionNames[request.action].toLowerCase() +
                      ' and the estimated costs.'}
                </label>
              </>
            )}
            {issue && !(editing && !amount && account.walletSol > 0) && (
              <small role="status" data-tone="loss">
                {issue}
              </small>
            )}
            {needsWallet ? (
              <button type="button" className="primary wide" disabled={busy} onClick={reconnect}>
                Reconnect wallet
              </button>
            ) : reprice ? (
              <button
                type="button"
                className="primary wide"
                disabled={busy}
                onClick={() => go(latestHolding)}
              >
                Refresh close price <RefreshCw />
              </button>
            ) : (
              <button
                type="button"
                key={review ? 'sign' : 'review'}
                className="primary wide"
                disabled={busy || !!issue || (!!review && !!remaining && (!accepted || !canApprove))}
                onClick={() => void submit(remaining ? review : undefined)}
              >
                {busy
                  ? action === 'close' && !review
                    ? 'Checking close price…'
                    : 'Please wait…'
                  : review
                    ? remaining
                      ? 'Approve in wallet · ' + remaining + 's'
                      : 'Refresh review'
                    : 'Review ' + actionNames[request.action].toLowerCase()}{' '}
                <ShieldCheck />
              </button>
            )}
            {review && action !== 'close' && (
              <button
                type="button"
                className="secondary wide"
                disabled={busy}
                onClick={() => {
                  setReview(undefined)
                  accept(false)
                }}
              >
                Edit request
              </button>
            )}
          </>
        ))
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!pending && page !== 'overview' && (
        <button type="button" className="link fundBack" disabled={busy} onClick={() => go('overview')}>
          <ArrowLeft />
          Phoenix account
        </button>
      )}
      {back && (
        <button type="button" className="link fundBack" disabled={busy} onClick={back}>
          <ArrowLeft />
          Back to ticket
        </button>
      )}
    </section>
  )
}
