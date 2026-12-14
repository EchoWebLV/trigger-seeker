import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import bs58 from 'bs58'
import {
  createSolanaRpcFromTransport,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
} from '@solana/kit'
import samples from '../seeker/app/src/test/resources/market-wire.json' with { type: 'json' }
import { Social } from './social.js'
import { createFunds } from './funds.js'
import { rememberMarketPreview } from './order-receipt.js'

const budget = 'ComputeBudget111111111111111111111111111111'
const decode = (wire) =>
  getCompiledTransactionMessageDecoder().decode(Buffer.from(wire, 'base64').subarray(65))
const encode = (msg) => Buffer.from(getCompiledTransactionMessageEncoder().encode(msg))
const packet = (signature, message) => Buffer.concat([Buffer.of(1), signature, message]).toString('base64')
const wallet = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { privateKey, address: bs58.encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)) }
}
function addBudget(msg) {
  const index = msg.staticAccounts.push(budget) - 1
  msg.header.numReadonlyNonSignerAccounts++
  msg.instructions.unshift(
    { programAddressIndex: index, data: Uint8Array.of(2, 0, 0x35, 0x0c, 0) },
    { programAddressIndex: index, data: Uint8Array.of(3, 10, 0, 0, 0, 0, 0, 0, 0) },
  )
}

// Only sign offline fixtures. The throwaway payer deliberately does not own
// the fixture PDAs, both blockhashes are synthetic and no network exists.
function setup(t, sample = samples[0]) {
  const payer = wallet()
  const store = new Social(':memory:')
  t.after(() => store.db.close())
  const { token } = store.issue(payer.address)
  const msg = decode(sample.preview.transaction)
  msg.staticAccounts[0] = payer.address
  msg.lifetimeToken = bs58.encode(Buffer.alloc(32, 1))
  const transaction = packet(Buffer.alloc(64), encode(msg))
  const receiptSlot = 1234
  const preview = { ...sample.preview, transaction, receiptSlot, address: payer.address }
  rememberMarketPreview(store, preview)
  const calls = []
  const answer = { result: null }
  const rpc = createSolanaRpcFromTransport(async ({ payload }) => {
    calls.push(payload)
    answer.duringRead?.()
    return { id: payload.id, jsonrpc: payload.jsonrpc, result: answer.result }
  })
  const funds = createFunds({ rpc, store })
  const read = (body, session = token) => funds('phoenix-order-receipt', session, body)
  function land(change = () => {}, signer = payer) {
    const actual = decode(transaction)
    actual.lifetimeToken = bs58.encode(Buffer.alloc(32, 2))
    change(actual)
    const message = encode(actual)
    const signature = sign(null, message, signer.privateKey)
    answer.result = {
      slot: receiptSlot + 1,
      meta: { err: null },
      version: actual.version,
      transaction: [packet(signature, message), 'base64'],
    }
    return { signature: bs58.encode(signature), transaction, receiptSlot }
  }
  return { read, land, answer, calls, store, payer, token, preview }
}

test('reconciles an issued market preview after wallet changes to blockhash or compute budget', async (t) => {
  for (const sample of samples) {
    const { read, land, answer, calls } = setup(t, sample)
    for (const change of [
      undefined,
      addBudget,
      (msg) => {
        msg.version = 0
        addBudget(msg)
      },
    ]) {
      const body = land(change)
      const { signature } = body
      const landed = answer.result
      answer.result = null
      assert.deepEqual(await read(body), { signature, state: 'pending' })
      assert.equal(calls.at(-1).method, 'getTransaction')
      assert.deepEqual(calls.at(-1).params, [
        signature,
        { encoding: 'base64', commitment: 'confirmed', maxSupportedTransactionVersion: 0 },
      ])
      answer.result = landed
      answer.result.meta.status = { Ok: null }
      assert.deepEqual(await read(body), { signature, state: 'confirmed' })
      // Phoenix OrderIocMinimumNotMet on the entry, just before the exit instruction.
      const entry = decode(landed.transaction[0]).instructions.length - 2
      answer.result.meta.err = { InstructionError: [entry, { Custom: 24578 }] }
      answer.result.meta.status = { Err: answer.result.meta.err }
      assert.deepEqual(await read(body), { signature, state: 'failed' })
    }
    assert.ok(calls.every(({ method }) => method === 'getTransaction'))
  }
})

