// Isolated in-memory test identities. Only the exact login challenge can be signed.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import bs58 from 'bs58'
import { checkedSignature, short } from '../desktop/model.ts'
for (const length of [0, 63, 64, 65]) {
  const invalid = new Uint8Array(length)
  if (length !== 64) invalid.fill(1)
  assert.throws(() => checkedSignature(invalid), /Check Phoenix/)
}
assert.throws(() => checkedSignature(undefined), /Check Phoenix/)
assert.equal(checkedSignature(new Uint8Array(64).fill(1)), bs58.encode(new Uint8Array(64).fill(1)))
console.log('PASS missing, empty, zero and wrong-length wallet receipt checks')
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome', headless: true })
const origin = 'http://127.0.0.1:8789'
function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pub = Array.from(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
  const address = bs58.encode(Uint8Array.from(pub))
  const signLogin = (bytes) => {
    const text = Buffer.from(bytes).toString('utf8')
    const nonce = text.split('\n')[2]?.slice(7)
    assert.match(nonce, /^[a-f0-9]{48}$/)
    assert.equal(
      text,
      'Sign in to Pings\nWallet: ' +
        address +
        '\nNonce: ' +
        nonce +
        '\nThis verifies your wallet. No transaction or transfer.',
    )
    return sign(null, Buffer.from(bytes), privateKey)
  }
  return { pub, address, signLogin }
}
try {
  const { address, pub, signLogin } = identity()
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
  context.setDefaultTimeout(11000)
  const errors = []
  context.on('page', (tab) => tab.on('pageerror', (err) => errors.push(err.message)))
  const syncs = []
  await context.route('**/api/sync', async (route) => {
    syncs.push(route.request().headers().authorization)
    await route.fulfill({ json: { count: 0 } })
  })
  const page = await context.newPage()
  let count = 0
  await page.exposeFunction('testSignIn', (bytes) => {
    count++
    return Array.from(signLogin(bytes))
  })
  await page.addInitScript(
    ({ address, pub, origin }) => {
      if (location.origin !== origin) return
      const account = {
        address,
        publicKey: Uint8Array.from(pub),
        chains: ['solana:mainnet'],
        features: ['solana:signMessage', 'solana:signAndSendTransaction'],
      }
      const wallet = {
        name: 'Pings Test Wallet',
        version: '1.0.0',
        accounts: [account],
        chains: account.chains,
        features: {
          'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [account] }) },
          'solana:signAndSendTransaction': {
            version: '1.0.0',
            signAndSendTransaction: async () => {
              throw Error('No transactions in this login check')
            },
          },
          'solana:signMessage': {
            version: '1.0.0',
            signMessage: async ({ message }) => [
              {
                signedMessage: message,
                signature: Uint8Array.from(await window.testSignIn(Array.from(message))),
              },
            ],
          },
        },
      }
      window.addEventListener('wallet-standard:app-ready', (event) => event.detail.register(wallet))
    },
    { address, pub, origin },
  )
  await page.goto(origin + '/?market=SOL')
  await page.locator('.intro').waitFor({ state: 'detached' })
  const testSetup = process.env.TRIGGER_TEST_PHOENIX === '1'
  const inDialog = (name) => page.locator('dialog').getByRole('button', { name, exact: true })
  const writes = []
  if (testSetup) {
    await page.route('**/api/**', (route) => {
      const { pathname } = new URL(route.request().url())
      if (
        route.request().method() !== 'GET' &&
        ['/api/phoenix-intent', '/api/phoenix-register', '/api/preview', '/api/paper'].includes(pathname)
      ) {
        writes.push(pathname)
        return route.abort()
      }
      return route.fallback()
    })
    await page.getByRole('button', { name: 'Trade SOL', exact: true }).click()
    assert.equal(await inDialog('Phoenix · Live').getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.tradeForm .budgetRow input').inputValue(), '10')
    await inDialog('Connect wallet').click()
  } else {
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  }
  const accountRead = testSetup && page.waitForResponse(origin + '/api/phoenix-account')
  await page.getByRole('button', { name: 'Pings Test Wallet' }).click()
  if (accountRead) {
    const response = await accountRead
    assert.equal(response.status(), 200)
    const account = await response.json()
    assert.equal(account.address, address)
    assert.equal(account.walletSol, 0)
    assert.equal(account.walletUsd, 0)
    assert.equal(account.registered, false)
    await inDialog('Set up Phoenix').click()
    const blocked = inDialog('Review registration')
    await blocked.waitFor()
    assert.ok(await blocked.isDisabled())
    await page
      .locator('.fundsPanel')
      .getByText(/Add SOL/)
      .waitFor()
    await inDialog('Back to ticket').click()
    assert.equal(await page.locator('.tradeForm .budgetRow input').inputValue(), '10')
    await inDialog('Close dialog').click()
    assert.deepEqual(writes, [])
    console.log(
      'PASS empty wallet on Solana, same $10 ticket after login, SOL fee warning, no wallet transactions',
    )
  }
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.equal(count, 1)
  const first = await page.evaluate(() => JSON.parse(localStorage.getItem('trigger:session')))
  const dialogClosed = () => page.locator('dialog').waitFor({ state: 'detached' })
  const close = () => page.locator('dialog .sheetTitle button').click()
  const draft = page.locator('dialog textarea')
  const compose = () => page.locator('.prompt:visible').first().click()
  await compose()
  await draft.fill('Private draft for SOL')
  await close()
  for (const [symbol, expected] of [
    ['BTC', ''],
    ['SOL', 'Private draft for SOL'],
  ]) {
    await page.locator('.marketList .coinRow').filter({ hasText: symbol }).first().click()
    await page.getByRole('button', { name: 'Trade ' + symbol, exact: true }).waitFor()
    await compose()
    assert.equal(await draft.inputValue(), expected)
    await close()
  }
  const other = await context.newPage()
  await other.goto(origin + '/?market=SOL')
  await other
    .locator('.connect')
    .filter({ hasText: short(address) })
    .waitFor()
  const secondWallet = identity()
  const post = async (path, data) => {
    const response = await context.request.post(origin + '/api/' + path, { data })
    assert.equal(response.status(), 200)
    return response.json()
  }
  const { message } = await post('challenge', { address: secondWallet.address, brand: 'Pings' })
  const second = await post('login', {
    address: secondWallet.address,
    message,
    signature: secondWallet.signLogin(Buffer.from(message)).toString('base64'),
  })
  const switchSession = (session) =>
    other.evaluate((s) => localStorage.setItem('trigger:session', JSON.stringify(s)), session)
  const consent = async () => {
    await page.locator('.tabs button').filter({ hasText: 'Positions' }).click()
    await page.getByRole('button', { name: 'Share Phoenix positions' }).first().click()
    await page.getByText('Confirm and sync').waitFor()
  }
  await consent()
  // Simulate consent before the queued cross-window storage event reaches the app.
  await page.getByText('Confirm and sync').evaluate((button) => {
    const defer = (event) => {
      if (event.key !== 'trigger:session') return
      event.stopImmediatePropagation()
      window.removeEventListener('storage', defer, true)
      button.click()
      window.staleConsentTested = true
    }
    window.addEventListener('storage', defer, true)
  })
  await switchSession(second)
  await page.waitForFunction(() => window.staleConsentTested)
  await dialogClosed()
  await page
    .locator('.connect')
    .filter({ hasText: short(secondWallet.address) })
    .waitFor()
  assert.equal(syncs.length, 0)
  await compose()
  assert.equal(await draft.inputValue(), '')
  await close()
  await consent()
  await switchSession(first)
  await dialogClosed()
  await page
    .locator('.connect')
    .filter({ hasText: short(address) })
    .waitFor()
  assert.equal(syncs.length, 0)
  await consent()
  await page.getByText('Confirm and sync').click()
  await dialogClosed()
  assert.ok(syncs.length === 1 && syncs[0] === 'Bearer ' + first.token)
  await context.request.post(origin + '/api/logout', {
    headers: { Authorization: 'Bearer ' + second.token },
    data: {},
  })
  console.log(
    'PASS shared-profile windows, blocked stale consent, mocked sync token, market and account drafts',
  )
  await page.locator('.connect').click()
  await page.getByText('Wallet verified', { exact: false }).first().waitFor()
  const loggedOut = page.waitForResponse((r) => r.url().endsWith('/api/logout'))
  await page.getByText('Sign out locally').click()
  assert.equal((await loggedOut).status(), 200)
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).waitFor()
  await other.getByRole('button', { name: 'Connect wallet', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'PASS desktop Wallet Standard connection, signed Ed25519 login, logout and session revocation request',
  )
} finally {
  await browser.close()
}
