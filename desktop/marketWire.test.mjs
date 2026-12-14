import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkedOrder } from './order.ts'

// Actual unsigned SDK encodings for a disposable authority, under fixed
// market metadata. The same bytes must pass both wallet clients.
const samples = JSON.parse(
  readFileSync(new URL('../seeker/app/src/test/resources/market-wire.json', import.meta.url)),
)
test('half-tick exit requests must resolve to the higher Phoenix tick', () => {
  const { request, preview } = samples[0]
  const now = preview.expires - 10_000
  for (const field of ['stop', 'target']) {
    const level = request[field]
    // Both are exactly half a tick away from the original packet. Only the
    // lower request rounds up to the reviewed tick.
    assert.ok(checkedOrder(preview, { ...request, [field]: level - 0.005 }, now))
    assert.throws(() => checkedOrder(preview, { ...request, [field]: level + 0.005 }, now))
  }
})

for (const { request: q, preview: p } of samples) {
  const now = p.expires - 10000
  const id = q.side + ' ' + (p.createsAccount ? 'with' : 'without') + ' exit account creation'
  test('accepts a pinned atomic Phoenix market order ' + id, () => {
    const raw = Buffer.from(p.transaction, 'base64')
    assert.deepEqual(Buffer.from(checkedOrder(p, q, now)), raw)
    for (const change of [
      { execution: undefined },
      { execution: 'limit' },
      { usd: q.usd + 1 },
      { entry: q.entry + 0.01 },
      { riskUsd: 1 },
      { address: 'other' },
    ])
      assert.throws(() => checkedOrder(p, { ...q, ...change }, now))
    for (const change of [
      { execution: undefined },
      { execution: 'limit' },
      { entryTicks: String(+p.entryTicks + 1) },
      { createsAccount: !p.createsAccount },
      { limit: p.limit + 0.01 },
      { limitTicks: String(+p.limitTicks + 1) },
      { baseLots: String(+p.baseLots + 1) },
      { exposure: undefined },
      { exposure: { ...p.exposure, netBaseLots: q.side === 'Long' ? -1 : 1 } },
      { exposure: { ...p.exposure, asOf: now - 20000 } },
      { exposure: { ...p.exposure, collateralUsd: 0 } },
      { transaction: Buffer.concat([raw, Buffer.from([0])]).toString('base64') },
    ]) {
      assert.throws(() => checkedOrder({ ...p, ...change }, q, now))
    }
    assert.throws(() => checkedOrder(p, q, p.expires))
  })
  test('rejects altered market accounts, entry flags and exits ' + id, () => {
    const msg = Buffer.from(p.transaction, 'base64')
    const block = 69 + 32 * msg[68]
    // Blockhash is dynamic. Check every other byte of the message including
    // accounts, enforced fill size, price cap, exit size, trigger direction and fees.
    for (let i = 0; i < msg.length; i++) {
      if (i >= block && i < block + 32) continue
      const bytes = Buffer.from(msg)
      bytes[i] ^= 1
      assert.throws(() => checkedOrder({ ...p, transaction: bytes.toString('base64') }, q, now), 'byte ' + i)
    }
  })
}
