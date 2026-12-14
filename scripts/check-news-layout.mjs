// Read-only browser check. All preferences and bookmarks live in this fresh browser context.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { chromium, firefox, webkit } from 'playwright'

const origin = process.env.QA_URL || 'http://127.0.0.1:8789'
const output = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(output, { recursive: true })
const engine = process.env.BROWSER_ENGINE || 'chromium'
const browser = await { chromium, firefox, webkit }[engine].launch({
  ...(engine === 'chromium' ? { channel: 'chrome' } : {}),
})
const desktop = { width: 1440, height: 960 }
const page = await browser.newPage({ viewport: desktop, reducedMotion: 'reduce' })
page.setDefaultTimeout(16000)
const button = (name) => page.getByRole('button', { name, exact: true })
const rows = page.locator('.newsStories .newsStory')
const amount = page.getByLabel('Order size', { exact: true })
const issues = []
page.on('pageerror', (error) => issues.push(error.message))
await page.route('**/*', (route) => {
  const request = route.request()
  if (request.method() === 'GET') return route.continue()
  issues.push(request.method() + ' ' + new URL(request.url()).pathname)
  return route.abort()
})

async function expectLayout(layout) {
  assert.equal(await page.locator('.newsStories').getAttribute('data-layout'), layout)
  for (const name of ['List', 'Grid']) {
    const control = button(name + ' view')
    assert.ok(await control.isVisible())
    assert.equal(await control.getAttribute('aria-pressed'), String(name.toLowerCase() === layout))
  }
}

async function open(layout) {
  await page.goto(origin + '/news')
  await page.locator('.intro').waitFor({ state: 'detached' })
  await rows.nth(1).waitFor()
  await page.evaluate(() => document.fonts.ready)
  await expectLayout(layout)
}

async function capture(name) {
  await page.locator('.newsPage').evaluate((node) => (node.scrollTop = 0))
  await page.screenshot({ path: output + '/news-' + name + '.png', animations: 'disabled' })
}

const widths = [
  320, 360, 390, 430, 500, 640, 675, 768, 840, 841, 960, 1024, 1040, 1150, 1151, 1300, 1440, 1640,
]
async function checkWidths(layout) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 855 })
    const errors = await page.locator('.newsStories').evaluate((feed, view) => {
      const bad = []
      const bounds = (el) => el.getBoundingClientRect()
      const cells = [...feed.querySelectorAll('.newsStory')].map(bounds)
      const wrapper = feed.clientWidth ? feed : feed.closest('.newsDesk')
      const style = getComputedStyle(wrapper)
      const left = bounds(wrapper).left + wrapper.clientLeft + parseFloat(style.paddingLeft)
      const width = wrapper.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      for (const node of document.querySelectorAll(
        '.newsPage,.storyTools,.storyLayout,.newsStory,.storyCopy,.storyActions,.newsLevels,.newsOrderActions,.newsDisclosure',
      )) {
        if (node.clientWidth && node.scrollWidth > node.clientWidth + 2)
          bad.push(node.className + ' overflow')
      }
      if (view === 'list') {
        if (cells.some((cell) => Math.abs(cell.x - left) > 2 || Math.abs(cell.width - width) > 2))
          bad.push('list row does not fill the feed')
        if (cells.some((c, i) => i && c.top < cells[i - 1].bottom - 1)) bad.push('rows overlap')
      } else if (innerWidth >= 1300 && (cells[0].right > cells[1].left || cells[0].top !== cells[1].top))
        bad.push('desktop grid is not two columns')
      return bad
    }, layout)
    assert.deepEqual(errors, [], engine + ' ' + layout + ' ' + width + 'px: ' + errors.join(', '))
    if (width === 390) await capture(layout + '-mobile')
  }
  await page.setViewportSize(desktop)
}

try {
  await open('list')
  await page.locator('.newsCalendar').waitFor()
  await page.locator('.newsStory .newsQuote').first().waitFor()
  await capture('list')
  await checkWidths('list')
  const headlines = rows.locator('h3')
  const before = await headlines.allTextContents()
  const first = await rows.first().elementHandle()
  await button('Grid view').press('Enter')
  await expectLayout('grid')
  assert.ok(await first.evaluate((node) => node.isConnected))
  assert.deepEqual(await headlines.allTextContents(), before)
  await capture('grid')
  await checkWidths('grid')
  await open('grid')

  await amount.selectOption('50')
  await button('Headlines').click()
  const market = page.getByLabel('Story market', { exact: true }).first()
  const symbol = (await market.count()) && (await market.locator('option').nth(1).getAttribute('value'))
  if (symbol) await market.selectOption(symbol)
  await button('List view').press('Space')
  await expectLayout('list')
  assert.equal(await button('Headlines').getAttribute('aria-pressed'), 'true')
  assert.equal(await amount.inputValue(), '50')
  if (symbol) assert.equal(await market.inputValue(), symbol)
  const title = await headlines.first().innerText()
  await rows.first().locator('.newsSave').click()
  await button('Saved').click()
  await button('Grid view').click()
  await button('List view').click()
  assert.equal(await rows.count(), 1)
  assert.equal(await headlines.first().innerText(), title)
  assert.equal(await rows.first().locator('.newsSave').getAttribute('aria-pressed'), 'true')
  await button('AI insights').click()
  await page.locator('.newsStory[data-kind=insight]').first().waitFor()
  await button('Grid view').click()
  assert.equal(await button('AI insights').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.newsStory[data-kind=news]').count(), 0)
  await button('List view').click()
  await open('list')
  await button('Trade-ready').click()
  await page.locator('.newsPaper,.newsStories .newsEmpty b').first().waitFor()
  await capture('list-setups')
  await button('Grid view').click()
  assert.equal(await button('Trade-ready').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.newsStory[data-ready=false]').count(), 0)
  await page.evaluate(() => localStorage.setItem('trigger:newsLayout', JSON.stringify('invalid')))
  await open('list')
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'trigger:newsLayout') throw new DOMException('Storage blocked', 'SecurityError')
      return original.call(this, key, value)
    }
  })
  await button('Grid view').click()
  await expectLayout('grid')
  assert.deepEqual(issues, [])
  console.log(
    'PASS',
    engine,
    widths.length,
    'widths per layout, keyboard, preference, storage failure, filters, saved story, order size, no writes',
  )
} finally {
  await browser.close()
}
