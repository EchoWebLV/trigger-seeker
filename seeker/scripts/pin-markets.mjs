import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const read = path => readFileSync(new URL('../../' + path, import.meta.url))
const registry = JSON.parse(read('desktop/phoenix-markets.json'))
const assetIds = JSON.parse(read('desktop/phoenix-asset-ids.json'))
const references = JSON.parse(read('desktop/rwa-markets.json'))
const icons = JSON.parse(read('public/icons/sources.json'))
for (const [symbol, market] of Object.entries(references)) {
  if (!Object.hasOwn(registry, symbol) || !['Stocks', 'ETFs', 'Commodities'].includes(market.category) ||
      typeof market.liveEnabled !== 'boolean') throw new Error('Malformed reference market ' + symbol)
}
const symbols = Object.keys(registry).sort()
if (new Set(Object.values(assetIds)).size !== symbols.length ||
    symbols.some(sym => !Number.isSafeInteger(assetIds[sym]) || assetIds[sym] < 0 || assetIds[sym] > 2147483647))
  throw new Error('Review Phoenix asset IDs before building')
const lines = symbols.map(symbol => {
  const { baseLotsDecimals, tickSize, marketPubkey } = registry[symbol]
  if (!/^[A-Z0-9]{1,16}$/.test(symbol) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(marketPubkey) ||
      !Number.isSafeInteger(baseLotsDecimals) || !Number.isSafeInteger(tickSize) || tickSize <= 0) {
    throw new Error('Malformed Phoenix market ' + symbol)
  }
  const ref = references[symbol]
  const metadata = ref ? `, "${ref.category}", liveEnabled = ${ref.liveEnabled}` +
    (ref.hyper === null ? ', hasHyperliquid = false' : '') : ''
  return `    "${symbol}" to PhoenixMarket("${marketPubkey}", ${tickSize}, ${baseLotsDecimals}${metadata}),`
})
const logos = symbols.map(symbol => {
  const { file, sha256 } = icons[symbol]
  if (![symbol + '.png', symbol + '.jpg'].includes(file)) throw new Error('Unexpected logo for ' + symbol)
  const bytes = read('public/icons/' + file)
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Logo mismatch for ' + symbol)
  const name = 'market_' + file.toLowerCase()
  writeFileSync(new URL('../app/src/main/res/drawable-nodpi/' + name, import.meta.url), bytes)
  return `    "${symbol}" to R.drawable.market_${symbol.toLowerCase()},`
})

const output = `package app.trigger.seeker

// Generated from desktop/{phoenix,rwa}-markets.json by seeker/scripts/pin-markets.mjs.
// Review market changes before publishing a new Android build.
internal val phoenixMarkets = mapOf(
${lines.join('\n')}
)

// Pin conditional exits to the intended asset identifier as well as its order book.
internal val phoenixAssetIds = mapOf(
${symbols.map(symbol => `    "${symbol}" to ${assetIds[symbol]},`).join('\n')}
)

// Exact CoinGecko files from public/icons/sources.json. Never use for arbitrary pool tickers.
internal val marketLogos = mapOf(
${logos.join('\n')}
)
`
writeFileSync(new URL('../app/src/main/java/app/trigger/seeker/PhoenixMarkets.kt', import.meta.url), output)
