import { test } from 'node:test'
import assert from 'node:assert/strict'
import bs58 from 'bs58'
import orders from '../seeker/app/src/test/resources/market-wire.json' with { type: 'json' }
import {
  canMatch,
  marketReceiptKey,
  orderLookup,
  validSignature,
  verifyMarketSignature,
} from './marketReceipt.ts'

// RFC 8032 section 7.1, test 2, signs a single byte. No wallet or private key.
const address = bs58.encode(
  Buffer.from('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c', 'hex'),
)
const signature = bs58.encode(
  Buffer.from(
    '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da' +
      '085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
    'hex',
  ),
)

test('accepts only a receipt signed by this wallet over the exact approved message', async () => {
  const message = Uint8Array.of(0x72)
  const key = await marketReceiptKey(address)
  await verifyMarketSignature(key, message, signature)
  await assert.rejects(verifyMarketSignature(key, Uint8Array.of(0x73), signature))
  await assert.rejects(verifyMarketSignature(key, message, bs58.encode(new Uint8Array(64).fill(7))))
  await assert.rejects(
    verifyMarketSignature(
      await marketReceiptKey(bs58.encode(new Uint8Array(32).fill(8))),
      message,
      signature,
    ),
  )
})

test('only canonical 64-byte nonzero signatures become receipt links', () => {
  for (const bad of [
    null,
    1,
    'pending',
    '1'.repeat(64),
    '2'.repeat(64),
    '0'.repeat(88),
    'z'.repeat(88),
    signature + '/',
    signature.slice(0, -1) + '⚠',
  ]) {
    assert.equal(validSignature(bad), false)
    assert.equal(orderLookup({ signature: bad }), undefined)
  }
  assert.equal(orderLookup(signature), signature)
  assert.equal(orderLookup({ signature, execution: 'market', started: 1, id: 'legacy' }), signature)
  assert.equal(
    validSignature(bs58.encode(Uint8Array.from({ length: 64 }, (_, i) => (i === 63 ? 1 : 0)))),
    true,
  )
})

test('missing metadata cannot turn a candidate into a generic lookup', () => {
  const { transaction } = orders[0].preview
  const candidate = { signature, receiptSlot: 100, transaction }
  const marker = { execution: 'market', started: 1, id: 'attempt', candidate }
  assert.deepEqual(orderLookup(marker), candidate)
  assert.ok(canMatch(candidate))
  for (const patch of [
    { transaction: undefined },
    { transaction: 'not base64' },
    { transaction: Buffer.alloc(512).toString('base64') },
    ...[undefined, null, '1', 0, -5, 1.5, Number.MAX_SAFE_INTEGER + 1].map((receiptSlot) => ({
      receiptSlot,
    })),
  ]) {
    const lookup = orderLookup({ ...marker, candidate: { ...candidate, ...patch } })
    assert.equal(lookup.signature, signature)
    assert.equal(canMatch(lookup), false)
  }
  for (const patch of [
    { execution: undefined },
    { id: undefined },
    { candidate: null },
    { candidate: { signature: 'bad' } },
  ]) {
    assert.equal(orderLookup({ ...marker, signature, ...patch }), undefined)
  }
  assert.equal(canMatch(orderLookup({ ...marker, signature })), false)
  assert.equal(canMatch(orderLookup({ ...marker, version: 2 })), false)
  assert.equal(canMatch(orderLookup({ ...marker, candidate: { ...candidate, version: 2 } })), false)
  // Even a flattened candidate must never look like an exact legacy receipt.
  const legacy = { started: 1, id: 'legacy', execution: 'market', signature }
  assert.equal(orderLookup({ ...legacy, ...candidate }), undefined)
  assert.equal(orderLookup({ ...legacy, id: undefined }), undefined)
  assert.equal(orderLookup({ ...legacy, started: undefined }), undefined)
})
