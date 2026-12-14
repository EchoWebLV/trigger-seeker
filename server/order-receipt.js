import { createHash, createPublicKey, verify } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import bs58 from 'bs58'
import {
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getSolanaErrorFromTransactionError,
  SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN,
  SOLANA_ERROR__TRANSACTION_ERROR__UNKNOWN,
} from '@solana/kit'
import { program } from './phoenix.js'
import { check } from './social.js'

const computeBudget = 'ComputeBudget111111111111111111111111111111'
const maxLandingSlots = 150
const retention = 30 * 24 * 60 * 60 * 1000
const digest = (address, { transaction, receiptSlot }) =>
  createHash('sha256')
    .update(JSON.stringify([address, transaction, receiptSlot]))
    .digest('hex')

// Keep the wallet-bound packet digest across restarts. A separate digest of
// the instructions detects identical previews with different blockhashes.
export function rememberMarketPreview(store, preview) {
  if (preview.execution !== 'market' || !preview.receiptSlot) return
  const now = Date.now()
  const { address, transaction, receiptSlot } = preview
  const { phoenix } = instructions(packet(transaction), address, 'legacy', false)
  const intent = createHash('sha256').update(JSON.stringify(phoenix)).digest('hex')
  store.exec('DELETE FROM market_previews WHERE until<=?', now)
  store.exec(
    'INSERT INTO market_previews VALUES(?,?,?,?)',
    digest(address, preview),
    intent,
    receiptSlot,
    now + retention,
  )
}

function packet(value) {
  if (typeof value !== 'string' || value.length > 1644) return
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length > 65 && bytes.length <= 1232 && bytes[0] === 1 && bytes.toString('base64') === value)
    return bytes
}

// Resolve instruction indices into ordered addresses and effective roles before
// comparing. Wallets can reorder static keys or recompile to v0. Never infer
// addresses from a lookup table or allow a second signer.
function instructions(bytes, address, version, allowBudget) {
  const message = bytes.subarray(65)
  const compiled = getCompiledTransactionMessageDecoder().decode(message)
  const { header, staticAccounts: keys } = compiled
  check(
    (version === 'legacy' || version === 0) &&
      compiled.version === version &&
      !compiled.addressTableLookups?.length &&
      header.numSignerAccounts === 1 &&
      header.numReadonlySignerAccounts === 0 &&
      keys[0] === address &&
      new Set(keys).size === keys.length &&
      header.numReadonlyNonSignerAccounts < keys.length &&
      message.equals(getCompiledTransactionMessageEncoder().encode(compiled)),
  )
  const used = new Set()
  const budget = new Set()
  const phoenix = []
  const readonly = keys.length - header.numReadonlyNonSignerAccounts
  for (const ix of decompileTransactionMessage(compiled).instructions) {
    used.add(ix.programAddress)
    check(keys.indexOf(ix.programAddress) >= readonly)
    if (ix.programAddress === computeBudget && allowBudget) {
      // Only account-free heap, unit limit, unit price and data size settings.
      const kind = ix.data?.[0]
      check(!ix.accounts?.length && [1, 2, 3, 4].includes(kind) && !budget.has(kind))
      check(ix.data.length === (kind === 3 ? 9 : 5))
      budget.add(kind)
    } else {
      check(ix.programAddress === program && ix.accounts[3].address === address)
      for (const account of ix.accounts) used.add(account.address)
      phoenix.push(ix)
    }
  }
  check(used.size === keys.length && (phoenix.length === 2 || phoenix.length === 3))
  return { phoenix, count: compiled.instructions.length, accounts: keys.length }
}

const validIndex = (value, limit) => {
  const n = typeof value === 'bigint' ? Number(value) : value
  return Number.isSafeInteger(n) && n >= 0 && n < limit
}

