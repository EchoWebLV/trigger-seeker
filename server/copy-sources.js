import bs58 from 'bs58'
import { setTimeout as sleep } from 'node:timers/promises'
import { symbols } from './markets.js'
import { program, rpcUrl } from './phoenix.js'
import assets from '../desktop/rwa-markets.json' with { type: 'json' }
import markets from '../desktop/phoenix-markets.json' with { type: 'json' }

const phoenix = 'https://perp-api.phoenix.trade/v1/'
const hyperliquid = 'https://api.hyperliquid.xyz/info'
const venues = ['Phoenix', 'Hyperliquid']
const evm = (s) => typeof s === 'string' && /^0x[0-9a-f]{40}$/i.test(s)
const base58 = (s, n = 32) =>
  typeof s === 'string' && s.length <= 90 && /^[1-9A-HJ-NP-Za-km-z]+$/.test(s) && bs58.decode(s).length === n
const positive = (n) => Number.isFinite(n) && n > 0
const decimal = (x) =>
  typeof x === 'number' || (typeof x === 'string' && /^-?\d+(?:\.\d+)?$/.test(x)) ? Number(x) : NaN
const bySize = (a, b) => b.usd - a.usd
function requireValid(value) {
  if (!value) throw Error('Could not confirm public position data')
}

function fresh(timestamp, now) {
  return (
    Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= now + 5000 && now - timestamp < 45000
  )
}

// The exact HIP-3 instrument is required. In particular, an index is
// not interchangeable with an ETF that tracks it.
function hyperCoin(symbol) {
  const coin = assets[symbol] ? assets[symbol].hyper : symbol
  requireValid(coin)
  return coin
}

// There is no position ID or opening timestamp in a clearinghouse snapshot.
// A wallet can close and reopen in the same direction between observations.
function hyperPosition(state, wallet, symbol, now) {
  requireValid(fresh(state?.time, now) && Array.isArray(state.assetPositions))
  const rows = state.assetPositions.map((x) => x?.position)
  requireValid(rows.every((p) => typeof p?.coin === 'string' && p.coin.length))
  const coin = hyperCoin(symbol)
  if (assets[symbol]) requireValid(rows.every((p) => p.coin.startsWith('xyz:')))
  const matches = rows.filter((p) => p.coin === coin)
  if (!matches.length) return null
  requireValid(matches.length === 1)
  const p = matches[0]
  const qty = decimal(p.szi)
  if (qty === 0) return null
  const side = qty > 0 ? 'Long' : 'Short'
  const entry = decimal(p.entryPx),
    usd = decimal(p.positionValue),
    size = Math.abs(qty)
  requireValid([entry, size, usd].every(positive))
  return {
    venue: 'Hyperliquid',
    symbol,
    wallet,
    side,
    entry,
    size,
    usd,
    opened: 0,
    observed: Math.min(now, state.time),
    origin: [wallet, symbol, side].join(':'),
  }
}

function phoenixPosition(p, wallet, symbol, mark, observed) {
  requireValid(
    p?.userPubkey === wallet &&
      p.marketSymbol === symbol &&
      p.complete === true &&
      p.traderPdaIndex === 0 &&
      typeof p.positionId === 'string' &&
      p.positionId.length > 0 &&
      p.positionId.length <= 512 &&
      ['long', 'short'].includes(p.side),
  )
  const opened = Date.parse(p.openedAt)
  requireValid(opened > 0 && opened <= observed + 5000)
  if (p.status === 'closed') {
    requireValid(Date.parse(p.closedAt) >= opened && Date.parse(p.closedAt) <= observed + 5000)
    return null
  }
  requireValid(p.status === 'open' && p.closedAt === null)
  const avg = decimal(p.avgEntryPrice)
  // These are cumulative traded quantities, not the current or peak size.
  const size = Number((Math.abs(decimal(p.entrySize)) - Math.abs(decimal(p.exitSize))).toPrecision(15))
  const usd = size * mark
  requireValid([avg, size, usd].every(positive))
  return {
    venue: 'Phoenix',
    wallet,
    symbol,
    side: p.side === 'long' ? 'Long' : 'Short',
    entry: avg,
    size,
    usd,
    opened,
    observed,
    origin: p.positionId,
  }
}

