import { getWallets } from '@wallet-standard/app'
import {
  SolanaSignMessage,
  SolanaSignAndSendTransaction,
  SolanaSignTransaction,
  type SolanaSignMessageFeature,
  type SolanaSignAndSendTransactionFeature,
  type SolanaSignTransactionFeature,
} from '@solana/wallet-standard-features'
import type { Wallet, WalletAccount } from '@wallet-standard/base'
import type { StandardConnectFeature } from '@wallet-standard/features'
import bs58 from 'bs58'
import { marketReceiptKey, verifyMarketSignature, type OrderReceipt } from './marketReceipt.ts'
import type { MarketFilter } from './markets'
import type { Exposure } from './leverage'
import { currentAccount, type FundsPreview, type FundsRequest, type PhoenixAccount } from './funds.ts'
import type { LeverageGuide } from './guide'

export type User = { id: string; name: string; address: string }
export type Session = { token: string; user: User }
export type Market = {
  name: string
  symbol: string
  category?: Exclude<MarketFilter, 'All'>
  liveEnabled?: boolean
  liveReason?: string
  stale?: boolean
  price: number
  change: number | null
  high: number | null
  low: number | null
  updated: number
  fetchedAt?: number
  mark: number
  markTime: number
  funding: number
  openInterest: number
  volume: number | null
  spark: number[]
}
export type Side = 'Long' | 'Short'
export type Thread = {
  id: string
  reactions: { emoji: string; count: number; mine: boolean }[]
  comments: { id: string; author: User; text: string; created: number }[]
}
export type Score = { trades: number; losses?: number; winRate: number; mean: number; drawdown: number }
export type Signal = {
  id: string
  setupId: string
  symbol: string
  name: string
  side: Side
  entry: number
  target: number
  stop: number
  started: number
  expires: number
  ended: number
  exit: number
  status: string
  ta: string
}
export type Opportunity = { symbol: string; price: number; rank: number; setup: Setup }
export type Scan = { items: Opportunity[]; updated: number; scanned: number; total: number }
export type Setup = Thread & {
  leverageGuide?: LeverageGuide
  signalId: string
  started: number
  expires: number
  score: Score
  indicators: {
    ema9: number
    ema21: number
    rsi: number
    volumeRatio: number | null
    volatility: number
    support: number
    resistance: number
  }
  conviction: { phoenix: number; paper: number }
  ta: string
  limit: number
  side: Side
  entry: number
  target: number
  stop: number
  name: string
  reason: string
  status: string
}
export type Post = Thread & {
  author: User
  text: string
  symbol: string
  created: number
  side: Side | 'Neutral'
  positionId: string
}
export type Position = {
  id: string
  mode: 'paper' | 'phoenix'
  leverage?: number
  sizingUsd?: number
  opened: number
  closed: number
  side: Side
  symbol: string
  size: number
  pnl: number
  mark: number
  entry: number
  author: User
  events: { time: number; text: string }[]
  verifiedAt?: number
  unpriced?: boolean
  setupId?: string
  signalId?: string
  custom?: boolean
  closeReason?: string
  stop?: number
  target?: number
}
export const syncDelayed = (p: Position, now = Date.now()) =>
  p.mode === 'phoenix' && !p.closed && (!p.verifiedAt || Math.abs(now - p.verifiedAt) > 180000)

type RecordStats = { closed: number; open: number; wins: number; winRate: number; netPnl: number }
export type Profile = {
  reputation: { paper: RecordStats; phoenix: RecordStats; completedTheses: number; openTheses: number }
  user: User
  posts: Post[]
  positions: Position[]
  followers: number
  following: boolean
}
export type Alert = {
  copyExit?: boolean
  authorId?: string
  positionId?: string
  setupId?: string
  signalId?: string
  time: number
  symbol: string
  id: string
  text: string
}
export type Fill = {
  timestamp: number
  price: string
  baseQty: string
  quoteQty: string
  transactionSignature: string
}
export type Room = {
  history: Signal[]
  market: Market
  chart: [number, number][]
  posts: Post[]
  positions: Position[]
  strategies: Setup[]
  people: User[]
  following: string[]
  watching: string[]
  stale: boolean
  updated: number
}
export type Replay = { ts: number; px: number; exit: number; end: number; side: Side; net: number }
export type Preview = {
  transaction: string
  receiptSlot?: number
  address: string
  execution?: 'market'
  limitTicks?: string
  limit?: number
  leverage?: number
  sizingUsd?: number
  exposure?: Exposure
  expires: number
  size: number
  symbol: string
  side: Side
  usd: number
  entry: number
  target: number
  stop: number
  fee: number
  createsAccount: boolean
  baseLots: string
  entryTicks: string
  targetTicks: string
  stopTicks: string
}
export function thesisAttachments(mine: Position[], stance: Post['side'], selected: string) {
  const available = mine.filter((p) => p.closed === 0 && p.side === stance && !syncDelayed(p))
  return { available, expired: !!selected && !available.some((p) => p.id === selected) }
}
export const reactions = ['🔥', '🐂', '🐻', '👀', '❤️', '🤝']
export const number = (x: number, n = 2) =>
  x.toLocaleString('en-US', { minimumFractionDigits: n, maximumFractionDigits: n })
