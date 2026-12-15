import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { createSolanaRpc } from '@solana/kit'
import { createFeed, report, coinSymbols, symbols as universe } from './markets.js'
import { copyService } from './copy.js'
import { createCopySources } from './copy-sources.js'
import { sendRelease } from './downloads.js'
import { allowedOrigin } from './origin.js'
import { discovery } from './discovery.js'
import { createNews } from './news.js'
import { createHome, homeScanner } from './home.js'
import { newsForSetups, paperFromNews } from './news-orders.js'
import { createCallouts } from './callouts.js'
import { createTailgate } from './tailgate.js'
import { createAccountSample } from './account-sample.js'
import { createCalloutImages } from './callout-images.js'
import { createCalloutContext } from './callout-context.js'
import { scanner } from './signals.js'
import { guidePlans } from './leverage-guide.js'
import { Social, check, validSymbol, setupId, requirePlan, orderSizing, requireSizing } from './social.js'
import { preview, syncWallet, rpcUrl } from './phoenix.js'
import { checkExecution } from './market-order.js'
import { rememberMarketPreview } from './order-receipt.js'
import { readExposure, requireFreshExposure } from './exposure.js'
import { createFunds } from './funds.js'

const port = Number(process.env.PORT || 8787),
  host = process.env.HOST || '127.0.0.1'
const root = resolve('dist'),
  dir = process.env.TRIGGER_DATA || 'data'
mkdirSync(dir, { recursive: true })
const store = new Social(dir + '/trigger.sqlite')
const rpc = createSolanaRpc(rpcUrl)
const feed = createFeed({
  key: process.env.COINGECKO_API_KEY,
  rpc: rpcUrl,
  dir: dir + '/cache',
  onSpot: (markets, updated) => store.settleSpot(markets, updated),
})
const accounts = createAccountSample()
const sources = createCopySources(feed, { sample: accounts })
accounts.connect(sources)
const copy = copyService(store, feed, sources, accounts)
const funds = createFunds({ client: feed.client, rpc, store })
const solana = discovery({ key: process.env.COINGECKO_API_KEY })
const opportunities = scanner(feed, store, universe)
const news = createNews({
  key: process.env.CG_DEMO === '1' ? undefined : process.env.COINGECKO_API_KEY,
})
const images = createCalloutImages()
const tailgate = createTailgate({
  accounts,
  images,
  context: createCalloutContext(feed, store, accounts),
})
const home = createHome({
  accounts,
  feed,
  news,
  callouts: tailgate,
  opportunities: homeScanner(feed, store),
  copy,
  activeSignals: () =>
    new Set(store.all("SELECT active FROM current_signal WHERE active<>''").map((s) => s.active)),
})
const callouts = createCallouts({ key: process.env.PUMP_API_KEY })
async function selected(b) {
  validSymbol(b.symbol)
  const data = await feed.room(b.symbol, '1M')
  check(!data.stale, 'Waiting for fresh CoinGecko data', 503)
  return { ...data, strategies: store.evaluate(data) }
}
const mime = {
  '.vtt': 'text/vtt;charset=utf-8',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.html': 'text/html;charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}
const limits = new Map(),
  tape = new Map()
function limit(key, cap) {
  const n = 1 + (limits.get(key) || 0)
  limits.set(key, n)
  check(n <= cap, 'Too many requests. Try again in a minute.', 429)
}
setInterval(() => limits.clear(), 60000).unref()

async function readBody(req) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 'JSON required', 415)
  const parts = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    check(bytes <= 16384, 'Body too large', 413)
    parts.push(chunk)
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString())
    if (body && typeof body === 'object' && !Array.isArray(body)) return body
  } catch {}
  check(false, 'Invalid JSON')
}

