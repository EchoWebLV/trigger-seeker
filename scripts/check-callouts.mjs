// Read-only acceptance check against a running Pings with a fresh Tailgate sample.
import { chromium, firefox, webkit } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'

const engine = process.env.BROWSER_ENGINE || 'chromium'
const origin = process.env.QA_URL || 'http://127.0.0.1:8789'
const output = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(output, { recursive: true })
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === 'chromium' ? { channel: 'chrome' } : {},
)
const issues = []
const page = await browser.newPage({ viewport: { width: 1480, height: 980 }, reducedMotion: 'reduce' })
page.setDefaultTimeout(18000)
page.on('pageerror', (e) => issues.push(e.message))
await page.route('**/*', (route) => {
  const req = route.request()
  if (req.method() === 'GET' && new URL(req.url()).origin === origin) return route.continue()
  issues.push(req.method() + ' ' + new URL(req.url()).pathname)
  return route.abort()
})
const button = (name) => page.getByRole('button', { name, exact: true })
const capture = async (name) => {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: output + '/' + engine + '-' + name + '.png', animations: 'disabled' })
}
const posts = page.locator('.calloutRow')
const active = page.locator('header nav [aria-current=page]')

try {
  await page.goto(origin + '/callouts')
  await page.locator('.intro').waitFor({ state: 'detached' })
  await posts.first().waitFor()
  assert.equal(await active.innerText(), 'Callouts')
  const tracked = await posts.count()
  assert.equal(await posts.locator('.calloutLinks button').count(), tracked)
  assert.equal(await posts.locator('a[href^="https://pump.fun/callouts/"][rel~=noreferrer]').count(), tracked)
  await posts.locator('.calloutSide[data-side]').first().waitFor({ timeout: 42000 })
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.calloutAvatar img')).some((img) => img.naturalWidth > 0),
  )
  const open = await posts.locator('.calloutSide').count()
  assert.equal(await posts.locator('.calloutNumbers').count(), open)
  await posts.locator('.calloutComparison').first().waitFor({ timeout: 42000 })
  await capture('callouts')
  await button('All posts').click()
  await page.locator('.calloutMint').first().waitFor()
  assert.equal(await page.locator('.calloutRow:has(.calloutMint) button').count(), 0)
  const total = await posts.count()
  assert.ok(total > tracked)
  const search = page.getByRole('textbox', { name: 'Search callouts' })
  await search.fill('no-matching-post-321010923823871184')
  await page.getByText('No matching posts.', { exact: true }).waitFor()
  await button('Clear callout search').click()
  await button('Tracked markets').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await capture('callouts-mobile')
  await page.setViewportSize({ width: 1480, height: 980 })
  await page.locator('header nav').getByRole('button', { name: 'Home', exact: true }).click()
  await page.locator('.pulseCore').first().waitFor()
  await page.locator('.pulseCore[data-split=ready] .pulseSplitRing').first().waitFor({ timeout: 42000 })
  const samples = await page
    .locator('.pulseCore[data-split=ready]')
    .evaluateAll((buttons) => buttons.map((b) => b.title))
  for (const title of samples) {
    const parts = title.match(
      /^(\d+)% long, (\d+)% short · (\d+) sampled accounts · Hyperliquid (\d+) · Phoenix (\d+)/,
    )
    assert.ok(parts)
    assert.equal(+parts[1] + +parts[2], 100)
    assert.ok(+parts[3] >= 3)
    assert.equal(+parts[4] + +parts[5], +parts[3])
  }
  await capture('home-splits')
  const bubble = page.locator('.pulseMoon[data-kind=callouts]').first()
  await bubble.waitFor()
  const symbol = (await bubble.getAttribute('aria-label')).split(' ')[0]
  await bubble.click()
  const source = page.locator('.pulsePart.pointed .pulseCallout').first()
  await source.waitFor()
  assert.ok((await source.getAttribute('href')).startsWith('https://pump.fun/callouts/' + symbol + '/'))
  await capture('home-callouts')
  await button('All callouts').click()
  await posts.first().waitFor()
  assert.equal(new URL(page.url()).searchParams.get('symbol'), symbol)
  const links = posts.locator('.calloutLinks button')
  assert.equal(await posts.count(), await links.count())
  assert.ok((await links.allTextContents()).every((t) => t.includes(symbol)))
  await links.first().click()
  await page.waitForURL(origin + '/?market=' + symbol)
  assert.ok((await page.locator('dialog[open]').count()) === 0)
  await page.goBack()
  await posts.first().waitFor()
  assert.equal(new URL(page.url()).searchParams.get('symbol'), symbol)
  await page.reload()
  await posts.first().waitFor()
  assert.equal(await page.getByLabel('Choose callout market').inputValue(), symbol)
  assert.deepEqual(issues, [])
  console.log({ engine, tracked, total, open, samples: samples.length, symbol, issues })
} finally {
  await browser.close()
}
