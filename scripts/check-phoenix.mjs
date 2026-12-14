// Optional integration check. Read-only market + blockhash calls, then unsigned RPC simulation.
import { generateKeyPairSigner } from '@solana/kit'
import { createPhoenixClient } from '@ellipsis-labs/rise'
import { buildOrder, preview, rpcUrl } from '../server/phoenix.js'
import { checkedOrder } from '../desktop/order.ts'
import assert from 'node:assert/strict'

const client = createPhoenixClient({ rpcUrl })
const address = (await generateKeyPairSigner()).address
const list = async () => (await fetch('http://127.0.0.1:8789/api/markets')).json()
try {
  const markets = (await list()).markets
  for (const symbol of ['SOL', 'NVDA']) {
    const market = markets.find((m) => m.symbol === symbol)
    assert.ok(market)
    if (!market.liveEnabled) {
      console.log(symbol, 'session blocked.', market.liveReason)
      continue
    }
    assert.ok(market.mark > 0, 'Missing Phoenix mark')
    for (const d of [1, -1]) {
      const entry = market.mark * (1 - 0.01 * d)
      const request = {
        symbol,
        side: d > 0 ? 'Long' : 'Short',
        usd: 175,
        entry,
        stop: entry * (1 - 0.02 * d),
        target: entry * (1 + 0.04 * d),
      }
      const quote = await buildOrder(client, address, request, market.mark)
      assert.ok(checkedOrder(quote, { ...request, address }).length > 100)
      console.log(symbol, request.side, 'unsigned Phoenix order passed the desktop guard.')
      if (d > 0 && symbol === 'SOL') {
        await assert.rejects(preview({ list, client }, { address }, request), (e) => {
          if (e.status !== 422) console.error('Simulation check was inconclusive.', e.status, e.message)
          return e.status === 422
        })
        console.log('RPC simulation rejected an unfunded test wallet as expected.')
      }
    }
  }
} finally {
  client.dispose()
}
