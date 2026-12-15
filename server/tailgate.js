import { pumpMarket } from './callouts.js'

// Only the two public reader resources. Never forward a viewer's
// cookies, account, wallet, selected market or API key to the source.
const posts = 'https://tailgate.run/posts?source=pump&limit=1000'
const health = 'https://tailgate.run/healthz'
const lifetime = 90_000
const day = 86_400_000
const uuid = /^pump:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const solana = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const evm = /^0x[0-9a-fA-F]{40}$/
const instrument =
  /^https:\/\/images\.pump\.fun\/coin-image\/hlcore:([a-zA-Z0-9][a-zA-Z0-9:_-]{0,47}):[a-f0-9]{8}$/
const networks = {
  solana: 'Solana',
  bsc: 'BSC',
  base: 'Base',
  ethereum: 'Ethereum',
  robinhood: 'Robinhood',
  elysium: 'Elysium',
  arc: 'Arc',
  monad: 'Monad',
}

function clean(value, max) {
  if (typeof value !== 'string') return ''
  const text = value
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (text.length <= max) return text
  return (
    text
      .slice(0, max - 1)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd() + '…'
  )
}

function recognizable(row) {
  return (
    row?.source === 'pump' &&
    typeof row.id === 'string' &&
    uuid.test(row.id) &&
    typeof row.mint === 'string' &&
    typeof row.at === 'string' &&
    Number.isFinite(Date.parse(row.at))
  )
}

function project(row, now) {
  const { id, mint, chain } = row
  const at = Date.parse(row.at)
  if (at > now + 5000 || now - at >= day) return
  const url = 'https://pump.fun/callouts/' + mint + '/' + id.slice(5)
  if (row.url !== url) return
  const author = clean(row.user, 48)
  const text = clean(row.text, 560)
  const ticker = clean(row.symbol, 24)
  if (!author || !text || !ticker || author === row.wallet) return

  let symbol = null,
    asset,
    network
  if (chain === null) {
    // Tailgate flattens HyperCore posts to null:<instrument>. A null chain
    // or a familiar ticker alone is ambiguous. Require the exact instrument
    // in the coin key, Pump's first-party metadata and original link.
    if (
      row.coin !== 'null:' + mint ||
      row.symbol !== mint.split(':').at(-1) ||
      typeof row.image !== 'string' ||
      instrument.exec(row.image)?.[1] !== mint
    )
      return
    asset = 'perp'
    network = 'Hyperliquid'
    symbol = pumpMarket(mint)
  } else {
    if (typeof chain !== 'string' || !Object.hasOwn(networks, chain)) return
    if (!(chain === 'solana' ? solana : evm).test(mint)) return
    if (row.coin !== chain + ':' + (chain === 'solana' ? mint : mint.toLowerCase())) return
    asset = 'token'
    network = networks[chain]
  }
  return {
    id,
    author,
    text,
    at,
    expiresAt: Math.min(at + day, now + lifetime),
    ticker,
    symbol,
    asset,
    network,
    mint,
    url,
  }
}

function select(rows, at, enrich) {
  if (!Array.isArray(rows) || rows.length > 1000) throw Error('Invalid public posts')
  const candidates = rows.filter(recognizable)
  if (rows.length && !candidates.length) throw Error('Unexpected public post format')
  const byId = new Map()
  for (const row of candidates) {
    const item = project(row, at)
    if (item && !byId.has(item.id)) byId.set(item.id, { item, row })
  }
  // Keep the latest across the platform plus a separate window for perps.
  // A single busy token can otherwise push all market posts off the page.
  let perps = 0
  return [...byId.values()]
    .sort(({ item: a }, { item: b }) => b.at - a.at || a.id.localeCompare(b.id))
    .filter(({ item }, i) => (item.asset === 'perp' && ++perps <= 100) || i < 100)
    .map(({ item, row }) => enrich(item, row))
}

async function boundedJSON(response, max) {
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > max) throw Error('Response too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function createTailgate({ request = fetch, now = Date.now, accounts, images, context } = {}) {
  // Keep the address server-side. The reference is collected with the post.
  const owners = new WeakMap()
  function enrich(item, row) {
    const avatar = images?.register(row.avatar)
    if (avatar) item.avatar = avatar
    if (accounts && item.asset === 'perp' && typeof row.wallet === 'string' && evm.test(row.wallet)) {
      owners.set(item, row.wallet.toLowerCase())
      if (Number.isFinite(row.valueUsd) && row.valueUsd > 0 && row.valueUsd <= Number.MAX_SAFE_INTEGER)
        item.postedUsd = row.valueUsd
    }
    return item
  }
  let facts
  let snapshot,
    pending,
    next = 0
  const unavailable = (at) => ({
    status: 'unavailable',
    updated: at,
    expiresAt: at,
    items: [],
  })
  async function load() {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4500)])
    let delay = 25000
    async function read(url) {
      const response = await request(url, {
        signal,
        redirect: 'error',
        cache: 'no-store',
      })
      if (response.status === 429) {
        const retry = Number(response.headers.get('Retry-After'))
        if (Number.isFinite(retry)) delay = Math.min(3600000, Math.max(delay, retry * 1000))
      }
      // FOMO may be offline while Pump is healthy. Check only Pump's status.
      if (!response.ok && !(url === health && response.status === 503)) throw Error('Reader offline')
      return boundedJSON(response, url === health ? 8192 : 3 * 1024 * 1024)
    }
    try {
      const [state, raw] = await Promise.all([read(health), read(posts)])
      if (state?.pump?.ok !== true || state.pump.behind !== false) throw Error('Pump feed offline')
      const updated = now()
      const items = select(raw, updated, enrich)
      snapshot = {
        status: 'ready',
        updated,
        expiresAt: updated + lifetime,
        items,
      }
      facts = Promise.allSettled([
        accounts?.callers(
          items.filter((i) => owners.has(i)).map((i) => ({ wallet: owners.get(i), mint: i.mint })),
        ),
        context?.refresh(items),
      ])
    } catch {
      snapshot = unavailable(now())
    } finally {
      next = now() + delay
      controller.abort()
    }
  }
  function peek(symbol) {
    const at = now()
    if (!snapshot || at < snapshot.updated) return unavailable(at)
    if (snapshot.status !== 'ready') return snapshot
    if (at >= snapshot.expiresAt) return unavailable(at)
    const comparisons = context?.read(at)
    return {
      ...snapshot,
      items: snapshot.items
        .filter((i) => (!symbol || i.symbol === symbol) && i.at <= at + 5000 && at < i.expiresAt)
        .map((item) => {
          if (!accounts || item.asset !== 'perp') return item
          const comparison = comparisons?.get(item.symbol)
          return {
            ...item,
            position: accounts.position(owners.get(item), item.mint, at),
            ...(comparison && { context: comparison }),
          }
        }),
    }
  }
  async function list(symbol, waitMs = 0) {
    const at = now()
    if (!snapshot || at < snapshot.updated || at >= next) {
      pending ??= load().finally(() => {
        pending = undefined
      })
      await pending
    }
    if (waitMs && facts) {
      let timer
      await Promise.race([
        facts,
        new Promise((r) => {
          timer = setTimeout(r, waitMs)
        }),
      ])
      clearTimeout(timer)
    }
    return peek(symbol)
  }
  return { list, peek }
}