export const levelPrice = (x: number) => '$' + x.toLocaleString('en-US', { maximumSignificantDigits: 7 })
export const price = (x: number) =>
  '$' + number(x, x >= 10 ? 2 : x >= 1 ? 3 : x >= 0.1 ? 4 : x >= 0.01 ? 5 : 7)
export const percent = (x: number) => (x > 0 ? '+' : '') + number(x) + '%'
export const currency = (n: number) => (n < 0 ? '−' : '+') + '$' + number(Math.abs(n))
export const compact = (n: number) =>
  n ? '$' + Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(n) : '···'
export const age = (n: number) => {
  const s = Math.max(0, Math.floor((Date.now() - n) / 1e3))
  return s < 60
    ? 'now'
    : s < 3600
      ? Math.floor(s / 60) + 'm'
      : s < 86400
        ? Math.floor(s / 3600) + 'h'
        : Math.floor(s / 86400) + 'd'
}
export const stamp = (n: number) =>
  new Date(n).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
export const short = (a: string) => a.slice(0, 4) + '…' + a.slice(-4)
export function storage<T>(k: string, byDefault: T): T {
  try {
    return JSON.parse(localStorage.getItem('trigger:' + k) ?? 'null') ?? byDefault
  } catch {
    return byDefault
  }
}
export const save = (k: string, v: unknown) => localStorage.setItem('trigger:' + k, JSON.stringify(v))
export function activeSession() {
  return storage<Session | null>('session', null)
}
export function sameSession(a: Session | null, b: Session | null) {
  return a?.token === b?.token && a?.user.id === b?.user.id && a?.user.address === b?.user.address
}
export function assertSession(displayed: Session | null) {
  if (!sameSession(displayed, activeSession())) {
    window.dispatchEvent(new Event('triggerSessionChanged'))
    throw Error('Your account changed in another window. Review the action again.')
  }
}
// Storage can change between a click and dispatch. It may invalidate a request, never authorize one.
export async function api<T>(path: string, displayed: Session | null, body?: object): Promise<T> {
  assertSession(displayed)
  const publicSizing = path.startsWith('sizing/')
  const token = publicSizing ? undefined : displayed?.token
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token && !['guest', 'challenge', 'login'].includes(path)) headers.Authorization = 'Bearer ' + token
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    cache:
      publicSizing || path.startsWith('exposure/') || path.startsWith('phoenix-') ? 'no-store' : undefined,
    credentials: publicSizing ? 'omit' : undefined,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(18000),
  })
  if (!res.ok) {
    if (
      res.status === 401 &&
      !['login', 'challenge'].includes(path) &&
      token &&
      sameSession(displayed, activeSession())
    ) {
      save('session', null)
      window.dispatchEvent(new Event('triggerSessionChanged'))
    }
    throw Object.assign(Error((await res.json().catch(() => ({}))).error || 'Could not reach Pings'), {
      status: res.status,
    })
  }
  const result = await res.json()
  if (path !== 'logout') assertSession(displayed)
  // Only an authenticated, fresh account read can restore a previously chosen wallet.
  if (path === 'phoenix-account' && !body && token && displayed && mayRestore)
    restoreWallet(displayed, result)
  return result
}
export const installed = () =>
  getWallets()
    .get()
    .filter((w) => 'standard:connect' in w.features && SolanaSignMessage in w.features)
export function canTrade(wallet: Wallet) {
  const feature = (wallet.features as Partial<SolanaSignAndSendTransactionFeature>)[
    SolanaSignAndSendTransaction
  ]
  return typeof feature?.signAndSendTransaction === 'function'
}
const walletHint = 'trigger:wallet'
const mainnet = (account: WalletAccount) =>
  Array.isArray(account.chains) && account.chains.includes('solana:mainnet')
