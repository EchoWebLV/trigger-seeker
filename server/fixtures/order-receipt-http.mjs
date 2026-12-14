import assert from 'node:assert/strict'
import { Socket } from 'node:net'
import { Readable } from 'node:stream'
import { mock } from 'node:test'
import * as kit from '@solana/kit'
import bs58 from 'bs58'
import * as markets from '../markets.js'
import * as social from '../social.js'
import * as phoenix from '../phoenix.js'
import samples from '../../seeker/app/src/test/resources/market-wire.json' with { type: 'json' }

// Run the real request handler without listening, starting background jobs,
// reading a local wallet database, or allowing network connections.
Socket.prototype.connect = () => assert.fail('Unexpected network request')
process.env.TRIGGER_DATA = import.meta.dirname
const store = new social.Social(':memory:')
const { preview, request } = samples[0]
const review = { ...preview, receiptSlot: 1002, exposure: { ...preview.exposure, asOf: Date.now() } }
const signature = bs58.encode(Buffer.alloc(64, 7))
const calls = []
const rpc = kit.createSolanaRpcFromTransport(async ({ payload }) => {
  calls.push(payload)
  return { id: payload.id, jsonrpc: payload.jsonrpc, result: null }
})
let handle
mock.module('node:http', {
  namedExports: {
    createServer(handler) {
      handle = handler
      return { listen() {} }
    },
  },
})
mock.module('@solana/kit', { namedExports: { ...kit, createSolanaRpc: () => rpc } })
mock.module('../markets.js', { namedExports: { ...markets, createFeed: () => ({ client: {} }) } })
mock.module('../social.js', {
  namedExports: {
    ...social,
    Social: function () {
      return store
    },
  },
})
mock.module('../phoenix.js', { namedExports: { ...phoenix, preview: async () => review } })
await import('../index.js')

async function call(path, body, token, method = 'POST') {
  const request = Readable.from([Buffer.from(JSON.stringify(body))])
  Object.assign(request, {
    method,
    url: '/api/' + path,
    headers: {
      host: 'localhost',
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    socket: { remoteAddress: '127.0.0.1' },
  })
  const headers = {}
  const response = {
    setHeader(key, value) {
      headers[key] = value
    },
    writeHead(status) {
      this.status = status
      return this
    },
    end(data) {
      this.body = JSON.parse(data)
    },
  }
  await handle(request, response)
  assert.equal(headers['Cache-Control'], 'no-store')
  return response
}

const route = 'phoenix-order-receipt'
const { token } = store.issue(preview.address)
const otherSession = store.issue(preview.address).token
const otherWallet = store.issue(bs58.encode(Buffer.alloc(32, 3))).token
assert.equal((await call(route, {})).status, 401)
assert.equal((await call(route, {}, store.issue().token)).status, 403)
assert.equal((await call(route + '?address=x', {}, token)).status, 400)
assert.equal((await call(route, {}, token, 'GET')).status, 404)
const issued = await call('preview', request, token)
assert.equal(issued.status, 200)
const { transaction, receiptSlot } = issued.body
assert.equal(receiptSlot, review.receiptSlot)
const candidate = { signature, transaction, receiptSlot }
assert.deepEqual((await call(route, candidate, otherWallet)).body, { signature, state: 'unmatched' })
assert.equal(calls.length, 0)
for (let i = 0; i < 36; i++) {
  const response = await call(route, candidate, i % 2 ? token : otherSession)
  assert.equal(response.status, 200)
  assert.deepEqual(response.body, { signature, state: 'pending' })
}
assert.equal((await call(route, candidate, token)).status, 429)
assert.equal((await call(route, candidate, otherWallet)).status, 200)
assert.equal(calls.length, 36)
assert.ok(calls.every(({ method, params }) => method === 'getTransaction' && params[0] === signature))
assert.equal(store.one('SELECT COUNT(*) AS n FROM position').n, 0)
assert.equal(store.one('SELECT COUNT(*) AS n FROM posts').n, 0)
store.db.close()
