// The intercepted wallet fixture has no keys. Record even a connect() call on reload.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import orders from '../seeker/app/src/test/resources/market-wire.json' with { type: 'json' }
import { setup } from './walletFixture.mjs'

const other = '11111111111111111111111111111111'

test('wallet sign-in requests Pings and rejects a different brand before signing', async (t) => {
  const { page, button, responses, writes, account, calls } = await setup(t)
  responses.challenge.message = responses.challenge.message.replace('Sign in to Pings', 'Sign in to Trigger')
  await page.locator('dialog').getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await button('Mock wallet').click()
  await page.getByText('Unexpected sign-in challenge', { exact: true }).waitFor()
  assert.deepEqual(writes, [{ key: 'challenge', body: { address: account.address, brand: 'Pings' } }])
  assert.deepEqual(await calls(), [])
})

async function returning(t, state = 'connected', order = false) {
  const ui = await setup(t, { registered: true, collateral: 250, order })
  const { page, button, connect, writes, calls } = ui
  await connect()
  await button('Open long on Phoenix').waitFor()
  await page.addInitScript(
    ({ state, other }) => {
      window.addEventListener('wallet-standard:app-ready', (event) => {
        const wallet = window.walletDouble
        const [account] = wallet.accounts
        wallet.features['standard:connect'].connect = async () => {
          window.walletCalls.push('connect')
          wallet.accounts = [account]
          return { accounts: wallet.accounts }
        }
        if (state === 'disconnected') wallet.accounts = []
        if (state === 'changed') account.address = other
        if (state === 'devnet') account.chains = ['solana:devnet']
        if (state === 'other provider') wallet.name = 'Other wallet'
        if (state === 'ambiguous') event.detail.register({ ...wallet })
      })
    },
    { state, other },
  )
  const reload = async () => {
    await page.reload()
    await page.clock.fastForward(3000)
    await page.locator('.intro').waitFor({ state: 'detached' })
    await button('Trade SOL').click()
  }
  async function noWrites(expected = []) {
    assert.deepEqual(await calls(), expected)
    assert.deepEqual(
      writes.map((row) => row.key),
      ['challenge', 'login'],
    )
  }
  return { ...ui, reload, noWrites }
}

test('reloading a known and still authorized wallet restores the editable ticket without prompts', async (t) => {
  const { page, button, reload, noWrites, account } = await returning(t)
  await reload()
  await button('Open long on Phoenix').waitFor()
  await noWrites()
  const hint = await page.evaluate(() => JSON.stringify(sessionStorage))
  assert.ok(hint.includes('Mock wallet') && hint.includes(account.address))
  assert.doesNotMatch(hint, /fixture|token|collateral|transaction/)
  await page.evaluate((address) => {
    window.walletDouble.accounts.push({ address, chains: ['solana:mainnet'] })
  }, other)
  await page.clock.fastForward(1000)
  await button('Reconnect wallet').waitFor()
  await noWrites()
})

for (const state of ['devnet', 'other provider', 'ambiguous']) {
  test(state + ' does not silently select a wallet', async (t) => {
    const { button, page, reload, noWrites } = await returning(t, state)
    await reload()
    await page.locator('dialog .accountLink').waitFor()
    await button('Reconnect wallet').waitFor()
    await noWrites()
  })
}

async function reconnecting(t) {
  const ui = await returning(t, 'disconnected')
  const { button, page, reload, noWrites } = ui
  await reload()
  await page.locator('dialog .accountLink').waitFor()
  await noWrites()
  await button('Reconnect wallet').click()
  const held = Promise.withResolvers()
  await page.route('**/api/phoenix-account', (route) => held.resolve(route), { times: 1 })
  await button('Mock wallet').click()
  const read = await held.promise
  assert.equal(read.request().method(), 'GET')
  assert.equal(read.request().headers().authorization, 'Bearer fixture')
  await noWrites(['connect'])
  assert.equal(await button('Open long on Phoenix').count(), 0)
  return { ...ui, read }
}

test('explicit reconnect uses only connect and a new authenticated account read for the same wallet', async (t) => {
  const { read, button, noWrites } = await reconnecting(t)
  await read.fallback()
  await button('Open long on Phoenix').waitFor()
  await noWrites(['connect'])
})

async function replaceAccount(page) {
  await page.evaluate(() => {
    const wallet = window.walletDouble
    const [original] = wallet.accounts
    wallet.accounts = [{ ...original }]
    const feature = wallet.features['solana:signAndSendTransaction']
    const send = feature.signAndSendTransaction
    feature.signAndSendTransaction = (input) => {
      if (input.account !== wallet.accounts[0]) {
        window.walletCalls.push('stale account')
        throw Error('Wallet no longer accepts this object')
      }
      // The fixture underneath checks identity against its initial account.
      return send({ ...input, account: original })
    }
  })
}