// An unknown or malformed RPC error must never release the pending marker.
// A provider can include both err and the older status field.
function outcome({ err, status }, actual) {
  if (status !== undefined) check(isDeepStrictEqual(status, err === null ? { Ok: null } : { Err: err }))
  if (err === null) return 'confirmed'
  if (typeof err !== 'string') {
    check(err && typeof err === 'object' && !Array.isArray(err) && Object.keys(err).length === 1)
    if (Array.isArray(err.InstructionError)) {
      const [i, reason] = err.InstructionError
      check(err.InstructionError.length === 2 && validIndex(i, actual.count))
      if (typeof reason !== 'string')
        check(Object.keys(reason).length === 1 && validIndex(reason.Custom, 2 ** 32))
      else check(reason !== 'Custom')
    } else if (Object.hasOwn(err, 'DuplicateInstruction')) {
      check(validIndex(err.DuplicateInstruction, actual.count))
    } else {
      const entry = err.InsufficientFundsForRent ?? err.ProgramExecutionTemporarilyRestricted
      check(entry && Object.keys(entry).length === 1 && validIndex(entry.account_index, actual.accounts))
    }
  } else
    check(
      !['DuplicateInstruction', 'InsufficientFundsForRent', 'ProgramExecutionTemporarilyRestricted'].includes(
        err,
      ),
    )
  const error = getSolanaErrorFromTransactionError(err)
  check(
    error.context.__code !== SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN &&
      error.context.__code !== SOLANA_ERROR__TRANSACTION_ERROR__UNKNOWN,
  )
  return 'failed'
}

function verifiedState(result, original, address, { signature, receiptSlot }, store, intent) {
  if (result === null) return 'pending'
  try {
    const { transaction, meta, version } = result
    const slot = typeof result.slot === 'bigint' ? Number(result.slot) : result.slot
    check(Number.isSafeInteger(slot) && slot > receiptSlot && slot - receiptSlot <= maxLandingSlots)
    check(Array.isArray(transaction) && transaction.length === 2 && transaction[1] === 'base64')
    const landed = packet(transaction[0])
    check(landed && bs58.encode(landed.subarray(1, 65)) === signature)
    const key = createPublicKey({
      format: 'jwk',
      key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(bs58.decode(address)).toString('base64url') },
    })
    check(verify(null, landed.subarray(65), key, landed.subarray(1, 65)))
    const expected = instructions(original, address, 'legacy', false)
    const actual = instructions(landed, address, version, true)
    check(isDeepStrictEqual(actual.phoenix, expected.phoenix))
    // If more than one live preview fits this landing, the receipt cannot
    // distinguish the attempts. Count only previews issued before landing.
    const { matches } = store.one(
      'SELECT COUNT(*) AS matches FROM market_previews WHERE intent=? AND slot>=? AND slot<?',
      intent,
      slot - maxLandingSlots,
      slot,
    )
    check(matches === 1)
    return outcome(meta, actual)
  } catch {
    return 'unmatched'
  }
}

export async function orderReceipt(store, rpc, address, body) {
  const { signature, receiptSlot, transaction } = body
  const original = packet(transaction)
  check(
    Object.keys(body).length === 3 &&
      typeof signature === 'string' &&
      /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature) &&
      bs58.decode(signature).length === 64 &&
      signature !== '1'.repeat(64) &&
      Number.isSafeInteger(receiptSlot) &&
      receiptSlot > 0 &&
      original &&
      original.subarray(1, 65).every((b) => b === 0),
    'Invalid market receipt.',
  )
  const issued = store.one(
    'SELECT intent FROM market_previews WHERE hash=? AND until>?',
    digest(address, body),
    Date.now(),
  )
  if (!issued) return { state: 'unmatched', signature }
  let result
  try {
    result = await rpc
      .getTransaction(signature, {
        encoding: 'base64',
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 0,
      })
      .send({ abortSignal: AbortSignal.timeout(5500) })
  } catch {
    check(false, 'Could not verify the market receipt. Check your Phoenix account before retrying.', 503)
  }
  return { state: verifiedState(result, original, address, body, store, issued.intent), signature }
}