async function route(req, url) {
  const a = url.pathname.slice(5),
    [kind, param] = a.split('/')
  const token = req.headers.authorization?.replace(/^Bearer /, '')
  const viewer = store.session(token)
  const ip = (process.env.RAILWAY_SERVICE_ID && req.headers['x-real-ip']) || req.socket.remoteAddress
  limit('api:' + ip, 600)
  if (req.method === 'GET') {
    if (a === 'health') return { name: 'Trigger', displayName: 'Pings', ready: true }
    if (a === 'home') {
      check(!url.search, 'Home accepts no filters.')
      limit('home:' + ip, 45)
      return home()
    }
    if (a === 'callouts' || a === 'positioning') {
      limit(a + ':' + ip, 45)
      const selected = url.searchParams.getAll('symbol')
      check(selected.length <= 1 && url.searchParams.size === selected.length, 'Choose one market.')
      if (selected.length) validSymbol(selected[0])
      if (a === 'positioning') {
        check(!selected.length || coinSymbols.includes(selected[0]), 'Choose one crypto market.')
        accounts.warm()
        const updated = Date.now()
        const items = (selected.length ? selected : coinSymbols).map((symbol) => ({
          symbol,
          ...accounts.split(symbol, updated),
        }))
        return { updated, items }
      }
      accounts.warm()
      return tailgate.list(selected[0], 1100)
    }
    if (a === 'solana') {
      limit('pools:' + ip, 45)
      return solana((url.searchParams.get('mint') || '').trim())
    }
    if (a === 'events') {
      limit('events:' + ip, 60)
      return news.events()
    }
    if (a === 'news') {
      limit('news:' + ip, 45)
      const selected = url.searchParams.getAll('symbol')
      check(selected.length <= 1, 'Choose one market.')
      const symbol = selected[0]
      if (symbol !== undefined) validSymbol(symbol)
      const expanded = url.searchParams.getAll('setups')
      check(
        !expanded.length || (expanded.length === 1 && expanded[0] === '1' && !symbol),
        'Choose one news filter.',
      )
      const [coverage, social] = await Promise.all([
        expanded.length ? newsForSetups(news, opportunities) : news.list(symbol),
        callouts(symbol),
      ])
      return { ...coverage, ...social }
    }
    if (a === 'markets') return feed.list()
    if (a === 'phoenix-account' || (kind === 'phoenix-receipt' && a === kind + '/' + param)) {
      check(viewer, 'Reconnect to Pings', 401)
      check(!url.search, 'Unexpected account parameters.')
      limit(kind + ':' + viewer.id, kind === 'phoenix-account' ? 30 : 60)
      return funds(kind, token, param)
    }
    if (kind === 'sizing' && a === 'sizing/' + param) {
      validSymbol(param)
      return requireSizing(await feed.sizing(param), param)
    }
    if (kind === 'exposure' && a === 'exposure/' + param) {
      check(viewer, 'Reconnect to Pings', 401)
      limit('exposure:' + viewer.id, 30)
      const result = await readExposure(feed.client, viewer, param, rpc)
      check(store.session(token)?.id === viewer.id, 'Please sign in again.', 401)
      return result
    }
    if (a === 'opportunities') return opportunities(viewer)
    if (kind === 'copy') {
      limit('copy:' + ip, 24)
      return copy.list(param, viewer)
    }
    if (kind === 'copy-check') {
      limit('copy-check:' + ip, 20)
      await copy.verify({ symbol: param, copyId: url.searchParams.get('id') }, true)
      return { ok: true }
    }
    if (kind === 'tape') {
      validSymbol(param)
      const prev = tape.get(param)
      if (prev && Date.now() - prev.updated < 12000) return prev
      const { data } = await feed.client.api.trades().getMarketFills(param, { limit: 15 })
      const snapshot = { trades: data, updated: Date.now() }
      tape.set(param, snapshot)
      return snapshot
    }
    if (kind === 'room') {
      validSymbol(param)
      const range = url.searchParams.get('range') || '1D'
      check(['1D', '1W', '1M'].includes(range))
      const room = store.room(await feed.room(param, range), viewer)
      return { ...room, strategies: guidePlans(feed, room, room.strategies) }
    }
    if (kind === 'profile' && param) return store.profile(param, viewer, (await feed.list()).markets)
    if (kind === 'replay' && setupId(param)) {
      const symbol = param.split('-')[0]
      const series = await feed.series(symbol, 30)
      const { trades, score } = report(symbol, series)[param]
      return { trades, score, updated: series.at }
    }
    if (a === 'alerts' || a === 'me') {
      check(viewer, 'Reconnect to Pings', 401)
      if (a === 'me') return { user: viewer }
      const since = Number(url.searchParams.get('since') || 0)
      check(Number.isFinite(since))
      return { alerts: store.inbox(viewer.id, since) }
    }
    check(false, 'Unknown route', 404)
  }
  check(req.method === 'POST', 'Method unavailable', 405)
  limit(ip, 180)
  const body = await readBody(req)
  checkExecution(body, a)
  if (a === 'guest' || a === 'nonce' || a === 'challenge' || a === 'login') {
    limit(ip + 'auth', 40)
    return a === 'guest' ? store.issue() : store[a](body)
  }
  check(viewer, 'Reconnect to Pings', 401)
  limit(viewer.id, 60)
  if (a === 'phoenix-intent' || a === 'phoenix-register' || a === 'phoenix-order-receipt') {
    check(!url.search, 'Unexpected account parameters.')
    limit(a + ':' + viewer.id, a === 'phoenix-order-receipt' ? 36 : 12)
    return funds(a, token, body)
  }
  let sizing
  if (body.leverage !== undefined || body.sizingUsd !== undefined) {
    check(a === 'paper' || a === 'preview', 'Leverage requires a new ticket.')
    orderSizing(body)
    validSymbol(body.symbol)
    if (a === 'paper') sizing = requireSizing(await feed.sizing(body.symbol), body.symbol)
  }
  if (body.newsStoryId !== undefined || body.newsScope !== undefined) {
    check(a === 'paper', 'News cards are for paper trades only.')
    limit('news-tickets:' + ip, 20)
    return paperFromNews({ news, selected, store, viewer, token }, body)
  }
  if (a === 'copy-watch') return copy.watch(viewer, body)
  const copying = body.copyId !== undefined
  if (copying) {
    check(a === 'preview' || a === 'paper', 'Copy Trade requires a new ticket.')
    limit('copy-tickets:' + ip, 20)
    const source = await copy.verify(body)
    check(store.session(token)?.id === viewer.id, 'Please sign in again.', 401)
    if (a === 'paper') return copy.paper(viewer, body, source, sizing)
  }
  const phoenixPost = a === 'post' && body.positionId && store.attachment(viewer, body).mode === 'phoenix'
  if (a === 'sync' || a === 'preview' || a === 'link' || phoenixPost) {
    limit('wallet-' + viewer.id, 10)
    if (a === 'preview') {
      const verify = async () => requirePlan(body, (await selected(body)).strategies, body.entry, true)
      if (body.setupId !== undefined || body.signalId !== undefined) await verify()
      const result = await preview(feed, viewer, body, rpc, async () => {
        if (copying) return copy.verify(body)
        if (body.setupId !== undefined) return verify()
      })
      const current = store.session(token)
      check(current?.id === viewer.id && current.address === result.address, 'Please sign in again.', 401)
      if (result.exposure) requireFreshExposure(result.exposure)
      if (result.receiptSlot) rememberMarketPreview(store, result)
      return result
    }
    try {
      if (a === 'link' || phoenixPost) {
        const verified = new Set()
        await syncWallet(feed.client, store, viewer, body.symbol, {
          refresh: true,
          verified,
          positionId: body.positionId,
        })
        const current = phoenixPost ? null : await selected(body)
        check(store.session(token)?.id === viewer.id, 'Please sign in again.', 401)
        if (phoenixPost) return store.post(viewer, body, verified)
        return store.link(viewer, body, current.strategies, verified)
      }
      return await syncWallet(feed.client, store, viewer, body.symbol)
    } catch (e) {
      if (e.status >= 400 && e.status < 500) throw e
      check(false, 'Phoenix sync unavailable. Try again shortly.', 503)
    }
  }
  if (a === 'logout') {
    store.logout(token)
    return { ok: true }
  }
  if (a === 'watch' && setupId(body.thread)) {
    const result = store.write(a, viewer, body)
    const symbol = body.thread.split('-')[0]
    void observeSymbol(symbol)
    return result
  }
  if (a === 'paper') {
    const current = body.setupId !== undefined ? await selected(body) : await feed.list()
    check(store.session(token)?.id === viewer.id, 'Please sign in again.', 401)
    return store.write(a, viewer, body, current.markets, current.strategies, {
      sizing,
    })
  }
  return store.write(a, viewer, body, a === 'close' ? (await feed.list()).markets : [])
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; img-src 'self' data:; connect-src 'self'",
  )
  try {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (host === '127.0.0.1')
      check(
        ['127.0.0.1', 'localhost', '[::1]'].includes(req.headers.host?.split(':')[0]),
        'Use localhost',
        403,
      )
    check(allowedOrigin(req.headers), 'Unexpected origin', 403)
    if (url.pathname === '/news-preview.html') {
      res.writeHead(308, { Location: '/news' }).end()
      return
    }
    if (['/copy/', '/stocks/', '/news/', '/callouts/'].includes(url.pathname)) {
      res.writeHead(308, { Location: url.pathname.slice(0, -1) + url.search }).end()
      return
    }
    if (sendRelease(url.pathname, root, req, res)) return
    const picture = /^\/api\/callout-images\/([a-f0-9]{64})$/.exec(url.pathname)
    if (picture) {
      check(req.method === 'GET' && !url.search, 'Photo not found', 404)
      const ip = (process.env.RAILWAY_SERVICE_ID && req.headers['x-real-ip']) || req.socket.remoteAddress
      limit('picture:' + ip, 360)
      const bytes = await images.get(picture[1])
      check(bytes, 'Photo not found', 404)
      res.writeHead(200, {
        'Content-Type': 'image/webp',
        'Cache-Control': 'public, max-age=3600',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Length': bytes.length,
      })
      res.end(bytes)
      return
    }
    if (url.pathname.startsWith('/api/')) {
      const result = await route(req, url)
      res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8' })
      res.end(JSON.stringify(result))
    } else {
      const path = resolve(
        root,
        '.' +
          (['/', '/copy', '/stocks', '/news', '/callouts'].includes(url.pathname)
            ? '/index.html'
            : url.pathname),
      )
      check(
        path.startsWith(root + sep) && existsSync(path) && statSync(path).isFile(),
        'Asset not found',
        404,
      )
      res.writeHead(200, {
        'Content-Type': mime[extname(path)] || 'application/octet-stream',
      })
      res.end(readFileSync(path))
    }
  } catch (e) {
    const status = Number.isInteger(e.status) && e.status >= 400 && e.status <= 599 ? e.status : 500
    res.writeHead(status, { 'Content-Type': 'application/json;charset=utf-8' })
    res.end(
      JSON.stringify({
        error: status === 500 ? 'Service unavailable. Please try again.' : e.message.slice(0, 200),
      }),
    )
  }
})