let connected: { wallet: Wallet; session: Session; source: 'login' | 'reconnect' | 'restore' } | undefined
let mayRestore = true

function uniqueProvider(name: string) {
  const matches = getWallets()
    .get()
    .filter((wallet) => wallet.name === name)
  return matches.length === 1 ? matches[0] : undefined
}
function tradingAccount(wallet: Wallet, address: string, requireSingle = true) {
  if (!canTrade(wallet) || !installed().includes(wallet)) return
  const accounts = wallet.accounts.filter(mainnet)
  if (requireSingle && accounts.length !== 1) return
  const matching = accounts.filter((account) => account.address === address)
  if (matching.length === 1) return matching[0]
}
function restoreWallet(session: Session, data: PhoenixAccount) {
  const { address } = session.user
  if (document.hidden || !navigator.onLine || !currentAccount(data, address)) return
  mayRestore = false
  try {
    const hint = JSON.parse(sessionStorage.getItem(walletHint) || 'null')
    if (!hint?.name || hint.address !== address) return
    const wallet = uniqueProvider(hint.name)
    if (wallet && tradingAccount(wallet, address)) connected = { wallet, session, source: 'restore' }
  } catch {
    // Missing storage or an unavailable provider leaves an explicit reconnect.
  }
}
function linkWallet(wallet: Wallet, session: Session, source: 'login' | 'reconnect') {
  connected = { wallet, session, source }
  try {
    sessionStorage.setItem(walletHint, JSON.stringify({ name: wallet.name, address: session.user.address }))
  } catch {
    // The wallet can still be used until this page is reloaded.
  }
  return session
}
export async function signIn(wallet: Wallet, displayed: Session | null, guard?: () => void) {
  assertSession(displayed)
  guard?.()
  mayRestore = false
  const features = wallet.features as StandardConnectFeature & SolanaSignMessageFeature
  const { accounts } = await features['standard:connect'].connect()
  assertSession(displayed)
  guard?.()
  const authorized = accounts.filter(mainnet)
  if (displayed?.user.address && authorized.length > 1)
    throw Error('Choose a single Solana mainnet account in your wallet.')
  const [account] = authorized
  if (!account) throw Error('Choose a Solana mainnet account')
  const address = account.address
  if (displayed?.token && address && displayed.user.address === address && canTrade(wallet)) {
    const data = await api<PhoenixAccount>('phoenix-account', displayed)
    guard?.()
    const live = tradingAccount(wallet, address)
    if (!live || document.hidden || !navigator.onLine || !currentAccount(data, address))
      throw Error('Could not verify this wallet. Check your account and reconnect.')
    return linkWallet(wallet, displayed, 'reconnect')
  }
  const { message } = await api<{ message: string }>('challenge', displayed, { address, brand: 'Pings' })
  const nonce = message.split('\n')[2]?.slice(7)
  if (
    !/^[a-f0-9]{48}$/.test(nonce) ||
    message !==
      'Sign in to Pings\nWallet: ' +
        address +
        '\nNonce: ' +
        nonce +
        '\nThis verifies your wallet. No transaction or transfer.'
  )
    throw Error('Unexpected sign-in challenge')
  guard?.()
  const [signed] = await features[SolanaSignMessage].signMessage({
    account,
    message: new TextEncoder().encode(message),
  })
  guard?.()
  const session = await api<Session>('login', displayed, {
    address,
    message,
    signature: btoa(String.fromCharCode(...signed.signature)),
  })
  if (session.user.address !== account.address) throw Error('The wallet and account do not match.')
  assertSession(displayed)
  guard?.()
  return linkWallet(wallet, session, 'login')
}
export function unlink() {
  mayRestore = false
  connected = undefined
  try {
    sessionStorage.removeItem(walletHint)
  } catch {
    // Storage may be disabled.
  }
}
// Providers can replace an authorized account object without changing its address.
// Keep the connection identity stable, but resolve the live object at every handoff.
function liveSigner(address: string) {
  const connection = connected
  if (
    !connection ||
    address !== connection.session.user.address ||
    !sameSession(connection.session, activeSession())
  )
    return
  const { wallet, source } = connection
  if (source === 'restore' && uniqueProvider(wallet.name) !== wallet) return
  const account = tradingAccount(wallet, address, source !== 'login')
  if (account) return { connection, wallet, account }
}
export function walletConnected(address: string) {
  return !!liveSigner(address)
}
function signingWallet(address: string) {
  const signer = liveSigner(address)
  if (!signer) throw Error('Reconnect the matching Solana wallet before signing.')
  return signer
}