test('a restored market ticket hands the current account object to the mock wallet', async (t) => {
  const { page, button, reload, noWrites, calls, responses, now } = await returning(t, 'connected', true)
  const { request, preview } = orders[0]
  responses['room/SOL'].market.mark = request.entry
  responses.preview = { ...preview, expires: now + 19000, exposure: responses['exposure/SOL'] }
  await reload()
  await button('Open long on Phoenix').waitFor()
  await page.locator('.tradeInputs .Stop input').fill(String(request.stop))
  await page.locator('.tradeInputs .Target input').fill(String(request.target))
  await page.locator('.budgetRow input').fill(String(request.usd))
  await page.locator('.crossEstimate').waitFor()
  await replaceAccount(page)
  await noWrites()
  await button('Open long on Phoenix').click()
  await page.waitForFunction(() => window.walletCalls.length > 0)
  assert.deepEqual(await calls(), ['send'])
  await page.getByText(/filled in full/).waitFor()
})

test('an explicit reconnect hands the current account object to the mock wallet for funds', async (t) => {
  const { page, read, button, noWrites, calls, approve, done, account } = await reconnecting(t)
  account.withdrawableUsd = 5.04321
  await read.fallback()
  await button('Open long on Phoenix').waitFor()
  await page.locator('dialog .accountLink').click()
  await button('Withdraw').click()
  await button('Max').click()
  await replaceAccount(page)
  await noWrites(['connect'])
  await approve('withdrawal')
  await page.waitForFunction(() => window.walletCalls.length > 1)
  assert.deepEqual(await calls(), ['connect', 'send'])
  await done()
})

test('disconnecting during the account check cancels reconnect', async (t) => {
  const { page, read, button, noWrites } = await reconnecting(t)
  await page.evaluate(() => {
    window.walletDouble.accounts = []
  })
  await read.fallback()
  await page.locator('dialog [role="alert"]').waitFor()
  await button('Back to ticket').click()
  await button('Reconnect wallet').waitFor()
  await noWrites(['connect'])
})

test('a late response cannot restore a session signed out in another window', async (t) => {
  const { page, read, button, noWrites } = await reconnecting(t)
  await page.evaluate(() => localStorage.removeItem('trigger:session'))
  await read.fallback()
  await page.getByText(/Account changed. Review your account/).waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('trigger:session')), null)
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage)), /Mock wallet/)
  assert.equal(await button('Open long on Phoenix').count(), 0)
  await noWrites(['connect'])
})

test('a different account requires a deliberate login and a new challenge', async (t) => {
  const { button, page, account, reload, noWrites, calls, responses, writes } = await returning(t, 'changed')
  await reload()
  await page.locator('dialog .accountLink').waitFor()
  await button('Reconnect wallet').click()
  await noWrites()
  responses.challenge.message = responses.challenge.message.replace(account.address, other)
  responses.login.user.address = account.address = other
  await button('Mock wallet').click()
  await button('Open long on Phoenix').waitFor()
  assert.deepEqual(await calls(), ['connect', 'login'])
  assert.deepEqual(
    writes.map((row) => row.key),
    ['challenge', 'login', 'challenge', 'login', 'logout'],
  )
  assert.equal(writes[2].body.address, other)
})

test('a stale or mismatched read never reconnects a matching provider', async (t) => {
  const { button, page, responses, now, account, reload, noWrites } = await returning(t)
  responses['phoenix-account'] = { ...account, asOf: now - 20_000 }
  await reload()
  await button('Reconnect wallet').click()
  responses['phoenix-account'] = { ...account, asOf: now, address: other }
  await button('Mock wallet').click()
  await page.locator('dialog [role="alert"]').waitFor()
  await noWrites(['connect'])
  await button('Back to ticket').click()
  await button('Reconnect wallet').waitFor()
})

test('an expired session signs out and forgets the earlier provider', async (t) => {
  const { button, page, reload, noWrites } = await returning(t)
  await page.route('**/api/phoenix-account', (route) =>
    route.fulfill({ status: 401, json: { error: 'Expired' } }),
  )
  await reload()
  await page.locator('dialog').getByRole('button', { name: 'Connect wallet', exact: true }).waitFor()
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage)), /Mock wallet/)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('trigger:session'))), null)
  assert.equal(await button('Open long on Phoenix').count(), 0)
  await noWrites()
})