// Share upstream work across users and avoid idle polling of unwatched setups.
async function observeSymbol(symbol) {
  try {
    store.evaluate(await feed.room(symbol, '1M'))
  } catch {
    /* Retry with the next refresh after a feed outage. */
  }
}
let busy = false
async function refresh() {
  if (busy) return
  busy = true
  try {
    if (store.monitored().length) await feed.list().catch(() => {})
    const watched = store.all('SELECT uid,target FROM watching')
    const monitored = store.all('SELECT DISTINCT symbol FROM signals WHERE ended=0')
    const symbols = [
      ...new Set([...watched.map((w) => w.target.split('-')[0]), ...monitored.map((r) => r.symbol)]),
    ]
    for (const symbol of symbols) await observeSymbol(symbol)
    const active = store.all(
      "SELECT DISTINCT uid,symbol FROM position WHERE json_extract(body,'$.mode')='phoenix' AND json_extract(body,'$.closed')=0",
    )
    for (const { uid, symbol } of active) {
      try {
        await syncWallet(feed.client, store, store.user(uid), symbol, {
          refresh: true,
        })
      } catch {}
    }
  } finally {
    busy = false
  }
}
server.listen(port, host, () => {
  console.log('Pings running at http://' + host + ':' + port)
  accounts.warm()
  feed.room('SOL', '1D').catch(() => console.warn('Waiting for CoinGecko.'))
  refresh()
  setInterval(refresh, 35000).unref()
  const checkExits = () => copy.monitor().catch(() => console.warn('Copy exit checks delayed.'))
  checkExits()
  setInterval(checkExits, 20000).unref()
})
for (const event of ['SIGINT', 'SIGTERM'])
  process.on(event, () => {
    server.close()
    feed.dispose()
    process.exit(0)
  })