// Cap both active HTTP calls and total weight across markets. Reserve headroom
// for explicit reviews and watches even if discovery is busy.
function budget(now, perMinute, cap) {
  let total = 0,
    active = 0
  const spent = []
  return async (weight, review, request) => {
    const at = now()
    while (spent.length && at - spent[0].at >= 60000) total -= spent.shift().weight
    requireValid(total + weight <= perMinute * (review ? 1 : 0.75) && active < (review ? cap : cap - 4))
    total += weight
    spent.push({ at, weight })
    active++
    try {
      return await request()
    } finally {
      active--
    }
  }
}

async function sample(values, run) {
  const settled = await Promise.allSettled(values.map(run))
  const rows = settled.filter((r) => r.status === 'fulfilled')
  requireValid(!values.length || rows.length)
  return rows.flatMap((r) => r.value || [])
}

export function createCopySources(feed, { request = fetch, now = Date.now, sample: observer } = {}) {
  const limits = {
    px: budget(now, 150, 12),
    sol: budget(now, 60, 10),
    hl: budget(now, 1000, 24),
  }
  const resolutions = new Map(),
    scans = new Map(),
    pending = new Map(),
    wallets = new Map()
  const cooldown = new Map()
  async function json(service, url, body, signal, review = false) {
    // recentTrades costs 20 plus output weight. clearinghouseState costs two.
    const weight = service !== 'hl' ? 1 : body.type === 'recentTrades' ? 25 : 2
    requireValid(!signal.aborted && now() >= (cooldown.get(service) || 0))
    return limits[service](weight, review, async () => {
      const res = await request(url, {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(3200)]),
        ...(body && {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      })
      if (res.status === 429) {
        const after = Number(res.headers?.get('Retry-After'))
        cooldown.set(service, now() + (positive(after) ? Math.min(after, 300) : 10) * 1000)
      }
      requireValid(res.ok)
      return res.json()
    })
  }
  const px = (path, signal, review = false) => json('px', phoenix + path, null, signal, review)
  async function hyper(wallet, symbol, signal, previous, review = false) {
    const coin = hyperCoin(symbol)
    const dex = coin.includes(':') ? { dex: coin.split(':')[0] } : {}
    const state = await json(
      'hl',
      hyperliquid,
      { type: 'clearinghouseState', user: wallet, ...dex },
      signal,
      review,
    )
    if (previous) requireValid(state.time >= previous.observed)
    const position = hyperPosition(state, wallet, symbol, now())
    observer?.observeHyper(wallet, dex.dex || '', state)
    return position
  }
  async function mark(symbol, signal, review = false) {
    // Prefer a fresh mark already received on the shared Phoenix WebSocket.
    // Avoid waiting on an unrelated slow spot-data refresh.
    const snapshot = await Promise.race([feed.list(), sleep(250, null, { signal })]).catch(() => null)
    const quote = snapshot?.markets?.find((m) => m.symbol === symbol)
    if (fresh(quote?.markTime, now()) && positive(quote.mark)) return quote.mark
    const data = await px('market/' + symbol + '/stats/latest', signal, review)
    requireValid(
      data.symbol === symbol && fresh(decimal(data.timestamp_ms), now()) && positive(data.mark_price),
    )
    return data.mark_price
  }

  const activeTraders = new Map(),
    readAt = new Map()
  async function traderView(account, signal) {
    const observed = now()
    const trader = await px('view/trader/' + account, signal)
    requireValid(trader.traderKey === account && base58(trader.authority))
    if (trader.traderPdaIndex === 0 && trader.traderSubaccountIndex === 0) {
      observer?.observeTrader(trader, observed)
      if (readAt.size >= 256) readAt.delete(readAt.keys().next().value)
      readAt.set(account, observed)
    }
    return trader
  }
  async function authority(signature, symbol, signal) {
    // Market fills identify the transaction, not the trader. A signer may be a
    // delegate. Resolve the actual trader account in confirmed order instructions.
    const prev = resolutions.get(signature)
    if (prev && prev.symbol === symbol) return prev.wallet
    const sig = await json(
      'sol',
      rpcUrl,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'getTransaction',
        params: [
          signature,
          {
            encoding: 'jsonParsed',
            maxSupportedTransactionVersion: 0,
            commitment: 'confirmed',
          },
        ],
      },
      signal,
    )
    const tx = sig.result
    requireValid(!sig.error && tx?.meta?.err === null && tx.transaction.signatures[0] === signature)
    const ixs = [
      ...tx.transaction.message.instructions,
      ...(tx.meta.innerInstructions || []).flatMap((x) => x.instructions),
    ]
    const order = ixs.find(
      (ix) =>
        ix.programId === program &&
        ix.accounts?.[0] === program &&
        ix.accounts[8] === markets[symbol].marketPubkey &&
        base58(ix.accounts[4]),
    )
    if (!order) return null
    const account = order.accounts[4]
    const trader = await traderView(account, signal)
    if (trader.traderPdaIndex !== 0) return null
    if (resolutions.size >= 512) resolutions.delete(resolutions.keys().next().value)
    resolutions.set(signature, { symbol, wallet: trader.authority, account })
    return trader.authority
  }

  async function phoenixWallets(symbol, signal, broad = false) {
    const { data } = await px('trades/' + symbol + '/fills?limit=150', signal)
    requireValid(Array.isArray(data))
    const fills = data.filter(
      (f) =>
        f?.marketSymbol === symbol &&
        base58(f.transactionSignature, 64) &&
        ['PlaceMarketOrder', 'PlaceLimitOrder', 'PlaceMultiLimitOrder'].includes(f.instructionType) &&
        positive(Math.abs(decimal(f.quoteQty))),
    )
    // Include a recent fill as well as the largest trades in the sample.
    const first = fills.slice(0, 1)
    fills.sort((a, b) => Math.abs(+b.quoteQty) - Math.abs(+a.quoteQty))
    const signatures = [...new Set([...first, ...fills].map((f) => f.transactionSignature))]
    if (broad) {
      // Include a spread of smaller trades as well as frequent participants.
      // Read the account, never the buy/sell side of a fill or a resting order.
      const selected = new Set(signatures.slice(0, 2))
      for (const fraction of [0.12, 0.33, 0.62, 0.88])
        if (signatures.length) selected.add(signatures[Math.floor(signatures.length * fraction)])
      const known = new Set(activeTraders.get(symbol) || [])
      await Promise.allSettled(
        [...selected].map(async (s) => {
          const cached = resolutions.get(s)
          if (!cached || cached.symbol !== symbol) await authority(s, symbol, signal)
          const account = resolutions.get(s)?.account
          if (account) {
            if (!cached) known.delete(account)
            known.add(account)
          }
        }),
      )
      const accounts = [...known].slice(-10)
      activeTraders.set(symbol, accounts)
      return accounts
    }
    return sample(signatures.slice(0, 4), (s) => authority(s, symbol, signal))
  }

  async function hyperWallets(symbol, signal) {
    const coin = hyperCoin(symbol)
    const fills = await json('hl', hyperliquid, { type: 'recentTrades', coin }, signal)
    requireValid(Array.isArray(fills))
    const volume = new Map()
    for (const f of fills) {
      const usd = decimal(f?.sz) * decimal(f?.px)
      if (f?.coin !== coin || !positive(usd) || !Array.isArray(f.users)) continue
      for (const wallet of f.users.filter(evm).map((s) => s.toLowerCase()))
        volume.set(wallet, (volume.get(wallet) || 0) + usd)
    }
    requireValid(!fills.length || volume.size)
    return [...volume.keys()].sort((a, b) => volume.get(b) - volume.get(a))
  }

  async function venuePositions(venue, symbol, signal) {
    const key = venue + symbol,
      known = wallets.get(key) || []
    const discover = venue === 'Phoenix' ? phoenixWallets : hyperWallets
    // Retain a few of the largest wallets across scans. Always pull their
    // current positions again. Never infer an open trade from a recent fill.
    const candidates = await discover(symbol, signal).catch((err) => {
      if (!known.length) throw err
      return []
    })
    const addresses = [...new Set([...known, ...candidates])].slice(0, 8)
    if (!addresses.length) return []
    const price = venue === 'Phoenix' ? await mark(symbol, signal) : 0
    const items = await sample(addresses, async (wallet) => {
      if (venue === 'Hyperliquid') return hyper(wallet, symbol, signal)
      const observed = now()
      const { data } = await px(
        'users/' + wallet + '/positions?traderPdaIndex=0&marketSymbol=' + symbol + '&status=open&limit=16',
        signal,
      )
      requireValid(Array.isArray(data))
      const positions = data
        .filter((p) => p?.complete === true && p.status === 'open')
        .map((p) => phoenixPosition(p, wallet, symbol, price, observed))
      if (positions.length === data.length) observer?.observePhoenix(wallet, symbol, observed, positions)
      return positions
    })
    items.sort(bySize)
    // Keep each side's leader inside the same three remembered wallet slots.
    const leaders = ['Long', 'Short'].map((side) => items.find((p) => p.side === side)).filter(Boolean)
    wallets.set(key, [...new Set([...leaders, ...items].map((p) => p.wallet))].slice(0, 3))
    return items.slice(0, 8)
  }
  async function scan(symbol) {
    requireValid(symbols.includes(symbol))
    if (pending.has(symbol)) return pending.get(symbol)
    const prior = scans.get(symbol)
    if (prior && now() - prior.at < 20000) return prior.result
    const work = (async () => {
      const signal = AbortSignal.timeout(7500)
      const values = await Promise.allSettled(venues.map((v) => venuePositions(v, symbol, signal)))
      const items = values.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).sort(bySize)
      const unavailable = venues.filter((_, i) => values[i].status === 'rejected')
      const result = { items, unavailable }
      scans.set(symbol, { at: now(), result })
      return result
    })()
    pending.set(symbol, work)
    try {
      return await work
    } finally {
      pending.delete(symbol)
    }
  }

  // Bypass discovery caches on every review. null is reserved for an observed
  // exit or reversal. Provider/time/schema errors must never send an exit alert.
  async function lookup({ venue, symbol, wallet, origin, side, observed }, review = true) {
    requireValid(venues.includes(venue) && symbols.includes(symbol) && ['Long', 'Short'].includes(side))
    const signal = AbortSignal.timeout(4500)
    if (venue === 'Hyperliquid') {
      requireValid(evm(wallet) && origin === [wallet, symbol, side].join(':'))
      const latest = await hyper(wallet, symbol, signal, { observed }, review)
      return latest?.side === side ? latest : null
    }
    requireValid(base58(wallet) && typeof origin === 'string' && /^[a-zA-Z0-9:_-]{1,512}$/.test(origin))
    const at = now()
    const p = await px(
      'users/' + wallet + '/positions/' + encodeURIComponent(origin) + '?traderPdaIndex=0',
      signal,
      review,
    )
    requireValid(p.positionId === origin && p.side === side.toLowerCase())
    const price = p.status === 'closed' ? 0 : await mark(symbol, signal, review)
    return phoenixPosition(p, wallet, symbol, price, at)
  }
  // Read-only samples share the discovery budget, throttling and cooldown.
  // They never use the capacity reserved for reviews or issue copy IDs.
  function accountState(wallet, dex) {
    requireValid(evm(wallet) && (!dex || /^[a-z0-9]{1,16}$/.test(dex)))
    return json(
      'hl',
      hyperliquid,
      { type: 'clearinghouseState', user: wallet, ...(dex && { dex }) },
      AbortSignal.timeout(3500),
    )
  }
  async function phoenixSample(symbol) {
    requireValid(symbols.includes(symbol))
    const signal = AbortSignal.timeout(12000)
    const book = await px('view/orderbook/' + symbol + '?includeSplines=true', signal).catch(() => null)
    const makers =
      book?.symbol === symbol && Array.isArray(book.splines)
        ? book.splines
            .map((s) => s?.traderKey)
            .filter((key) => base58(key))
            .slice(0, 2)
        : []
    const accounts = await phoenixWallets(symbol, signal, true).catch(() => activeTraders.get(symbol) || [])
    const keys = [...new Set([...makers, ...accounts])].filter(
      (key) => now() - (readAt.get(key) || 0) > 15000,
    )
    for (let i = 0; i < keys.length; i += 3)
      await Promise.allSettled(keys.slice(i, i + 3).map((key) => traderView(key, signal)))
  }
  return { scan, lookup, accountState, phoenixSample }
}
