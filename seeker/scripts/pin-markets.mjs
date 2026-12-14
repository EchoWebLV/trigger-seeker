import { readFileSync, writeFileSync } from 'node:fs'

const registry = JSON.parse(readFileSync(new URL('../../desktop/phoenix-markets.json', import.meta.url), 'utf8'))
const lines = Object.keys(registry).sort().map(symbol => {
  const { baseLotsDecimals, tickSize, marketPubkey } = registry[symbol]
  if (!/^[A-Z0-9]{1,16}$/.test(symbol) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(marketPubkey) ||
      !Number.isSafeInteger(baseLotsDecimals) || !Number.isSafeInteger(tickSize) || tickSize <= 0) {
    throw new Error('Malformed Phoenix market ' + symbol)
  }
  return `    "${symbol}" to PhoenixMarket("${marketPubkey}", ${tickSize}, ${baseLotsDecimals}),`
})

const output = `package app.trigger.seeker

// Generated from desktop/phoenix-markets.json by seeker/scripts/pin-markets.mjs.
// Review market changes before publishing a new Android build.
internal val phoenixMarkets = mapOf(
${lines.join('\n')}
)
`
writeFileSync(new URL('../app/src/main/java/app/trigger/seeker/PhoenixMarkets.kt', import.meta.url), output)
