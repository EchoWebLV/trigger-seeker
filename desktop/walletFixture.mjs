// A browser-only fixture. All requests are intercepted. No keys, RPC, or real wallet.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import bs58 from 'bs58'
import fixtures from '../seeker/app/src/test/resources/funds-wire.json' with { type: 'json' }
import entry from '../server/fixtures/unsigned-sol.json' with { type: 'json' }

const dist = process.env.TRIGGER_TEST_DIST || 'dist'
const origin = 'http://127.0.0.1:8898'
export const signature = bs58.encode(new Uint8Array(64).fill(7))
const [registration, , , , close] = fixtures
const { symbol, mark } = close.request

export async function setup(
  t,
  { registered = false, collateral = 0, order = false, restricted = false } = {},
) {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 858 } })
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  const { address, expires } = order ? entry : registration.preview
  const now = expires - 30_000
  await page.clock.install({ time: now - 60_000 })
  await page.clock.pauseAt(now - 3000)
  await page.addInitScript((address) => {
    window.walletCalls = []
    // This fake wallet has no keys. The actual Ed25519 verifier is covered
    // separately with RFC 8032 vectors in marketReceipt.test.mjs.
    const realVerify = crypto.subtle.verify.bind(crypto.subtle)
    crypto.subtle.verify = async (algorithm, key, signature, message) => {
      if (algorithm !== 'Ed25519' || !window.expectedWalletMessage)
        return realVerify(algorithm, key, signature, message)
      return (
        !window.rejectReceipt &&
        key.algorithm.name === algorithm &&
        signature.length === 64 &&
        signature.every((v) => v === 7) &&
        message.length === window.expectedWalletMessage.length &&
        message.every((v, i) => v === window.expectedWalletMessage[i])
      )
    }
    const account = { address, chains: ['solana:mainnet'] }
    const check = ({ account: who, chain }) => {
      if (who !== account || chain !== 'solana:mainnet') throw Error('Wrong wallet account')
    }
    const wallet = (window.walletDouble = {
      name: 'Mock wallet',
      version: '1.0.0',
      accounts: [account],
      features: {
        'standard:connect': { connect: async () => ({ accounts: [account] }) },
        'solana:signMessage': {
          signMessage: async () => {
            window.walletCalls.push('login')
            return [{ signature: new Uint8Array(64) }]
          },
        },
        'solana:signTransaction': {
          signTransaction: async (input) => {
            check(input)
            const { transaction } = input
            if (transaction[0] !== 2) throw Error('Not a registration')
            window.walletCalls.push('register')
            // Mutate the wallet's copy in place to detect accidental reference aliasing.
            transaction.fill(7, 1, 65)
            if (window.changeBytes) transaction[transaction.length - 1] ^= 1
            if (window.holdWallet)
              await new Promise((resolve) => {
                window.releaseWallet = resolve
              })
            return [{ signedTransaction: transaction }]
          },
        },
        'solana:signAndSendTransaction': {
          signAndSendTransaction: async (input) => {
            check(input)
            if (input.transaction[0] !== 1) throw Error('Registration must not use signAndSend')
            window.walletCalls.push('send')
            window.expectedWalletMessage = input.transaction.slice(65)
            input.transaction[65] ^= 1
            if (window.holdWallet)
              await new Promise((resolve) => {
                window.releaseWallet = resolve
              })
            if (window.interruptWallet) throw Error('Wallet interrupted')
            return [{ signature: new Uint8Array(64).fill(7) }]
          },
        },
      },
    })
    window.addEventListener('wallet-standard:app-ready', (event) => event.detail.register(wallet))
  }, address)
  const account = {
    address,
    registered,
    walletUsd: 10,
    walletSol: 1,
    collateralUsd: collateral,
    availableUsd: collateral,
    withdrawableUsd: collateral,
    withdrawFeeUsd: 0.5,
    positions: [],
    openOrders: 0,
  }
  const user = { address, id: 'user', name: 'Test' }
  const price = order ? entry.entry : mark
  const market = {
    symbol,
    name: 'Solana',
    price,
    mark: price,
    change: 0,
    updated: now,
    markTime: now,
    fetchedAt: now,
    liveEnabled: !restricted,
    spark: [],
    funding: 0,
    volume: null,
    openInterest: 0,
  }
  const signals = {
    id: 'SOL-test',
    signalId: 'SOL-signal',
    name: 'Test signal',
    status: 'Triggered',
    side: 'Long',
    limit: price,
    entry: price,
    target: entry.target,
    stop: entry.stop,
    expires: now + 120_000,
    started: now,
    score: { trades: 0 },
    conviction: { phoenix: 0, paper: 0 },
    reactions: [],
    comments: [],
  }
  const stats = { open: 0, closed: 0, winRate: 0, netPnl: 0 }
  const responses = {
    markets: { markets: [market] },
    'room/SOL': {
      market,
      positions: [],
      posts: [],
      strategies: order ? [signals] : [],
      history: [],
      chart: [
        [now - 1000, 59],
        [now, price],
      ],
      people: [],
      following: [],
      watching: [],
      stale: false,
      updated: now,
    },
    'tape/SOL': { trades: [] },
    alerts: { alerts: [] },
    events: { events: [] },
    'sizing/SOL': {
      symbol,
      asOf: now,
      baseLotsDecimals: 2,
      tiers: [{ maxLeverage: 25, maxSizeBaseLots: 5000 }],
    },
    'exposure/SOL': {
      symbol,
      asOf: now,
      grossUsd: 0,
      netUsd: 0,
      netBaseLots: 0,
      collateralUsd: collateral || 10,
    },
    'profile/user': {
      user,
      positions: [],
      posts: [],
      followers: 0,
      reputation: { phoenix: stats, paper: stats },
    },
    challenge: {
      message:
        'Sign in to Trigger\nWallet: ' +
        address +
        '\nNonce: ' +
        'c'.repeat(48) +
        '\nThis verifies your wallet. No transaction or transfer.',
    },
    login: { token: 'fixture', user },
    'phoenix-register': { signature },
    ['phoenix-receipt/' + signature]: { state: 'confirmed' },
    preview: entry,
  }
  const writes = []
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/'))
      return route.fulfill({ path: join(dist, url.pathname === '/' ? 'index.html' : url.pathname) })
    const key = url.pathname.slice(5)
    if (key.startsWith('phoenix-')) {
      assert.equal(req.headers().authorization, 'Bearer fixture')
      assert.equal(url.search, '')
    }
    let json = responses[key]
    if (key.startsWith('phoenix-receipt/') && json?.state === 'confirmed') {
      const { action } = writes.findLast((row) => row.key === 'phoenix-intent')?.body || {}
      if (action === 'register') account.registered = true
      if (action === 'deposit') {
        account.collateralUsd = account.availableUsd = account.withdrawableUsd = 10
        account.walletUsd = 0
      }
      if (action === 'close') account.positions = []
    }
    if (key === 'phoenix-account' && json === undefined)
      json = { asOf: await page.evaluate(() => Date.now()), ...account }
    if (req.method() !== 'GET') {
      const body = req.postDataJSON()
      writes.push({ key, body })
      if (key === 'phoenix-intent' && !json) {
        const fixture = fixtures.find((f) => f.request.action === body.action)
        if (fixture) {
          assert.deepEqual(body, fixture.request)
          json = fixture.preview
        }
      }
    }
    return json ? route.fulfill({ json }) : route.fulfill({ status: 503, json: { error: 'No fixture' } })
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const calls = () => page.evaluate(() => window.walletCalls)
  const sign = page.getByRole('button', { name: /Approve in wallet/ })
  const consent = page.locator('.fundsPanel .accept input')
  async function connect() {
    await page.locator('dialog').getByRole('button', { name: 'Connect wallet', exact: true }).click()
    await button('Mock wallet').click()
    await page.locator('dialog .accountLink').waitFor()
    assert.deepEqual(await calls(), ['login'])
  }
  async function approve(action) {
    // Close requests an unsigned review as soon as the user picks a position.
    if (action !== 'close') await button('Review ' + action).click()
    await consent.waitFor()
    assert.ok(await sign.isDisabled())
    assert.match(await page.locator('.fundDetails').last().innerText(), /Network fee.*Est\./)
    await consent.check()
    await sign.click()
  }
  async function done() {
    await page.getByRole('status').filter({ hasText: 'Confirmed on Solana' }).waitFor()
    await button('Continue').click()
  }
  await page.goto(origin + '/?market=SOL')
  await page.clock.fastForward(3000)
  await page.locator('.intro').waitFor({ state: 'detached' })
  if (order) await page.locator('.ideaBody').first().click()
  else await button('Trade SOL').click()
  return { page, button, account, responses, calls, sign, consent, connect, approve, done, writes, now }
}