test('an altered entry, exit, account, permission, or extra instruction cannot prove any outcome', async (t) => {
  const { read, land, answer } = setup(t)
  for (const change of [
    (m) => (m.instructions.at(-2).data[9] ^= 1), // side
    (m) => (m.instructions.at(-2).data[19] ^= 1), // amount
    (m) => (m.instructions.at(-2).data[28] ^= 1), // required fill
    (m) => (m.instructions.at(-2).data[11] ^= 1), // cap
    (m) => (m.instructions.at(-1).data[16] ^= 1), // exit price
    (m) => (m.instructions.at(-1).data[53] ^= 1), // exit size
    (m) => (m.instructions.at(-2).accountIndices[8] = 0),
    (m) => (m.staticAccounts[3] = wallet().address),
    (m) => m.header.numReadonlyNonSignerAccounts--,
    (m) => m.header.numSignerAccounts++,
    (m) => {
      m.version = 0
      m.addressTableLookups = [
        { lookupTableAddress: wallet().address, readonlyIndexes: [1], writableIndexes: [] },
      ]
    },
    (m) => m.instructions.shift(),
    (m) => m.instructions.pop(),
    (m) => m.instructions.reverse(),
    (m) => m.instructions.push(m.instructions[1]),
    (m) => m.instructions.push({ programAddressIndex: 11, data: Uint8Array.of(1) }),
    (m) => {
      addBudget(m)
      m.instructions[0].accountIndices = [0]
    },
    (m) => {
      addBudget(m)
      m.instructions[0].data[0] = 99
    },
    (m) => {
      addBudget(m)
      m.instructions[0].data = Uint8Array.of(2)
    },
    (m) => {
      addBudget(m)
      m.instructions.push(m.instructions[0])
    },
    (m) => {
      addBudget(m)
      m.staticAccounts[m.staticAccounts.length - 1] = wallet().address
    },
    (m) => m.staticAccounts.push(wallet().address),
  ]) {
    const body = land(change)
    const uncertain = { signature: body.signature, state: 'unmatched' }
    assert.deepEqual(await read(body), uncertain, String(change))
    answer.result.meta.err = { InstructionError: [0, 'InvalidArgument'] }
    assert.deepEqual(await read(body), uncertain, String(change))
  }
})

test('rejects a foreign authority, invalid Ed25519 signature or another transaction from RPC', async (t) => {
  const { read, land, answer } = setup(t)
  const other = wallet()
  const foreign = land((msg) => (msg.staticAccounts[0] = other.address), other)
  assert.equal((await read(foreign)).state, 'unmatched')
  const bad = land(undefined, other)
  assert.equal((await read(bad)).state, 'unmatched')
  const body = land()
  land(addBudget)
  assert.equal((await read(body)).state, 'unmatched')
  answer.result.transaction[0] = body.transaction
  assert.equal((await read(body)).state, 'unmatched')
})

test('requires a valid, narrowly timed confirmed record and never returns RPC diagnostics', async (t) => {
  const { read, land, answer } = setup(t)
  const body = land()
  for (const delta of [-1, 0, 1, 150, 151]) {
    answer.result.slot = body.receiptSlot + delta
    assert.equal((await read(body)).state, delta === 1 || delta === 150 ? 'confirmed' : 'unmatched')
  }
  const [wire] = answer.result.transaction
  for (const invalid of [
    { slot: String(body.receiptSlot + 1) },
    { meta: null },
    { meta: {} },
    { meta: { err: false } },
    { meta: { err: { InstructionError: [99, 'InvalidArgument'] } } },
    { meta: { err: { InstructionError: [1, { Custom: 'invalid' }] } } },
    { meta: { err: null, status: { Err: { InstructionError: [0, 'InvalidArgument'] } } } },
    { meta: { err: 'AccountNotFound', status: { Ok: null } } },
    { meta: { err: { private: 'details' } } },
    { transaction: [wire + ' ', 'base64'] },
    { transaction: [wire, 'json'] },
    { transaction: [wire.slice(0, -8), 'base64'] },
    { transaction: [wire + 'AAAA', 'base64'] },
    { transaction: null },
  ]) {
    land()
    Object.assign(answer.result, invalid)
    assert.deepEqual(await read(body), { signature: body.signature, state: 'unmatched' })
  }
  answer.duringRead = () => {
    throw Error('private upstream details')
  }
  await assert.rejects(read(body), (e) => e.status === 503 && !e.message.includes('private'))
})

