import { DatabaseSync } from 'node:sqlite'
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import bs58 from 'bs58'
import { schema, evaluate, history, reputation, settleReferences, verifyWindow } from './signals.js'
import { freshQuote } from './freshness.js'
import { symbols } from './markets.js'
import { validSizing, isAllowedSizing, leverageAtLots } from '../desktop/phoenixSizing.js'

export const check = (test, message = 'Check the input and try again', status = 400) => {
  if (!test) throw Object.assign(new Error(message), { status })
}
export const id = () => randomBytes(12).toString('hex')
const digest = (x) => createHash('sha256').update(x).digest('hex')
const num = (n, min, max) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
const text = (s, max) => {
  check(
    typeof s === 'string' && s.trim().length && s.length <= max,
    'Enter text up to ' + max + ' characters',
  )
  return s.trim()
}
export const validSymbol = (s) => check(symbols.includes(s), 'Unknown market')
const walletBytes = (address) => {
  check(
    typeof address === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address),
    'Invalid Solana address',
  )
  const bytes = bs58.decode(address)
  check(bytes.length === 32, 'Invalid Solana key')
  return bytes
}
// Older apps omit the brand and sign the original fixed text. Never put a
// user-supplied label in the message or let a nonce switch identity mid-login.
function loginBrand(brand) {
  check(brand === undefined || brand === 'Pings', 'Unsupported sign-in request')
  return brand === undefined ? 'Trigger' : 'Pings'
}
const mobileKey = (brand, nonce) => (brand === 'Pings' ? 'Pings/' + nonce : nonce)
const signInMessage = (brand, address, nonce) =>
  'Sign in to ' + brand + '\nWallet: ' +
  address +
  '\nNonce: ' +
  nonce +
  '\nThis verifies your wallet. No transaction or transfer.'
const allowed = ['🔥', '🐂', '🐻', '👀', '❤️', '🤝']
const setups = ['breakout', 'pullback', 'reversal', 'momentum']
export const setupId = (t) =>
  typeof t === 'string' && symbols.some((s) => setups.some((a) => s + '-' + a === t))
