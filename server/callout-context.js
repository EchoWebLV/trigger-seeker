import { coinSymbols, symbols } from './markets.js'
import { freshQuote } from './freshness.js'
import { names } from './analysis.js'

// Reuse the same cached price history and signal IDs as the market screen.
// A temporarily incomplete scan is different from zero active setups.
export function createCalloutContext(feed, store, accounts, now = Date.now) {
  const cache = new Map()
  async function load(symbol, slot) {
    try {
      const data = await feed.room(symbol, '1M', {
        cryptoOnly: coinSymbols.includes(symbol),
      })
      const at = now(),
        m = data.market
      if (m.symbol !== symbol || !freshQuote(m, at) || !Number.isSafeInteger(m.fetchedAt)) throw Error()
      const change = Number.isFinite(m.change) ? m.change : null
      const plans = data.stale ? null : store.evaluate(data)
      const setups = plans?.length
        ? plans
            .filter(
              (p) =>
                p.status === 'Triggered' &&
                p.signalId &&
                p.expires > at &&
                names.includes(p.name) &&
                p.id === symbol + '-' + p.name.toLowerCase() &&
                (p.side === 'Long' || p.side === 'Short'),
            )
            .map(({ name, side, signalId, expires }) => ({
              name,
              side,
              signalId,
              expires,
            }))
        : null
      slot.data = {
        symbol,
        change,
        setups,
        updated: m.fetchedAt,
        expiresAt: Math.min(
          at + 90000,
          m.fetchedAt + 150000,
          m.updated + 360000,
          ...(setups || []).map((s) => s.expires),
        ),
      }
    } catch {
      slot.data = null
    } finally {
      slot.pending = null
    }
  }
  async function refresh(posts) {
    const due = [...new Set(posts.map((p) => p.symbol).filter((s) => symbols.includes(s)))]
    async function worker() {
      while (due.length) {
        const symbol = due.shift()
        const slot = cache.get(symbol) || {}
        cache.set(symbol, slot)
        if (!slot.pending && !(slot.next > now())) {
          slot.next = now() + 22000
          slot.pending = load(symbol, slot)
        }
        if (slot.pending) await slot.pending
      }
    }
    await Promise.all(Array.from({ length: Math.min(due.length, 4) }, worker))
  }
  function read(at) {
    const result = new Map()
    let signals
    try {
      signals = new Map(
        store.all('SELECT setup,active,observed FROM current_signal').map((r) => [r.setup, r]),
      )
    } catch {}
    for (const [symbol, slot] of cache) {
      const data = slot.data
      const { split } = accounts.split(symbol, at)
      if (!data || at >= data.expiresAt || data.updated > at + 5000) {
        if (split)
          result.set(symbol, {
            symbol,
            split,
            change: null,
            setups: null,
            expiresAt: Math.min(split.expiresAt, at + 60000),
          })
        continue
      }
      const current =
        signals &&
        data.setups &&
        names.every((name) => {
          const row = signals.get(symbol + '-' + name.toLowerCase())
          const cached = data.setups.find((s) => s.name === name)
          if (cached) return row?.active === cached.signalId && row.observed === data.updated
          return !row?.active && (row?.observed ?? 0) <= data.updated
        })
      result.set(symbol, {
        symbol,
        change: data.change,
        expiresAt: data.expiresAt,
        setups: current ? data.setups.map(({ name, side }) => ({ name, side })) : null,
        ...(split && { split }),
      })
    }
    return result
  }
  return { refresh, read }
}