test('requires the original wallet, packet and simulation slot, and rechecks authorization after lookup', async (t) => {
  const { read, land, store, token, payer, answer, calls } = setup(t)
  const body = land()
  await assert.rejects(read(body, 'expired'), { status: 401 })
  await assert.rejects(read(body, store.issue().token), { status: 403 })
  assert.equal((await read(body, store.issue(wallet().address).token)).state, 'unmatched')
  assert.equal((await read({ ...body, receiptSlot: body.receiptSlot - 1 })).state, 'unmatched')
  const forged = decode(body.transaction)
  forged.lifetimeToken = bs58.encode(Buffer.alloc(32, 3))
  assert.equal(
    (await read({ ...body, transaction: packet(Buffer.alloc(64), encode(forged)) })).state,
    'unmatched',
  )
  for (const patch of [
    { signature: 'bad' },
    { signature: '1'.repeat(64) },
    { signature: '1'.repeat(65) },
    { receiptSlot: 0 },
    { receiptSlot: 1.5 },
    { receiptSlot: '1234' },
    { receiptSlot: undefined },
    { transaction: null },
    { transaction: body.transaction + ' ' },
    { transaction: 'A'.repeat(1645) },
    { address: payer.address },
  ])
    await assert.rejects(read({ ...body, ...patch }), { status: 400 })
  assert.equal(calls.length, 0)
  assert.equal((await read(body, store.issue(payer.address).token)).state, 'confirmed')
  answer.duringRead = () => store.logout(token)
  await assert.rejects(read(body), { status: 401 })
})

test('an expired preview leaves the receipt unresolved even with a fresh session', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { read, land, store, payer, calls } = setup(t)
  const body = land()
  t.mock.timers.tick(30 * 24 * 60 * 60 * 1000)
  assert.equal((await read(body, store.issue(payer.address).token)).state, 'unmatched')
  assert.equal(calls.length, 0)
})

test('reordered static keys resolve to the original accounts and permissions', async (t) => {
  const { read, land } = setup(t)
  const body = land((msg) => {
    const keys = msg.staticAccounts
    const swap = (i) => (i === 1 ? 2 : i === 2 ? 1 : i)
    msg.staticAccounts = keys.map((_, i) => keys[swap(i)])
    for (const ix of msg.instructions) ix.accountIndices = ix.accountIndices.map(swap)
  })
  assert.equal((await read(body)).state, 'confirmed')
})

test('two overlapping identical reviews cannot claim one receipt', async (t) => {
  const { read, land, store, preview, answer } = setup(t)
  const body = land(addBudget)
  const other = decode(preview.transaction)
  other.lifetimeToken = bs58.encode(Buffer.alloc(32, 3))
  const transaction = packet(Buffer.alloc(64), encode(other))
  const receiptSlot = body.receiptSlot + 4
  rememberMarketPreview(store, { ...preview, receiptSlot, transaction })
  // A second preview issued after landing cannot make this check ambiguous.
  assert.equal((await read(body)).state, 'confirmed')
  answer.result.slot = receiptSlot + 1
  assert.equal((await read(body)).state, 'unmatched')
  assert.equal((await read({ ...body, receiptSlot, transaction })).state, 'unmatched')
  answer.result.slot = body.receiptSlot + 151
  assert.equal((await read({ ...body, receiptSlot, transaction })).state, 'confirmed')
})

test('distinct order terms stay independent and repeated identical packets stay ambiguous', async (t) => {
  const { read, land, store, preview } = setup(t)
  const body = land()
  const changed = decode(preview.transaction)
  changed.instructions.at(-2).data[11] ^= 1
  rememberMarketPreview(store, { ...preview, transaction: packet(Buffer.alloc(64), encode(changed)) })
  assert.equal((await read(body)).state, 'confirmed')
  rememberMarketPreview(store, preview)
  assert.equal((await read(body)).state, 'unmatched')
})

test('the private HTTP receipt route authenticates and rate limits by wallet', () => {
  // Isolate the server entry point and module mocks from all other tests.
  const fixture = fileURLToPath(new URL('./fixtures/order-receipt-http.mjs', import.meta.url))
  execFileSync(process.execPath, ['--experimental-test-module-mocks', fixture], {
    env: {},
    stdio: 'pipe',
    timeout: 15000,
  })
})