export async function sendFunds(
  preview: FundsPreview,
  request: FundsRequest,
  session: Session,
  checkReview: () => void,
  beforeDispatch: (signature?: string) => void,
) {
  const address = session.user.address
  const { checkedFunds, checkedRegistrationSignature } = await import('./fundsWire')
  const transaction = await checkedFunds(preview, request, address)
  const { wallet, connection } = signingWallet(address)
  const guard = () => {
    assertSession(session)
    const signer = signingWallet(address)
    if (connection !== signer.connection || preview.expires <= Date.now())
      throw Error('The wallet changed or the review expired. Review the action again.')
    checkReview()
    return signer.account
  }
  const chain = 'solana:mainnet'
  if (request.action === 'register') {
    const feature = (wallet.features as Partial<SolanaSignTransactionFeature>)[SolanaSignTransaction]
    if (!feature) throw Error('Use a wallet with Solana transaction signing to set up Phoenix.')
    const account = guard()
    // The wallet may modify its input in place. Retain the checked original.
    const [result] = await feature.signTransaction({ account, chain, transaction: transaction.slice() })
    const signed = checkedRegistrationSignature(transaction, result?.signedTransaction)
    const signature = checkedSignature(signed.slice(1, 65))
    guard()
    beforeDispatch(signature)
    const response = await api<{ signature: string }>('phoenix-register', session, {
      transaction: btoa(String.fromCharCode(...signed)),
    })
    if (response?.signature !== signature)
      throw Error('Registration receipt mismatch. Check your wallet and Phoenix before retrying.')
    return signature
  }
  const feature = (wallet.features as Partial<SolanaSignAndSendTransactionFeature>)[
    SolanaSignAndSendTransaction
  ]
  if (!feature) throw Error('Use a wallet that can sign and send Solana transactions.')
  const account = guard()
  beforeDispatch()
  const [submitted] = await feature.signAndSendTransaction({ account, chain, transaction })
  return checkedSignature(submitted?.signature)
}
export async function sendOrder(
  preview: Preview,
  request: import('./order').Request,
  beforeDispatch: () => void,
  record: (result: Pick<OrderReceipt, 'signature' | 'candidate' | 'declined'>) => void,
) {
  if (preview.expires < Date.now()) throw Error('Order preview expired. Request a fresh quote.')
  const { checkedOrder } = await import('./order')
  const signer = request.execution === 'market' ? await marketReceiptKey(preview.address) : undefined
  const transaction = checkedOrder(preview, request)
  const { wallet, account } = signingWallet(preview.address)
  const feature = (wallet.features as Partial<SolanaSignAndSendTransactionFeature>)[
    SolanaSignAndSendTransaction
  ]
  if (!feature) throw Error('This wallet cannot submit transactions. Use Phoenix directly.')
  // checkedOrder requires exactly one signer. Preserve a private copy of
  // the message before handing the mutable wire bytes to an external wallet.
  const message = signer ? transaction.slice(65) : undefined
  const { transaction: original, receiptSlot } = preview
  beforeDispatch()
  let signature: string
  try {
    const [submitted] = await feature.signAndSendTransaction({
      account,
      chain: 'solana:mainnet',
      transaction,
    })
    signature = checkedSignature(submitted?.signature)
  } catch (error) {
    // A wallet error after handoff cannot rule out a submission. Retain the
    // attempt and never display arbitrary wallet text as a settlement result.
    record({ declined: (error as { code?: number } | null)?.code === 4001 })
    return
  }
  if (message && signer) {
    // Persist first so an interrupted verifier cannot discard the wallet ID.
    record({ candidate: { signature, transaction: original, receiptSlot } })
    try {
      await verifyMarketSignature(signer, message, signature)
    } catch {
      return
    }
  }
  record({ signature })
}
export function checkedSignature(signature?: Uint8Array) {
  if (!(signature instanceof Uint8Array) || signature.length !== 64 || !signature.some((byte) => byte !== 0))
    throw Error('The wallet did not return a valid signature. Check Phoenix before retrying.')
  return bs58.encode(signature)
}
