import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, assertSession, sameSession, save, sendFunds, storage, type Session } from './model'
import { currentAccount, type FundsPreview, type FundsRequest, type PhoenixAccount } from './funds'
import { canMatch, validSignature, type Candidate } from './marketReceipt'

type Pending = { id: string; action: FundsRequest['action']; started: number; signature?: string }
const key = (address: string) => 'phoenix-pending:' + address
export const pendingFunds = (address: string) => storage<Pending | null>(key(address), null)
function record(address: string, value: Pending | null) {
  save(key(address), value)
  window.dispatchEvent(new Event('triggerFundsChanged'))
}

// Only the kind and a receipt pointer survive a navigation or interrupted wallet.
// The Web Lock also protects the check-and-write across tabs before handoff.
export async function withWalletLock(address: string, task: () => Promise<void>) {
  if (!navigator.locks)
    throw Error('Use an up-to-date browser on a secure connection to approve wallet actions.')
  await navigator.locks.request(key(address), { ifAvailable: true }, async (lock) => {
    if (!lock) throw Error('A wallet action is already in progress. Check the original window.')
    await task()
  })
}
export async function dispatch(
  preview: FundsPreview,
  request: FundsRequest,
  session: Session,
  check: () => void,
) {
  const { address } = session.user
  await withWalletLock(address, async () => {
    const guard = () => {
      if (pendingFunds(address)) throw Error('Check your previous wallet action in Phoenix first.')
      check()
    }
    const pending = { id: crypto.randomUUID(), action: request.action, started: Date.now() }
    const signature = await sendFunds(preview, request, session, guard, (signature) => {
      record(address, { ...pending, signature })
    })
    if (pendingFunds(address)?.id === pending.id) record(address, { ...pending, signature })
  })
}
export async function acknowledge(session: Session, pending: Pending) {
  const { address } = session.user
  await withWalletLock(address, async () => {
    assertSession(session)
    if (pendingFunds(address)?.id !== pending.id) throw Error('The previous transaction changed.')
    record(address, null)
  })
}

type Snapshot = { id: number; session: Session; value: PhoenixAccount | null }
export function usePhoenixAccount(session: Session | null) {
  const address = session?.user.address
  const [snapshot, publish] = useState<Snapshot>()
  const latest = useRef<Snapshot | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [, tick] = useState(0)
  const sequence = useRef(0)
  const refresh = useCallback(async () => {
    if (!session || !address) return
    const id = ++sequence.current
    setLoading(true)
    const result = await api<PhoenixAccount>('phoenix-account', session).catch(() => null)
    if (sequence.current !== id) return
    const prior = latest.current
    const value =
      currentAccount(result, address) &&
      !(prior && sameSession(prior.session, session) && prior.value && result.asOf < prior.value.asOf)
        ? result
        : null
    const snapshot = { id, session, value }
    // Hide an unavailable balance, but keep the last successful timestamp
    // as a floor so a failed poll cannot resurrect a pre-order position.
    if (value) latest.current = snapshot
    publish(snapshot)
    setLoading(false)
    return value
  }, [session, address])
  // Only a published snapshot from this request or a later successful one
  // can show balances after a receipt. A superseded refresh publishes nothing.
  const refreshAfterReceipt = useCallback(() => {
    void refresh()
    return sequence.current
  }, [refresh])
  useLayoutEffect(() => {
    if (!address) return
    void refresh()
    // Never let an old request publish after a session change or sheet dismissal.
    return () => {
      sequence.current++
    }
  }, [address, refresh])
  const data = snapshot && sameSession(snapshot.session, session) ? snapshot.value : undefined
  const account = address && navigator.onLine && currentAccount(data, address) ? data : undefined
  // Only an open position needs the faster P&L cadence. The refresh used
  // here is the same authenticated read used by the rest of the ticket.
  const interval = account?.positions.length ? 5_000 : 10_000
  useEffect(() => {
    if (!address) return
    const onChange = () => tick((n) => n + 1)
    const reload = () => {
      if (!document.hidden) void refresh()
    }
    const clock = setInterval(onChange, 1000)
    const poll = setInterval(() => {
      if (!loading) reload()
    }, interval)
    window.addEventListener('storage', onChange)
    window.addEventListener('triggerFundsChanged', onChange)
    window.addEventListener('online', reload)
    document.addEventListener('visibilitychange', reload)
    return () => {
      clearInterval(clock)
      clearInterval(poll)
      window.removeEventListener('storage', onChange)
      window.removeEventListener('triggerFundsChanged', onChange)
      window.removeEventListener('online', reload)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [address, refresh, loading, interval])
  const pending = address ? pendingFunds(address) : null
  return {
    account,
    pending,
    loading: loading || data === undefined,
    refresh,
    refreshAfterReceipt,
    snapshotId: snapshot?.id ?? 0,
  }
}
export type AccountState = ReturnType<typeof usePhoenixAccount>

export type ReceiptState = 'checking' | 'pending' | 'confirmed' | 'failed' | 'unknown'
export function useReceipt(session: Session | null, receipt?: string | Candidate, attempt?: string) {
  const candidate = typeof receipt === 'object' ? receipt : undefined
  const signature = typeof receipt === 'string' ? receipt : candidate?.signature
  const transaction = candidate?.transaction
  const receiptSlot = candidate?.receiptSlot
  const match = !!candidate
  const available =
    !!session?.user.address && validSignature(signature) && (!candidate || canMatch(candidate))
  const [result, set] = useState<{
    session: Session
    signature: string
    attempt?: string
    state: ReceiptState
  }>()
  const [version, retry] = useState(0)
  useEffect(() => {
    if (!available || !session || !signature) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const until = Date.now() + 30_000
    const read = async () => {
      const result = await api<{ state: string; signature?: string }>(
        match ? 'phoenix-order-receipt' : 'phoenix-receipt/' + signature,
        session,
        match ? { signature, transaction, receiptSlot } : undefined,
      ).catch(() => null)
      if (disposed) return
      const publish = (state: ReceiptState) => set({ session, signature, attempt, state })
      const state = result?.state
      // Exact lookups may omit the signature. Any returned ID must match.
      const checkSignature = match || result?.signature !== undefined
      if ((checkSignature && result?.signature !== signature) || (match && state === 'unmatched'))
        publish('unknown')
      else if (state === 'failed' || state === 'confirmed') publish(state)
      else if (Date.now() >= until) publish('unknown')
      else {
        publish('pending')
        timer = setTimeout(read, 2500)
      }
    }
    void read()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [session, signature, match, transaction, receiptSlot, available, attempt, version])
  const state = !available
    ? 'unknown'
    : result &&
        sameSession(result.session, session) &&
        result.signature === signature &&
        result.attempt === attempt
      ? result.state
      : 'checking'
  return {
    state,
    available,
    retry: () => {
      set(undefined)
      retry((n) => n + 1)
    },
  }
}
