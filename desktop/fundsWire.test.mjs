import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkedFunds, checkedRegistrationSignature } from './fundsWire.js'
import fixtures from '../seeker/app/src/test/resources/funds-wire.json' with { type: 'json' }

// The same unsigned SDK messages (random public key) are run on Android.
// No signing or RPC calls are needed to exercise the wallet boundary.
for (const [i, { request: q, preview: p }] of fixtures.entries()) {
  const title = [i, q.action, q.symbol].filter((x) => x !== undefined).join(' ')
  const raw = Uint8Array.from(Buffer.from(p.transaction, 'base64'))
  const check = (preview = {}, request = {}, owner = p.address, now = p.expires - 30_000) =>
    checkedFunds({ ...p, ...preview }, { ...q, ...request }, owner, now)
  test(title + ' matches reviewed wallet, amounts and expiry', async () => {
    assert.deepEqual(await check(), raw)
    await assert.rejects(check({}, {}, '11111111111111111111111111111111'))
    await assert.rejects(check({}, {}, p.address, p.expires))
    await assert.rejects(check({}, {}, p.address, p.expires - 45_001))
    await assert.rejects(check({ feeLamports: undefined }))
    await assert.rejects(check({ feeUsd: NaN }))
    await assert.rejects(check({ rentLamports: -1 }))
    await assert.rejects(check({ action: 'invalid' }, { action: 'invalid' }))
    if (q.amountUsd) {
      for (const amountUsd of [0, -1, q.amountUsd + 1, 0.0000001, '10', null, 2 ** 54]) {
        await assert.rejects(check({ amountUsd }, { amountUsd }))
      }
    }
    if (q.symbol) {
      for (const fields of [
        { mark: p.mark * 2 },
        { symbol: q.symbol === 'BTC' ? 'SOL' : 'BTC' },
        { netBaseLots: -q.netBaseLots },
        { netBaseLots: q.netBaseLots * 2 },
        { limit: p.limit * 2 },
        { limitTicks: p.limitTicks + 1 },
      ])
        await assert.rejects(check(fields, fields))
    }
  })
  test(
    title + ' rejects injected accounts, alternate programs, extra permissions and modified data',
    async () => {
      const header = 1 + raw[0] * 64
      const keys = raw[header + 3]
      const indexes = [0, 1, header, header + 1, header + 2, header + 3]
      for (let k = 0; k < keys; k++) indexes.push(header + 4 + 32 * k)
      const start = header + 4 + 32 * keys + 32
      // Include all instructions, account indexes, price, lot quantity, minimum fill and reduce-only bit.
      for (let b = start; b < raw.length; b++) indexes.push(b)
      for (const i of indexes) {
        const altered = Buffer.from(raw)
        altered[i] ^= 1
        await assert.rejects(check({ transaction: altered.toString('base64') }), 'changed byte ' + i)
      }
      for (const packet of [raw.slice(0, -1), [...raw, 0]]) {
        await assert.rejects(check({ transaction: Buffer.from(packet).toString('base64') }))
      }
    },
  )
  if (q.action === 'register')
    test(title + ' permits changes to the payer slot only', () => {
      const signed = raw.slice()
      signed.fill(1, 1, 65)
      assert.deepEqual(checkedRegistrationSignature(raw, signed), signed)
      assert.throws(() => checkedRegistrationSignature(raw, raw))
      for (const i of [0, 65, 128, 129, signed.length - 1]) {
        const edited = signed.slice()
        edited[i] ^= 1
        assert.throws(() => checkedRegistrationSignature(raw, edited))
      }
      assert.throws(() => checkedRegistrationSignature(raw, signed.slice(0, -1)))
    })
}
