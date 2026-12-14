import { test } from 'node:test'
import assert from 'node:assert/strict'
import bs58 from 'bs58'
import { marketReceiptKey, verifyMarketSignature } from './marketReceipt.ts'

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
