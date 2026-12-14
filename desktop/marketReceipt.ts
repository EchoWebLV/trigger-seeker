import bs58 from 'bs58'

// A confirmed signature can only prove a fill if it belongs to the exact
// full-fill market message. Leave the uncertain marker in place on failure.
export async function marketReceiptKey(address: string) {
  try {
    return await crypto.subtle.importKey('raw', Uint8Array.from(bs58.decode(address)), 'Ed25519', false, [
      'verify',
    ])
  } catch {
    throw Error(
      'This browser cannot verify Phoenix order receipts. Open Trigger in an updated wallet browser.',
    )
  }
}

export async function verifyMarketSignature(key: CryptoKey, message: Uint8Array, signature: string) {
  const valid = await crypto.subtle.verify(
    'Ed25519',
    key,
    Uint8Array.from(bs58.decode(signature)),
    Uint8Array.from(message),
  )
  if (!valid)
    throw Error('Could not match this receipt to your order. Check your Phoenix account before retrying.')
}
