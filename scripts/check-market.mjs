// Read-only check. Never connect a wallet, send an order or follow external links.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { chromium, firefox, webkit } from 'playwright'
const origin = new URL(process.env.QA_URL || 'http://127.0.0.1:8789').origin
const engine = process.env.BROWSER_ENGINE || 'chromium'
const out = process.env.QA_OUTPUT || 'data/testing/market'
mkdirSync(out, { recursive: true })
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === 'chromium' ? { channel: 'chrome' } : {},
)
const page = await browser.newPage({ viewport: { width: 1440, height: 1010 }, reducedMotion: 'reduce' })
page.setDefaultTimeout(12500)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.route('**/*', (route) => {
  const r = route.request()
  if (r.method() !== 'GET' || new URL(r.url()).origin !== origin) {
    errors.push(r.method() + ' ' + new URL(r.url()).pathname)
    return route.abort()
  }
  return route.continue()
})
const button = (name) => page.getByRole('button', { name, exact: true })
async function snap(key) {
  await page.waitForTimeout(200)
  await page.screenshot({ path: out + '/' + key + '.png', animations: 'disabled' })
}
async function resize(width) {
  await page.setViewportSize({ width, height: width < 500 ? 844 : 1010 })
  const clipped = await page
    .locator('dialog,.sheet,.tradeForm,.ticketAction,.browserWallet,.walletLinks')
    .evaluateAll((nodes) =>
      nodes
        .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 2)
        .map((n) => n.className || n.tagName),
    )
  assert.deepEqual(clipped, [])
}
try {
  // Query string data cannot preload order parameters or propagate to a wallet.
  await page.goto(origin + '/?market=AAVE&leverage=30&usd=500&side=Short&execution=market#ignored')
  await page.locator('.intro').waitFor({ state: 'detached' })
  await button('Trade AAVE').click()
  const ticket = page.locator('.tradeForm')
  const amount = ticket.locator('.budgetRow input'),
    slider = ticket.getByRole('slider', { name: 'Leverage', exact: true })
  for (const name of ['Phoenix · Live', 'Market', 'Long'])
    assert.equal(await button(name).getAttribute('aria-pressed'), 'true', name)
  assert.equal(await amount.inputValue(), '10')
  assert.equal(await slider.inputValue(), '1')
  assert.equal(await ticket.getByText(/Simulate & review/).count(), 0)
  await button('Short').click()
  await amount.fill('20')
  await ticket.locator('input[type=range][aria-label=Leverage]:not([disabled])').waitFor()
  await button('Increase leverage').click()
  assert.equal(await slider.inputValue(), '2')
  assert.ok((await ticket.locator('.budgetRow').innerText()).includes('$40.00'))
  await snap('market')
  for (const w of [320, 360, 390, 430, 768, 1280, 1440]) {
    await resize(w)
    const pos = await ticket.locator('.ticketAction .primary').boundingBox()
    assert.ok(pos && pos.y >= 0 && pos.y + pos.height <= page.viewportSize().height + 1)
    if (w === 390) await snap('phone')
  }
  await ticket.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.getByText('No Solana wallet detected in this browser', { exact: true }).waitFor()
  const open = page.getByRole('link', { name: 'Open in Phantom' })
  const link = new URL(await open.getAttribute('href'))
  const root = origin.startsWith('https:') ? origin : 'https://trigger-production-5dc72541.up.railway.app'
  assert.equal(link.origin, 'https://phantom.com')
  assert.equal(decodeURIComponent(link.pathname), '/ul/browse/' + root + '/?market=AAVE')
  assert.equal(link.searchParams.get('ref'), root)
  assert.equal(await page.locator('.walletLinks svg[role="img"]').count(), 1)
  await snap('wallet')
  for (const w of [320, 390, 768, 1440]) await resize(w)
  await button('Back to ticket').click()
  // The range's maximum is 1 while the public sizing tiers reload.
  await ticket.locator('input[type=range][aria-label=Leverage]:not([disabled])').waitFor()
  assert.equal(await amount.inputValue(), '20')
  assert.equal(await slider.inputValue(), '2')
  assert.equal(await button('Short').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('Market').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(errors, [])
  console.log(
    'PASS',
    engine,
    'Phoenix Market, short, $20 × 2, wallet handoff link, draft intact, 7 screen widths, no wallet or POST',
  )
} catch (err) {
  await snap('failure')
  throw err
} finally {
  await browser.close()
}
