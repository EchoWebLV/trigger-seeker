import test from 'node:test'
import assert from 'node:assert/strict'
import { discovery, poolsFor } from './discovery.js'

const mint = 'So11111111111111111111111111111111111111112'
const other = '2eqFvLZTCUNxNPSKVdcpjFPuudvP44fHSQVJHyVgETCH'
const address = '2hAZAsB63kGThF2BvhoMxoSUGWk8mvkdWudVXGNLLKQ4'
const token = (address, symbol) => ({
  id: 'solana_' + address,
  type: 'token',
  attributes: { address, symbol, name: symbol },
})
const raw = {
  included: [token(mint, 'SOL'), token(other, 'TEST')],
  data: [
    {
      type: 'pool',
      attributes: {
        address,
        base_token_price_usd: '0.002',
        quote_token_price_usd: '61',
        reserve_in_usd: '3500',
        price_change_percentage: { h24: '-1.25' },
        transactions: { h24: { buys: 14, sells: 0 } },
      },
      relationships: {
        base_token: { data: { id: 'solana_' + other } },
        quote_token: { data: { id: 'solana_' + mint } },
      },
    },
  ],
}
test('Solana pool observations are attributed to mints, never symbols', () => {
  const [base] = poolsFor(raw)
  assert.deepEqual(base, {
    mint: other,
    pool: address,
    symbol: 'TEST',
    name: 'TEST',
    change: -1.25,
    price: 0.002,
    liquidity: 3500,
    buys: 14,
    sells: 0,
    volume: null,
  })
  const [quote] = poolsFor(raw, mint)
  assert.equal(quote.price, 61)
  assert.equal(quote.mint, mint)
  assert.equal(quote.change, null)
  assert.equal(quote.buys, 0)
  assert.equal(quote.sells, 14)
  assert.deepEqual(poolsFor(raw, address), [])
  assert.deepEqual(poolsFor({ ...raw, included: [] }), [])
  assert.deepEqual(
    poolsFor({
      ...raw,
      data: [{ ...raw.data[0], attributes: { ...raw.data[0].attributes, address: '../bad' } }],
    }),
    [],
  )
})
test('Concurrent and repeated Solana lookups share cache, invalid mint never reaches provider', async () => {
  let called = 0
  const get = discovery({
    key: 'test',
    request: async (url, params) => {
      assert.match(url, /\/networks\/solana\/tokens\/So1+2\/pools\?include=base_token,quote_token$/)
      assert.equal(params.redirect, 'error')
      called++
      return Response.json(raw)
    },
  })
  await assert.rejects(get('a'.repeat(32)), /mint/)
  await assert.rejects(get('SOL'), /mint/)
  const [a, b] = await Promise.all([get(mint), get(mint)])
  assert.deepEqual(a, b)
  assert.equal(a.items[0].mint, mint)
  assert.deepEqual(await get(mint), a)
  assert.equal(called, 1)
})
