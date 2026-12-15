import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { createTailgate } from './tailgate.js'
import { createCalloutImages } from './callout-images.js'
import { createAccountSample } from './account-sample.js'
import { createCalloutContext } from './callout-context.js'

const at = 1797334831091
const photo =
  'https://socialimages.pump.fun/profile-images/01234567-aaaa-bbbb-cccc-0123456789ab/0123456789abcdef'
const actor = '0x' + 'b'.repeat(40)
function item(n = 0) {
  const suffix = '01234567-aaaa-bbbb-cccc-' + String(n).padStart(12, '0')
  return {
    id: 'pump:' + suffix,
    source: 'pump',
    user: 'Reader',
    at: new Date(at - 1000).toISOString(),
    wallet: actor,
    chain: null,
    symbol: 'SOL',
    mint: 'SOL',
    coin: 'null:SOL',
    avatar: photo,
    text: 'Short on SOL',
    valueUsd: 100,
    pnlUsd: 200,
    url: 'https://pump.fun/callouts/SOL/' + suffix,
    image: 'https://images.pump.fun/coin-image/hlcore:SOL:45d798a2',
  }
}

test('images use only opaque published paths, re-encode, deduplicate and expire independently of clients', async () => {
  let t = at,
    calls = 0
  const png = await sharp({ create: { width: 120, height: 80, channels: 3, background: 'red' } })
    .png()
    .toBuffer()
  const images = createCalloutImages({
    now: () => t,
    request: async (url, params) => {
      calls++
      assert.equal(url, photo)
      assert.equal(params.redirect, 'error')
      assert.equal(params.credentials, 'omit')
      return new Response(png, { headers: { 'Content-Type': 'image/png' } })
    },
  })
  assert.equal(await images.get('a'.repeat(64)), null)
  for (const src of [
    null,
    photo + '?a=123',
    photo + '/../1',
    photo.replace('.fun/', '.fun.evil/'),
    'http://localhost/x',
    photo.replace('https://', 'https://x@'),
  ])
    assert.equal(images.register(src), undefined)
  const id = images.register(photo).split('/').pop()
  assert.match(id, /^[a-f0-9]{64}$/)
  const [a, b] = await Promise.all([images.get(id), images.get(id)])
  const meta = await sharp(a).metadata()
  assert.equal(meta.width, 88)
  assert.equal(meta.height, 88)
  assert.equal(meta.format, 'webp')
  assert.deepEqual(a, b)
  assert.equal(calls, 1)
  t += 180000
  assert.equal(await images.get(id), null)
  images.register(photo)
  assert.deepEqual(await images.get(id), a)
  assert.equal(calls, 1)
})
test('HTML, SVG, oversized and invalid image responses become cached fallback initials', async () => {
  for (const body of ['<svg/>', '<html/>', 'bogus', new Uint8Array(1572865)]) {
    let n = 0
    const images = createCalloutImages({
      request: async () => {
        n++
        return new Response(body, { headers: { 'Content-Type': 'image/webp' } })
      },
    })
    const id = images.register(photo).split('/').pop()
    assert.equal(await images.get(id), null)
    assert.equal(await images.get(id), null)
    assert.equal(n, 1)
  }
})
test('Tailgate supplies attribution and historical value, only the matching public account supplies current direction', async () => {
  let n = 0,
    t = at
  const accounts = createAccountSample({ now: () => t })
  accounts.connect({
    accountState: async (wallet, dex) => {
      n++
      assert.equal(wallet, actor)
      assert.equal(dex, '')
      return {
        time: t,
        assetPositions: [
          {
            position: {
              coin: 'SOL',
              szi: '1.2',
              entryPx: '20',
              positionValue: '21',
              unrealizedPnl: '-3',
              leverage: { value: 2 },
            },
          },
        ],
      }
    },
  })
  const feed = createTailgate({
    now: () => t,
    accounts,
    images: createCalloutImages({ now: () => t }),
    request: async (url) =>
      url.endsWith('healthz')
        ? Response.json({ pump: { ok: true, behind: false } })
        : Response.json([item(1), item(2), { ...item(3), wallet: null }]),
  })
  const results = await Promise.all(Array.from({ length: 20 }, () => feed.list('SOL', 100)))
  const data = results[0]
  assert.equal(n, 1)
  assert.equal(data.items[0].position.side, 'Long')
  assert.equal(data.items[0].position.usd, 21)
  assert.equal(data.items[0].position.pnl, -3)
  assert.equal(data.items[0].postedUsd, 100)
  assert.equal(data.items[2].position.status, 'unavailable')
  for (const s of [actor, photo, 'pnlUsd', 'copyId']) assert.equal(JSON.stringify(data).includes(s), false)
  t += 2000
  accounts.observeHyper(actor, '', { time: t, assetPositions: [] })
  assert.equal(feed.peek().items[0].position.status, 'flat')
  assert.equal(feed.peek().items[0].postedUsd, 100)
})
test('current Pings evidence expires separately, skips invalidated signals, shares market work and keeps null distinct from none', async () => {
  let t = at,
    n = 0,
    stale = false,
    plans = [
      {
        status: 'Triggered',
        signalId: 's',
        id: 'SOL-breakout',
        name: 'Breakout',
        side: 'Short',
        expires: t + 5000,
      },
    ]
  const feed = {
    room: async (symbol) => {
      n++
      return { market: { symbol, price: 50, change: 4, updated: t, fetchedAt: t }, stale }
    },
  }
  const signal = { setup: 'SOL-breakout', active: 's', observed: t }
  const store = { evaluate: () => plans, all: () => [signal] }
  const context = createCalloutContext(feed, store, { split: () => ({}) }, () => t)
  await Promise.all([context.refresh([item(), item(1)]), context.refresh([item()])])
  assert.equal(n, 1)
  assert.deepEqual(context.read(t).get('SOL').setups, [{ name: 'Breakout', side: 'Short' }])
  signal.active = ''
  assert.equal(context.read(t).get('SOL').setups, null)
  t += 5000
  assert.equal(context.read(t).size, 0)
  plans = [{ status: 'Watching', id: 'SOL-breakout' }]
  t += 25000
  await context.refresh([item()])
  assert.deepEqual(context.read(t).get('SOL').setups, [])
  signal.observed = t
  signal.active = 'new-hourly-signal'
  assert.equal(context.read(t).get('SOL').setups, null)
  stale = true
  t += 30000
  await context.refresh([item()])
  assert.equal(context.read(t).get('SOL').setups, null)
  assert.equal(context.read(t).get('SOL').change, 4)
})
