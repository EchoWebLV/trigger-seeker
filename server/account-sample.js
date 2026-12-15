import { coinSymbols } from './markets.js'
import { pumpMarket } from './callouts.js'

const address = /^0x[0-9a-f]{40}$/i
const instrument = /^(?:[a-z0-9]{1,16}:)?[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/
const activeMs = 90000
const sampleMs = 300000
const whaleMs = 120000
const whaleUsd = 25000
const nativeOnly = ['RAY', 'ORCA']
const hyperCoins = coinSymbols.filter((s) => !nativeOnly.includes(s))
const dexOf = (mint) => (mint.includes(':') ? mint.split(':')[0] : '')
const num = (x) =>
  typeof x === 'number' || (typeof x === 'string' && /^-?\d+(?:\.\d+)?$/.test(x)) ? Number(x) : NaN
const positive = (n) => Number.isFinite(n) && n > 0
const validTime = (time, now) =>
  Number.isSafeInteger(time) && time > 0 && time <= now + 5000 && time > now - 45000
const keyOf = (wallet, dex) => dex + '/' + wallet.toLowerCase()
const whaleFresh = (observed, at) => Number.isSafeInteger(at) && observed <= at && at - observed < whaleMs
const exposure = ({ side, usd, size, entry }) => ({ side, usd, size, entry })

// Validate an entire account before treating an absent market as flat. Keep
// only open positions, never the wallet balance, margin summary or collateral.
export function accountSnapshot(raw, dex, at) {
  if (!validTime(raw?.time, at) || !Array.isArray(raw.assetPositions) || raw.assetPositions.length > 1024)
    return
  const positions = new Map(),
    seen = new Set()
  for (const row of raw.assetPositions) {
    const p = row?.position,
      mint = p?.coin
    if (typeof mint !== 'string' || !mint || dexOf(mint) !== dex || seen.has(mint)) return
    seen.add(mint)
    const qty = num(p.szi)
    if (!Number.isFinite(qty)) return
    if (!qty) continue
    const usd = num(p.positionValue),
      entry = num(p.entryPx)
    if (!positive(usd) || !positive(entry)) return
    const leverage = num(p.leverage?.value),
      pnl = num(p.unrealizedPnl)
    positions.set(mint, {
      status: 'open',
      side: qty > 0 ? 'Long' : 'Short',
      size: Math.abs(qty),
      usd,
      entry,
      ...(Number.isInteger(leverage) && leverage > 0 && leverage <= 1000 && { leverage }),
      ...(Number.isFinite(pnl) && { pnl }),
    })
  }
  return { observed: Math.min(at, raw.time), positions }
}

// One short, public subscription burst supplies recent participants for
// all supported coins. Both sides of a fill are only candidates. Trade
// side, turnover, funding and open interest are never position evidence.
export function participants(Socket = WebSocket, coins = hyperCoins) {
  return new Promise((resolve) => {
    const groups = new Map()
    const socket = new Socket('wss://api.hyperliquid.xyz/ws')
    let done = false
    const timer = setTimeout(finish, 5500)
    function finish() {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {}
      resolve(groups)
    }
    socket.addEventListener('open', () => {
      try {
        for (const coin of coins)
          socket.send(
            JSON.stringify({
              method: 'subscribe',
              subscription: { type: 'trades', coin },
            }),
          )
      } catch {
        finish()
      }
    })
    socket.addEventListener('message', (event) => {
      if (done || typeof event.data !== 'string' || event.data.length > 524288) return
      let msg
      try {
        msg = JSON.parse(event.data)
      } catch {
        return
      }
      if (msg?.channel !== 'trades' || !Array.isArray(msg.data)) return
      const symbol = msg.data[0]?.coin
      if (!coins.includes(symbol) || groups.has(symbol)) return
      const users = new Set()
      for (const f of msg.data.slice(-60).reverse()) {
        if (
          f?.coin !== symbol ||
          !Array.isArray(f.users) ||
          f.users.length !== 2 ||
          !positive(num(f.sz)) ||
          !positive(num(f.px))
        )
          continue
        for (const user of f.users)
          if (typeof user === 'string' && address.test(user)) users.add(user.toLowerCase())
      }
      if (users.size) groups.set(symbol, [...users])
      if (groups.size === coins.length) finish()
    })
    socket.addEventListener('error', finish)
    socket.addEventListener('close', finish)
  })
}

// No frontend supplies an address. Inputs come only from the public post
// reader, exchange discovery and validated exchange responses. Perpetual
// sub-exchanges have separate account state even for the same wallet.
export function createAccountSample({ now = Date.now, discover = participants } = {}) {
  const states = new Map(),
    phoenix = new Map(),
    completePhoenix = new Map(),
    pending = new Map(),
    failed = new Map()
  const spent = [],
    queue = new Map()
  let sources,
    active = 0,
    batch,
    next = 0,
    lastStart = 0,
    busyPx = false,
    nextPx = 0
  let totals
  function prune(at) {
    for (const [key, state] of states)
      if (at - state.observed >= sampleMs || state.observed > at + 5000) states.delete(key)
    for (const [key, state] of phoenix)
      if (at - state.observed >= sampleMs || state.observed > at + 5000) phoenix.delete(key)
    for (const [key, t] of completePhoenix)
      if (at - t >= sampleMs || t > at + 5000) completePhoenix.delete(key)
    for (const [key, t] of failed) if (at - t >= 45000 || t > at) failed.delete(key)
    while (spent.length && at - spent[0].at >= 60000) spent.shift()
    totals = undefined
  }
  function observeHyper(wallet, dex, raw) {
    if (typeof wallet !== 'string' || !address.test(wallet)) return false
    const state = accountSnapshot(raw, dex, now())
    if (!state) return false
    const key = keyOf(wallet, dex)
    // A cached HTTP response cannot override a more recent exchange check.
    const previous = states.get(key)
    // A valid but superseded observation is not a failure. Never discard the
    // newer position (including a confirmed flat account) for a late reply.
    if ((previous?.observed ?? 0) >= state.observed || (failed.get(key) ?? 0) >= state.observed) return true
    states.delete(key)
    if (states.size >= 480) states.delete(states.keys().next().value)
    states.set(key, state)
    failed.delete(key)
    totals = undefined
    return true
  }
  function observePhoenix(wallet, symbol, observed, positions) {
    if (!validTime(observed, now()) || !coinSymbols.includes(symbol) || !Array.isArray(positions)) return
    const key = symbol + '/' + wallet
    if ((completePhoenix.get(wallet) ?? 0) >= observed || (phoenix.get(key)?.observed ?? 0) >= observed)
      return
    let net = 0
    for (const p of positions) {
      if (
        p?.wallet !== wallet ||
        p.symbol !== symbol ||
        !positive(p.size) ||
        !['Long', 'Short'].includes(p.side)
      )
        return
      net += p.side === 'Long' ? p.size : -p.size
    }
    phoenix.delete(key)
    if (phoenix.size >= 480) phoenix.delete(phoenix.keys().next().value)
    phoenix.set(key, {
      symbol,
      observed,
      side: net > 0 ? 'Long' : net < 0 ? 'Short' : null,
    })
    totals = undefined
  }
  function observeTrader(trader, at) {
    if (
      !validTime(at, now()) ||
      trader?.traderPdaIndex !== 0 ||
      trader.traderSubaccountIndex !== 0 ||
      typeof trader.authority !== 'string' ||
      (completePhoenix.get(trader.authority) ?? 0) >= at ||
      !Array.isArray(trader.positions) ||
      trader.positions.length > 256
    )
      return
    const net = new Map()
    for (const p of trader.positions) {
      if (typeof p?.symbol !== 'string' || net.has(p.symbol)) return
      const qty = num(p.positionSize?.ui)
      if (!Number.isFinite(qty)) return
      net.set(p.symbol, qty)
    }
    // The complete cross-account view can clear a previously sampled market.
    for (const symbol of coinSymbols) {
      const qty = net.get(symbol)
      if (!qty && !phoenix.has(symbol + '/' + trader.authority)) continue
      observePhoenix(
        trader.authority,
        symbol,
        at,
        qty
          ? [
              {
                symbol,
                wallet: trader.authority,
                size: Math.abs(qty),
                side: qty > 0 ? 'Long' : 'Short',
              },
            ]
          : [],
      )
    }
    // Absence from a complete snapshot also supersedes any older, in-flight
    // per-market lookup, even for an account first observed with no positions.
    completePhoenix.delete(trader.authority)
    if (completePhoenix.size >= 480) completePhoenix.delete(completePhoenix.keys().next().value)
    completePhoenix.set(trader.authority, at)
  }
  function run() {
    while (active < 5 && queue.size) {
      const job = [...queue.values()].find((x) => x.caller) || queue.values().next().value
      const { key, wallet, dex, caller } = job
      queue.delete(key)
      // Each clearinghouse read costs two. In addition to this local cap,
      // all checks are subject to the existing shared exchange limiter.
      const at = now()
      while (spent.length && at - spent[0].at >= 60000) spent.shift()
      if (spent.length >= 180 || (!caller && spent.filter((i) => !i.caller).length >= 98)) {
        job.resolve()
        pending.delete(key)
        continue
      }
      spent.push({ at, caller })
      active++
      const before = states.get(key)
      Promise.resolve()
        .then(() => sources.accountState(wallet, dex))
        .then((raw) => {
          if (!observeHyper(wallet, dex, raw) && before === states.get(key))
            throw Error('Invalid public account')
        })
        .catch(() => {
          // A failure is not a flat observation and cannot erase a newer read.
          if (before === states.get(key)) {
            failed.set(key, now())
            states.delete(key)
            totals = undefined
          }
        })
        .finally(() => {
          active--
          pending.delete(key)
          job.resolve()
          run()
        })
    }
  }
  function check(wallet, dex, caller) {
    const key = keyOf(wallet, dex),
      at = now()
    const prior = states.get(key)
    if (prior && prior.observed <= at && at - prior.observed < (caller ? 27000 : 65000)) return
    if (at - (failed.get(key) ?? -Infinity) < 15000) return
    if (pending.has(key)) {
      if (caller && queue.has(key)) queue.get(key).caller = true
      return pending.get(key)
    }
    if (!sources || queue.size >= 220) return
    let resolve
    const work = new Promise((done) => {
      resolve = done
    })
    pending.set(key, work)
    queue.set(key, { key, wallet, dex, caller, resolve })
    run()
    return work
  }
  function position(wallet, mint, at = now()) {
    const unavailable = { status: 'unavailable' }
    if (
      typeof wallet !== 'string' ||
      typeof mint !== 'string' ||
      !address.test(wallet) ||
      !instrument.test(mint)
    )
      return unavailable
    const key = keyOf(wallet, dexOf(mint)),
      state = states.get(key)
    if (!state || state.observed > at + 5000 || at - state.observed >= activeMs)
      return pending.has(key) ? { status: 'checking' } : unavailable
    return {
      ...(state.positions.get(mint) || { status: 'flat' }),
      observed: state.observed,
      expiresAt: state.observed + activeMs,
    }
  }
  // Internal Home comparison only. An absent account (including a failed
  // refresh) is unknown. A complete account without this market is flat.
  // Keep small exposures so a reduction also supersedes an older whale.
  function latestHyper(wallet, symbol, at = now()) {
    if (typeof wallet !== 'string' || !address.test(wallet) || !coinSymbols.includes(symbol)) return
    const state = states.get(keyOf(wallet, ''))
    if (!state || !whaleFresh(state.observed, at)) return
    const p = state.positions.get(symbol)
    return { observed: state.observed, ...(p && { position: exposure(p) }) }
  }
  function whales(at = now()) {
    const rows = []
    // Only the base exchange has an empty dex prefix. Walk the bounded
    // crypto registry, never a lookalike instrument on another dex.
    for (const [key, state] of states) {
      if (!key.startsWith('/') || !whaleFresh(state.observed, at)) continue
      for (const symbol of coinSymbols) {
        const p = state.positions.get(symbol)
        if (p && p.usd >= whaleUsd)
          rows.push({
            wallet: key.slice(1),
            symbol,
            venue: 'Hyperliquid',
            observed: state.observed,
            ...exposure(p),
          })
      }
    }
    return rows
  }
  function callers(pairs) {
    prune(now())
    return Promise.allSettled(
      pairs.slice(0, 100).flatMap(({ wallet, mint }) => {
        if (
          typeof wallet !== 'string' ||
          typeof mint !== 'string' ||
          !address.test(wallet) ||
          !instrument.test(mint)
        )
          return []
        return check(wallet, dexOf(mint), true) || []
      }),
    )
  }
  function aggregate(at) {
    const rows = new Map()
    function add(symbol, side, venue, observed) {
      // Avoid publishing a ratio about to expire on the next client tick.
      if (!symbol || !side || observed > at + 5000 || at - observed >= sampleMs - 30000) return
      const row = rows.get(symbol) || {
        long: 0,
        short: 0,
        hyperliquid: 0,
        phoenix: 0,
        observed: at,
        expiresAt: at + sampleMs,
      }
      row[venue]++
      row[side.toLowerCase()]++
      row.observed = Math.min(row.observed, observed)
      row.expiresAt = row.observed + sampleMs
      rows.set(symbol, row)
    }
    for (const { positions, observed } of states.values())
      for (const [mint, p] of positions) add(pumpMarket(mint), p.side, 'hyperliquid', observed)
    for (const { symbol, side, observed } of phoenix.values()) add(symbol, side, 'phoenix', observed)
    return { rows, at }
  }
  function split(symbol, at = now()) {
    if (!totals || at < totals.at || at - totals.at >= 1000) totals = aggregate(at)
    const data = totals.rows.get(symbol)
    if (data && data.long + data.short >= 3) return { split: { ...data }, splitStatus: 'ready' }
    const checking = nativeOnly.includes(symbol) ? busyPx : !!batch
    return { splitStatus: checking || !lastStart ? 'checking' : data ? 'limited' : 'unavailable' }
  }
  async function sweep() {
    const groups = await discover()
    if (!groups.size) throw Error('No exchange sample available')
    const pool = new Set()
    // Round-robin takes the same number of candidates per instrument before
    // any busy coin gets its next slot. A multi-market account is read once.
    for (let i = 0; i < 9; i++)
      for (const symbol of hyperCoins) {
        const wallet = groups.get(symbol)?.[i]
        if (typeof wallet === 'string' && address.test(wallet)) pool.add(wallet.toLowerCase())
      }
    const jobs = [...pool].map((wallet) => check(wallet, '', false)).filter(Boolean)
    await Promise.allSettled(jobs)
  }
  async function nativeSweep() {
    for (const symbol of nativeOnly) {
      try {
        await sources.phoenixSample(symbol)
      } catch {}
    }
  }
  function warm() {
    if (!sources) return
    const at = now()
    if (!batch && at >= next) {
      prune(at)
      lastStart = at
      next = at + 85000
      batch = sweep()
        .catch(() => {
          next = now() + 25000
        })
        .finally(() => {
          batch = null
        })
    }
    if (!busyPx && at >= nextPx) {
      busyPx = true
      nextPx = at + 105000
      nativeSweep().finally(() => {
        busyPx = false
      })
    }
    return batch
  }
  return {
    connect: (client) => {
      sources = client
    },
    warm,
    callers,
    position,
    latestHyper,
    whales,
    split,
    observeHyper,
    observePhoenix,
    observeTrader,
  }
}