// usd always contains the entire requested position value. Validate in cents so
// a fractional cent or an inconsistent amount can never change a ticket silently.
export function orderSizing(b) {
  const { leverage, sizingUsd } = b
  if (leverage === undefined && sizingUsd === undefined) return null
  check(
    b.riskUsd === undefined && b.newsStoryId === undefined && b.newsScope === undefined,
    'Dollar risk and one-tap News orders cannot use a sizing multiplier.',
  )
  check(
    Number.isSafeInteger(leverage) && leverage >= 2 && num(sizingUsd, 1, 1000000),
    'Choose a whole leverage multiplier and a sizing amount of at least $1.',
  )
  const cents = Math.round(sizingUsd * 100)
  check(
    sizingUsd === cents / 100 && Number.isSafeInteger(cents * leverage) && b.usd === (cents * leverage) / 100,
    'Check the sizing amount and total position value in cents.',
  )
  return { leverage, sizingUsd }
}
export function requireSizing(config, symbol) {
  check(validSizing(config, symbol), 'Fresh Phoenix leverage limits unavailable. Try again shortly.', 503)
  return config
}
export function checkLeverage(b, config, entry, exposure, orderLots) {
  requireSizing(config, b.symbol)
  const { leverage, sizingUsd, side } = b
  const limit = 'Leverage exceeds the current Phoenix limit for this position size. Review your ticket.'
  check(
    isAllowedSizing(
      config,
      sizingUsd,
      leverage,
      entry,
      side,
      !!exposure,
      exposure?.netBaseLots,
      b.execution === 'market' && exposure ? orderLots : undefined,
    ),
    limit,
  )
  if (exposure) {
    check(sizingUsd <= exposure.collateralUsd, 'Sizing amount exceeds effective cross collateral.')
    check(Number.isSafeInteger(orderLots) && orderLots > 0, 'Invalid Phoenix order size.')
    const net = exposure.netBaseLots + (side === 'Long' ? orderLots : -orderLots)
    check(Number.isSafeInteger(net) && leverage <= leverageAtLots(config, Math.abs(net)), limit)
  }
}
export function checkRisk(b, entry, stop, size) {
  if (b.riskUsd === undefined) return
  check(num(b.riskUsd, 0.01, 100000), 'Risk must be between $0.01 and $100,000')
  const loss = Math.abs(entry - stop) * size
  check(
    Number.isFinite(loss) && loss > 0 && loss <= b.riskUsd + 1e-8,
    'The estimated loss exceeds your risk budget. Reduce size or adjust the stop.',
  )
}
export function requirePlan(b, plans, entry, live = false) {
  const plan = plans.find((s) => s.id === b.setupId)
  const d = b.side === 'Long' ? 1 : -1
  check(
    plan &&
      setupId(b.setupId) &&
      b.setupId.startsWith(b.symbol + '-') &&
      plan.status === 'Triggered' &&
      plan.side === b.side &&
      plan.signalId &&
      plan.signalId === b.signalId &&
      Date.now() < plan.expires &&
      plan.entry === b.originalEntry &&
      plan.stop === b.originalStop &&
      plan.target === b.originalTarget &&
      // A market ticket references the live mark. Only a passive order needs
      // the limit offset. Both modes still require the exact unexpired signal.
      (!live ||
        b.execution === 'market' ||
        ((plan.entry - entry) * d >= 0 && Math.abs(plan.entry - entry) < Math.abs(plan.entry - plan.stop))),
    'This setup changed. Select the latest card to review the new levels.',
    409,
  )
  check(
    [entry, b.stop, b.target].every((v) => Number.isFinite(v) && v > 0) &&
      (entry - b.stop) * d > 0 &&
      (b.target - entry) * d > 0,
    'Keep stop and target on opposite sides of the entry.',
  )
  return plan
}
const quoteText = (value) => value.toLocaleString('en-US', { maximumSignificantDigits: 7 })
const maxAge = 30 * 24 * 3600000
export class Social {
  constructor(path) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      ${schema}
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, address TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, uid TEXT, until INTEGER);
      CREATE TABLE IF NOT EXISTS market_previews(hash TEXT NOT NULL, intent TEXT NOT NULL, slot INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS market_preview_hash ON market_previews(hash);
      CREATE INDEX IF NOT EXISTS market_preview_intent ON market_previews(intent,slot);
      CREATE INDEX IF NOT EXISTS market_preview_expiry ON market_previews(until);
      CREATE TABLE IF NOT EXISTS challenges(msg TEXT PRIMARY KEY, address TEXT, until INTEGER);
      CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, uid TEXT,symbol TEXT,body TEXT,side TEXT,link TEXT,ts INTEGER);
      CREATE TABLE IF NOT EXISTS comments(id TEXT PRIMARY KEY,uid TEXT,thread TEXT,body TEXT,ts INTEGER);
      CREATE TABLE IF NOT EXISTS reactions(uid TEXT,thread TEXT,emoji TEXT,PRIMARY KEY(uid,thread,emoji));
      CREATE TABLE IF NOT EXISTS following(uid TEXT,target TEXT,PRIMARY KEY(uid,target));
      CREATE TABLE IF NOT EXISTS watching(uid TEXT,target TEXT,PRIMARY KEY(uid,target));
      CREATE TABLE IF NOT EXISTS signal_status(target TEXT PRIMARY KEY, status TEXT);
      CREATE TABLE IF NOT EXISTS position(id TEXT PRIMARY KEY,uid TEXT,symbol TEXT,body TEXT);
      CREATE TABLE IF NOT EXISTS alerts(id TEXT PRIMARY KEY,uid TEXT,ts INTEGER,symbol TEXT,body TEXT);
      CREATE TABLE IF NOT EXISTS alert_copy(alert TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS alert_exit(alert TEXT PRIMARY KEY, authorId TEXT NOT NULL, positionId TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS follow_target ON following(target);
      CREATE INDEX IF NOT EXISTS linked_posts ON posts(uid,link,ts);
      CREATE INDEX IF NOT EXISTS post_time ON posts(symbol,ts);
      CREATE INDEX IF NOT EXISTS comments_thread ON comments(thread,ts);
      CREATE INDEX IF NOT EXISTS alert_user ON alerts(uid,ts);
      CREATE INDEX IF NOT EXISTS market_position ON position(symbol);
    `)
  }
  exec = (q, ...a) => this.db.prepare(q).run(...a)
  all = (q, ...a) => this.db.prepare(q).all(...a)
  one = (q, ...a) => this.db.prepare(q).get(...a)
  user = (uid) => this.one("SELECT id,name,coalesce(address,'') address FROM users WHERE id=?", uid)
  session(token) {
    const row =
      token && this.one('SELECT uid FROM sessions WHERE hash=? AND until>?', digest(token), Date.now())
    return row ? this.user(row.uid) : null
  }
  logout(token) {
    this.exec('DELETE FROM sessions WHERE hash=?', digest(token))
  }
  observe(s, symbol) {
    const previous = this.one('SELECT status FROM signal_status WHERE target=?', s.id)
    const state = s.signalId ? 'Triggered/' + s.signalId : s.status
    if (previous?.status === state) return
    if (s.status === 'Triggered' && previous && previous.status !== 'Triggered') {
      for (const row of this.all('SELECT uid FROM watching WHERE target=?', s.id))
        this.alert(
          row.uid,
          symbol,
          symbol + ' ' + s.name + ' reached its price condition. Review the latest levels.',
          s,
        )
    }
    this.exec('INSERT OR REPLACE INTO signal_status VALUES(?,?)', s.id, state)
  }
  issue(address) {
    let uid = address && this.one('SELECT id FROM users WHERE address=?', address)?.id
    if (!uid) {
      uid = id()
      this.exec(
        'INSERT INTO users VALUES(?,?,?)',
        uid,
        (address ? 'trader_' : 'guest_') + uid.slice(0, 8),
        address || null,
      )
    }
    const token = id() + id()
    this.exec('DELETE FROM sessions WHERE until<?', Date.now())
    this.exec('INSERT INTO sessions VALUES(?,?,?)', digest(token), uid, Date.now() + maxAge)
    return { user: this.user(uid), token }
  }
  // The phone asks before switching to the wallet. It can remain offline until
  // focus returns. Only an exact signed message naming the signer is accepted.
  nonce({ brand } = {}) {
    const name = loginBrand(brand)
    const nonce = id() + id()
    this.exec('DELETE FROM challenges WHERE until<=?', Date.now())
    this.exec('INSERT INTO challenges VALUES(?,?,?)', mobileKey(name, nonce), '', Date.now() + 180000)
    return { nonce }
  }
  challenge({ address, brand }) {
    walletBytes(address)
    this.exec('DELETE FROM challenges WHERE until<=?', Date.now())
    const message = signInMessage(loginBrand(brand), address, id() + id())
    this.exec('INSERT INTO challenges VALUES(?,?,?)', message, address, Date.now() + 180000)
    return { message }
  }
  login({ message, address, signature }) {
    const key = walletBytes(address)
    check(
      typeof message === 'string' &&
        message.length <= 256 &&
        typeof signature === 'string' &&
        signature.length <= 100,
    )
    const brand = message.startsWith('Sign in to Pings\n') ? 'Pings' : 'Trigger'
    const nonce = message.match(/\nNonce: ([0-9a-f]{48})\n/)?.[1]
    check(
      nonce &&
        message === signInMessage(brand, address, nonce) &&
        this.exec(
          "DELETE FROM challenges WHERE until>? AND ((address=? AND msg=?) OR (address='' AND msg=?))",
          Date.now(),
          address,
          message,
          mobileKey(brand, nonce),
        ).changes === 1,
      'Challenge expired. Connect again.',
      401,
    )
    const pub = createPublicKey({
      type: 'spki',
      format: 'der',
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key]),
    })
    check(
      verify(null, Buffer.from(message), pub, Buffer.from(signature, 'base64')),
      'The wallet signature did not match',
      401,
    )
    return this.issue(address)
  }
  inbox(uid, since) {
    return this.all(
      `SELECT a.id, a.ts time, a.body text, a.symbol, c.alert copyMarker,
       coalesce(s.setupId,'') setupId, coalesce(s.signalId,'') signalId,
       coalesce(e.authorId,'') authorId, coalesce(e.positionId,'') positionId
       FROM alerts a LEFT JOIN alert_signal s ON s.alert=a.id LEFT JOIN alert_exit e ON e.alert=a.id LEFT JOIN alert_copy c ON c.alert=a.id
       WHERE a.uid=? AND a.ts>? ORDER BY a.ts DESC, a.rowid DESC LIMIT 100`,
      uid,
      since,
    ).map(({ copyMarker, ...rest }) => (copyMarker ? { ...rest, copyExit: true } : rest))
  }
  alert(uid, symbol, body, setup) {
    const key = id()
    this.exec('INSERT INTO alerts VALUES(?,?,?,?,?)', key, uid, Date.now(), symbol, body)
    if (setup?.signalId) this.exec('INSERT INTO alert_signal VALUES(?,?,?)', key, setup.id, setup.signalId)
    return key
  }
  notifyExit(author, p) {
    const mode = p.mode === 'paper' ? 'simulated' : 'Phoenix'
    const text =
      '@' +
      author.name +
      ' closed a ' +
      mode +
      ' ' +
      p.symbol +
      ' ' +
      p.side.toLowerCase() +
      ' at $' +
      quoteText(p.mark) +
      '.'
    for (const { uid } of this.all('SELECT uid FROM following WHERE target=?', author.id)) {
      const key = this.alert(uid, p.symbol, text)
      this.exec('INSERT INTO alert_exit VALUES(?,?,?)', key, author.id, p.id)
    }
  }
  notify(author, symbol, body) {
    for (const { uid } of this.all('SELECT uid FROM following WHERE target=?', author.id))
      this.alert(uid, symbol, '@' + author.name + ' ' + body)
  }
  thread(thread, uid) {
    const reactions = this.all(
      'SELECT emoji,count(*) count,MAX(uid=?) mine FROM reactions WHERE thread=? GROUP BY emoji ORDER BY count DESC',
      uid,
      thread,
    ).map((x) => ({ ...x, mine: !!x.mine }))
    const comments = this.all(
      'SELECT id,uid,body,ts FROM comments WHERE thread=? ORDER BY ts ASC',
      thread,
    ).map((c) => ({ id: c.id, text: c.body, created: c.ts, author: this.user(c.uid) }))
    return { reactions, comments }
  }
  posts(field, value, uid) {
    // Keep an original per attachment even when it predates the recent feed.
    // Preserve insertion order across equal timestamps for stable client selection.
    const rows =
      field === 'uid'
        ? this.all(
            `SELECT * FROM posts WHERE rowid IN (
        SELECT rowid FROM (SELECT rowid FROM posts WHERE uid=? ORDER BY ts DESC,rowid DESC LIMIT 150)
        UNION
        SELECT rowid FROM (SELECT rowid,row_number() OVER (PARTITION BY link ORDER BY ts,rowid) AS rank
          FROM posts WHERE uid=? AND link<>'') WHERE rank=1
      ) ORDER BY ts DESC,rowid ASC`,
            value,
            value,
          )
        : this.all('SELECT * FROM posts WHERE symbol=? ORDER BY ts DESC,rowid DESC LIMIT 150', value)
    return rows.map((r) => ({
      id: r.id,
      author: this.user(r.uid),
      symbol: r.symbol,
      side: r.side,
      text: r.body,
      created: r.ts,
      thread: '',
      positionId: r.link,
      ...this.thread(r.id, uid),
    }))
  }
  positions(field, value, markets) {
    return this.all('SELECT * FROM position WHERE ' + field + '=?', value)
      .map((row) => {
        const p = JSON.parse(row.body),
          m = markets.find((m) => m.symbol === p.symbol)
        const mark = p.closed ? p.mark : p.mode === 'phoenix' ? m?.mark : freshQuote(m) ? m.price : 0
        const pnl = p.closed
          ? p.pnl
          : ((mark || p.entry) - p.entry) * p.size * (p.side === 'Long' ? 1 : -1) + (p.realized || 0)
        return { ...p, author: this.user(row.uid), mark: mark || 0, pnl, unpriced: !mark }
      })
      .sort((a, b) =>
        a.closed === b.closed ? b.opened - a.opened : a.closed ? (b.closed ? b.closed - a.closed : 1) : -1,
      )
  }
  savePosition(uid, p) {
    this.exec('INSERT OR REPLACE INTO position VALUES(?,?,?,?)', p.id, uid, p.symbol, JSON.stringify(p))
  }
  transaction(run) {
    this.db.exec('BEGIN')
    try {
      const result = run()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  evaluate(data, now = Date.now()) {
    return this.transaction(() => evaluate(this, data, now))
  }
  settleSpot(markets, updated, now = Date.now()) {
    if (now - updated > 150000) return
    const fresh = markets.filter((m) => freshQuote(m, now))
    this.transaction(() => {
      settleReferences(this, fresh, updated, now)
      this.settlePaper(fresh)
    })
  }
  link(user, b, plans, verified) {
    const plan = plans.find(
      (s) => s.id === b.setupId && s.signalId && s.signalId === b.signalId && s.expires > Date.now(),
    )
    check(
      plan && plan.status === 'Triggered' && plan.id.startsWith(b.symbol + '-'),
      'This signal is no longer active.',
      409,
    )
    const row =
      typeof b.positionId === 'string' &&
      this.one('SELECT body FROM position WHERE uid=? AND id=? AND symbol=?', user.id, b.positionId, b.symbol)
    const p = row && JSON.parse(row.body)
    check(
      user.address &&
        p &&
        p.mode === 'phoenix' &&
        !p.closed &&
        !p.signalId &&
        p.side === plan.side &&
        p.opened >= plan.started &&
        p.verifiedAt >= Date.now() - verifyWindow &&
        verified.has(p.id),
      'Sync an unlinked, matching Phoenix position opened during this signal.',
      409,
    )
    Object.assign(p, { setupId: plan.id, signalId: plan.signalId, linkedAt: Date.now() })
    this.savePosition(user.id, p)
    return { ok: true }
  }
  room(data, viewer) {
    const { markets, market, strategies, ...rest } = { ...data, strategies: this.evaluate(data) },
      uid = viewer?.id || ''
    const positions = this.positions('symbol', market.symbol, markets)
    const posts = this.posts('symbol', market.symbol, uid)
    const participants = [...new Set([...positions, ...posts].map((x) => x.author.id))]
    return {
      market,
      ...rest,
      history: history(this, market.symbol),
      strategies: strategies.map((s) => ({ ...s, ...this.thread(s.id, uid) })),
      posts,
      positions,
      people: participants.map((id) => this.user(id)),
      following: this.all('SELECT target FROM following WHERE uid=?', uid).map((x) => x.target),
      watching: this.all('SELECT target FROM watching WHERE uid=?', uid).map((x) => x.target),
    }
  }
  profile(target, viewer, markets) {
    const user = this.user(target)
    check(user, 'No such profile', 404)
    const positions = this.positions('uid', target, markets)
    return {
      user,
      posts: this.posts('uid', target, viewer?.id || ''),
      positions,
      reputation: reputation(
        positions,
        this.all("SELECT link,ts FROM posts WHERE uid=? AND link<>''", target),
      ),
      following: !!this.one('SELECT 1 FROM following WHERE uid=? AND target=?', viewer?.id || '', target),
      followers: this.one('SELECT count(*) n FROM following WHERE target=?', target).n,
    }
  }
  monitored() {
    return this.all(
      "SELECT uid, body FROM position WHERE json_extract(body,'$.mode')='paper' AND json_extract(body,'$.closed')=0 AND json_extract(body,'$.setupId') IS NOT NULL",
    )
  }
  settlePaper(markets) {
    for (const row of this.monitored()) {
      const p = JSON.parse(row.body)
      const q = markets.find((m) => m.symbol === p.symbol)
      if (!freshQuote(q)) continue
      const d = p.side === 'Long' ? 1 : -1
      const reason =
        (q.price - p.target) * d >= 0 ? 'Take profit' : (q.price - p.stop) * d <= 0 ? 'Stop loss' : ''
      if (!reason) continue
      const who = this.user(row.uid)
      this.closePaper(who, p, q.price, reason)
      this.alert(
        who.id,
        p.symbol,
        reason +
          ' closed your simulated ' +
          p.symbol +
          ' ' +
          p.side.toLowerCase() +
          ' at $' +
          quoteText(q.price) +
          '.',
      )
    }
  }
  closePaper(user, p, price, reason) {
    p.mark = price
    p.closed = Date.now()
    p.status = 'Closed'
    p.pnl = (price - p.entry) * p.size * (p.side === 'Long' ? 1 : -1)
    p.closeReason = reason
    p.events.push({ time: p.closed, text: (reason || 'Closed') + ' at $' + quoteText(price) })
    this.savePosition(user.id, p)
    this.notifyExit(user, p)
  }
  attachment(user, { symbol, side, positionId }) {
    validSymbol(symbol)
    check(typeof positionId === 'string')
    const row = this.one(
      'SELECT body FROM position WHERE id=? AND uid=? AND symbol=?',
      positionId,
      user.id,
      symbol,
    )
    const p = row && JSON.parse(row.body)
    check(
      p && p.closed === 0 && p.status === 'Open' && p.side === side && ['paper', 'phoenix'].includes(p.mode),
      'Choose your open matching position',
    )
    return p
  }
  post(user, { symbol, side, positionId = '', text: body }, verified) {
    validSymbol(symbol)
    check(['Long', 'Short', 'Neutral'].includes(side) && typeof positionId === 'string')
    if (positionId) {
      const p = this.attachment(user, { symbol, side, positionId })
      if (p.mode === 'phoenix')
        check(
          user.address && verified?.has(p.id) && p.verifiedAt >= Date.now() - verifyWindow,
          'Could not verify an open Phoenix position. Sync again or remove the attachment.',
          409,
        )
    }
    const key = id()
    this.exec(
      'INSERT INTO posts VALUES(?,?,?,?,?,?,?)',
      key,
      user.id,
      symbol,
      text(body, 1200),
      side,
      positionId,
      Date.now(),
    )
    this.notify(user, symbol, 'published a thesis on ' + symbol + '.')
    return { id: key }
  }
  write(action, user, b, markets = [], plans = [], { copiedSource, sizing } = {}) {
    const { symbol, side, thread, emoji, userId } = b,
      uid = user.id
    if (action === 'name') {
      check(
        typeof b.name === 'string' && /^[a-zA-Z0-9_]{3,20}$/.test(b.name),
        'Use 3 to 20 letters, numbers or underscores',
      )
      check(
        !this.one('SELECT 1 FROM users WHERE name=? AND id<>?', b.name, uid),
        'That handle is in use',
        409,
      )
      this.exec('UPDATE users SET name=? WHERE id=?', b.name, uid)
      return { user: this.user(uid) }
    }
    if (action === 'follow' || action === 'watch') {
      const watch = action === 'watch',
        table = watch ? 'watching' : 'following',
        target = watch ? thread : userId
      check(
        watch ? setupId(thread) : typeof target === 'string' && uid !== target && !!this.user(target),
        'Choose a valid target',
      )
      const explicit = watch && b.enabled !== undefined
      if (explicit) {
        check(typeof b.enabled === 'boolean', 'Choose whether to enable the watch.')
        const enabled = !!this.one('SELECT uid FROM watching WHERE uid=? AND target=?', uid, target)
        if (enabled === b.enabled) return { ok: true, enabled }
      }
      if (!this.exec('DELETE FROM ' + table + ' WHERE uid=? AND target=?', uid, target).changes) {
        this.exec('INSERT INTO ' + table + ' VALUES(?,?)', uid, target)
      } else if (watch && !this.one('SELECT uid FROM watching WHERE target=?', target)) {
        this.exec('DELETE FROM signal_status WHERE target=?', target)
      }
      return explicit ? { ok: true, enabled: b.enabled } : { ok: true }
    }
    if (action === 'comment' || action === 'react') {
      check(typeof thread === 'string')
      const post = this.one('SELECT * FROM posts WHERE id=?', thread)
      check(post || setupId(thread), 'Thread not found', 404)
      if (action === 'comment') {
        this.exec('INSERT INTO comments VALUES(?,?,?,?,?)', id(), uid, thread, text(b.text, 600), Date.now())
        if (post && post.uid !== uid)
          this.alert(post.uid, post.symbol, '@' + user.name + ' replied to your ' + post.symbol + ' thesis.')
      } else {
        check(allowed.includes(emoji), 'Unsupported reaction')
        if (
          !this.exec('DELETE FROM reactions WHERE uid=? AND thread=? AND emoji=?', uid, thread, emoji).changes
        )
          this.exec('INSERT INTO reactions VALUES(?,?,?)', uid, thread, emoji)
      }
      return { ok: true }
    }
    if (action === 'post') return this.post(user, b)
    if (action === 'paper' || action === 'close') {
      check(b.execution === undefined, 'Live execution cannot be used with paper trades.')
      check(action !== 'close' || typeof b.id === 'string')
      const row =
        action === 'close' ? this.one('SELECT body FROM position WHERE id=? AND uid=?', b.id, uid) : null
      const p = row && JSON.parse(row.body)
      if (action === 'close') check(p?.mode === 'paper' && !p.closed, 'Choose your open paper position')
      const asset = p?.symbol || symbol
      validSymbol(asset)
      const quote = markets.find((m) => m.symbol === asset),
        now = Date.now()
      check(freshQuote(quote, now), 'Fresh price unavailable, try again shortly', 503)
      const price = quote.price
      if (p) {
        this.transaction(() => this.closePaper(user, p, price, ''))
        return { ok: true }
      }
      check(num(b.usd, 1, 1000000) && ['Long', 'Short'].includes(side), 'Choose a side and $1 to $1,000,000')
      const multiplier = orderSizing(b)
      const size = b.usd / price
      if (multiplier) checkLeverage(b, sizing, price)
      const record = {
        id: id(),
        symbol,
        side,
        entry: price,
        size,
        ...multiplier,
        opened: now,
        closed: 0,
        mark: price,
        pnl: 0,
        mode: 'paper',
        status: 'Open',
        signature: '',
        events: [{ time: now, text: 'Paper ' + side.toLowerCase() + ' at $' + quoteText(price) }],
      }
      if (multiplier) {
        record.events.push({
          time: now,
          text: `Simulated sizing · $${b.sizingUsd.toFixed(2)} × ${b.leverage} = $${b.usd.toFixed(2)} · No liquidation or funding.`,
        })
      }
      if (
        b.setupId !== undefined ||
        b.signalId !== undefined ||
        b.stop !== undefined ||
        b.target !== undefined ||
        b.riskUsd !== undefined
      ) {
        const plan = requirePlan(b, plans, price)
        checkRisk(b, price, b.stop, record.size)
        Object.assign(record, {
          setupId: plan.id,
          signalId: plan.signalId,
          stop: b.stop,
          target: b.target,
          custom: b.stop !== plan.stop || b.target !== plan.target,
        })
        record.events.push({
          time: now,
          text: plan.name + (record.custom ? ' · Custom' : '') + ' · TP $' + b.target + ' · SL $' + b.stop,
        })
      }
      if (b.newsStoryId !== undefined) {
        const duplicate = this.one(
          `SELECT id FROM position WHERE uid=? AND symbol=? AND json_extract(body,'$.closed')=0
           AND json_extract(body,'$.newsStoryId') IS NOT NULL AND json_extract(body,'$.signalId')=? LIMIT 1`,
          uid,
          symbol,
          record.signalId,
        )
        check(!duplicate, 'This News setup is already open. Check Positions.', 409)
        record.newsStoryId = b.newsStoryId
        record.events.push({ time: now, text: 'Opened from News · Simulated' })
      }
      if (copiedSource) {
        const { venue, wallet, entry } = copiedSource
        record.copiedFrom = { venue, wallet, entry }
        record.events.push({
          time: now,
          text:
            'One-time copy · ' +
            venue +
            ' · ' +
            wallet.slice(0, 5) +
            '…' +
            wallet.slice(-4) +
            ' · Source average $' +
            quoteText(entry) +
            '. Close manually.',
        })
      }
      this.savePosition(uid, record)
      this.notify(user, symbol, 'opened a simulated ' + side.toLowerCase() + ' on ' + symbol + '.')
      return { id: record.id, ...multiplier }
    }
    check(false, 'Route not found', 404)
  }
}
