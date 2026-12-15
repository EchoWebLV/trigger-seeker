import test from 'node:test'
import assert from 'node:assert/strict'
import { allowedOrigin } from './origin.js'

const railway = 'trigger-production-5dc72541.up.railway.app'
const production = { PUBLIC_ORIGIN: 'https://' + railway, RAILWAY_PUBLIC_DOMAIN: 'pings.trade' }
const pings = { host: 'pings.trade', origin: 'https://pings.trade' }

test('each public site accepts its own browser and rejects the other site', () => {
  const original = { host: railway, origin: production.PUBLIC_ORIGIN }
  assert.equal(allowedOrigin(original, production), true)
  assert.equal(allowedOrigin(original, { PUBLIC_ORIGIN: production.PUBLIC_ORIGIN }), true)
  assert.equal(allowedOrigin(pings, production), true)
  assert.equal(allowedOrigin({ ...pings, origin: original.origin }, production), false)
  assert.equal(allowedOrigin({ ...original, origin: pings.origin }, production), false)
  assert.equal(allowedOrigin({ ...original, host: 'pings.trade:443' }, production), false)
})

test('the custom host requires both exact deployment settings', () => {
  for (const env of [
    {},
    { PUBLIC_ORIGIN: production.PUBLIC_ORIGIN },
    { RAILWAY_PUBLIC_DOMAIN: pings.host },
    { ...production, RAILWAY_PUBLIC_DOMAIN: 'www.pings.trade' },
    { ...production, PUBLIC_ORIGIN: pings.origin },
    { ...production, PUBLIC_ORIGIN: 'https://private.example' },
  ])
    assert.equal(allowedOrigin(pings, env), false)
})

test('only exact HTTPS and Host values match, regardless of forwarded headers', () => {
  for (const origin of [
    '',
    'null',
    'http://pings.trade',
    'https://pings.trade:443',
    'https://pings.trade.example',
  ])
    assert.equal(allowedOrigin({ ...pings, origin }, production), false)
  for (const host of ['pings.trade:443', 'pings.trade.example', 'www.pings.trade', 'localhost', undefined])
    assert.equal(
      allowedOrigin({ host, origin: pings.origin, 'x-forwarded-host': pings.host }, production),
      false,
    )
})

test('native requests, local development and private deployments retain their existing rules', () => {
  for (const host of [pings.host, railway, 'localhost'])
    assert.equal(allowedOrigin({ host }, production), true)
  const host = 'localhost:8787'
  assert.equal(allowedOrigin({ host, origin: 'http://' + host }, {}), true)
  assert.equal(allowedOrigin({ host, origin: 'https://' + host }, {}), true)
  assert.equal(allowedOrigin({ host, origin: 'http://localhost:3000' }, {}), false)
  const env = { PUBLIC_ORIGIN: 'https://private.example', RAILWAY_PUBLIC_DOMAIN: pings.host }
  assert.equal(allowedOrigin({ host: 'private.example', origin: env.PUBLIC_ORIGIN }, env), true)
  assert.equal(allowedOrigin({ host: 'private.example', origin: pings.origin }, env), false)
})
