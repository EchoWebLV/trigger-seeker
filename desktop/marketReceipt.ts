import bs58 from 'bs58'

// Older clients query any top-level signature as an exact match. Keep a
// wallet's unverified ID nested, even when the preview predates receiptSlot.
export type Candidate = { signature: string; transaction: string; receiptSlot?: number }
export type OrderReceipt = {
  id: string
  started: number
  execution?: 'market'
  signature?: string
  candidate?: Candidate
  declined?: boolean
}

// Unlike optional UI preferences, a damaged or unreadable wallet marker
// must never be treated as an empty slot. Keep the exact bytes for the lock.
export function readOrderReceipt(key: string): {
  marker: OrderReceipt | string | null
  version: string
  unavailable?: boolean
} {
  let version: string | undefined
  try {
    version = localStorage.getItem('trigger:' + key) ?? 'null'
    const marker = JSON.parse(version)
    if (marker === null || (marker && (typeof marker === 'string' || typeof marker === 'object')))
      return { marker, version }
  } catch {
    // Use the same safety wait and manual review as an interrupted legacy order.
  }
  return { marker: 'pending', version: version ?? '', unavailable: version === undefined }
}

export function validSignature(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 64 || value.length > 88) return false
  const bytes = bs58.decodeUnsafe(value)
  return !!bytes && bytes.length === 64 && bytes.some((b) => b !== 0) && bs58.encode(bytes) === value
}

export function orderLookup(marker: OrderReceipt | string | null): Candidate | string | undefined {
  if (!marker) return
  if (typeof marker === 'string') return validSignature(marker) ? marker : undefined
  if (
    typeof marker !== 'object' ||
    typeof marker.id !== 'string' ||
    !marker.id ||
    !Number.isSafeInteger(marker.started) ||
    marker.started <= 0 ||
    marker.declined
  )
    return
  if ('candidate' in marker) {
    if (marker.execution !== 'market' || !validSignature(marker.candidate?.signature)) return
    // Preserve the transaction link, but never verify unknown or conflicting formats.
    const known =
      Object.keys(marker).every((key) => ['id', 'started', 'execution', 'candidate'].includes(key)) &&
      Object.keys(marker.candidate).every((key) => ['signature', 'transaction', 'receiptSlot'].includes(key))
    return known ? marker.candidate : { ...marker.candidate, receiptSlot: undefined }
  }
  // Recognize only the original exact-receipt shape. Unknown versions or
  // flattened candidate metadata cannot authorize a signature-only check.
  if (
    validSignature(marker.signature) &&
    (marker.execution === undefined || marker.execution === 'market') &&
    Object.keys(marker).every((key) => ['id', 'started', 'execution', 'signature'].includes(key))
  )
    return marker.signature
}

export function canMatch(candidate: Candidate) {
  const { transaction, receiptSlot } = candidate
  if (!Number.isSafeInteger(receiptSlot) || !receiptSlot || receiptSlot < 0) return false
  if (typeof transaction !== 'string' || transaction.length > 1644) return false
  try {
    const raw = atob(transaction)
    return (
      raw.length >= 165 &&
      raw.length <= 1232 &&
      raw.startsWith('\x01' + '\0'.repeat(64)) &&
      btoa(raw) === transaction
    )
  } catch {
    return false
  }
}

// Exact correspondence with the approved message allows a signature-only
// lookup. Otherwise the server has to compare the landed instructions.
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
  if (!valid) throw Error('Wallet signature differs from the reviewed message.')
}
