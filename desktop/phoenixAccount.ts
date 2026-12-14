import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, assertSession, sameSession, save, sendFunds, storage, type Session } from './model'
import { currentAccount, type FundsPreview, type FundsRequest, type PhoenixAccount } from './funds'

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
    latest.current = { id, session, value }
    publish(latest.current)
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
  useEffect(() => {
    if (!address) return
    const onChange = () => tick((n) => n + 1)
    const reload = () => {
      if (!document.hidden) void refresh()
    }
    const clock = setInterval(onChange, 1000)
    const poll = setInterval(() => {
      if (!loading) reload()
    }, 10_000)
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
  }, [address, refresh, loading])
  const data = snapshot && sameSession(snapshot.session, session) ? snapshot.value : undefined
  const account = address && navigator.onLine && currentAccount(data, address) ? data : undefined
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
export function useReceipt(session: Session | null, signature?: string) {
  const [result, set] = useState<{ signature: string; state: ReceiptState }>()
  const [version, retry] = useState(0)
  useEffect(() => {
    if (!session?.user.address || !signature || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const until = Date.now() + 30_000
    async function read() {
      const result = await api<{ state: string }>('phoenix-receipt/' + signature, session).catch(() => null)
      if (disposed || !signature) return
      const state = result?.state
      if (state === 'failed' || state === 'confirmed') set({ signature, state })
      else if (Date.now() >= until) set({ signature, state: 'unknown' })
      else {
        set({ signature, state: 'pending' })
        timer = setTimeout(read, 2500)
      }
    }
    void read()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [session, signature, version])
  const state = result && result.signature === signature ? result.state : 'checking'
  return {
    state,
    retry: () => {
      set(undefined)
      retry((n) => n + 1)
    },
  }
}
