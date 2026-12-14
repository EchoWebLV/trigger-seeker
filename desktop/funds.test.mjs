import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountIssue, canClose, currentAccount, maxWithdrawal, shortfall, transferAmount } from './funds.ts'

const now = 1900000000000
const holding = { symbol: 'SOL', netBaseLots: 56, size: 0.56, mark: 60 }
const account = {
  address: 'fixture',
  asOf: now,
  registered: true,
  walletUsd: 10,
  walletSol: 1,
  collateralUsd: 15,
  availableUsd: 10,
  withdrawableUsd: 5.04321,
  withdrawFeeUsd: 0.5,
  positions: [holding],
  openOrders: 0,
}

test('rejects stale, mismatched and malformed accounts instead of treating them as empty', () => {
  const valid = (a) => currentAccount(a, 'fixture', now)
  assert.ok(valid(account))
  for (const fields of [
    { address: 'other' },
    { asOf: now - 20_000 },
    { asOf: now + 5001 },
    { walletUsd: -1 },
    { walletSol: NaN },
    { registered: false },
    { withdrawFeeUsd: Infinity },
    { openOrders: 0.1 },
    { availableUsd: null },
    { positions: [holding, holding] },
    { positions: [{ ...holding, mark: 0 }] },
    { positions: [{ ...holding, netBaseLots: 0.1 }] },
  ])
    assert.equal(valid({ ...account, ...fields }), false)
  assert.equal(valid(null), false)
  assert.ok(
    valid({
      ...account,
      registered: false,
      collateralUsd: 0,
      availableUsd: 0,
      withdrawableUsd: 0,
      positions: [],
    }),
  )
})

test('USDC sizing is exact to the micro unit and accounts for the quoted fee', () => {
  assert.equal(shortfall(10, 0), 10)
  assert.equal(shortfall(10, 3.456789), 6.543211)
  assert.equal(shortfall(10, 10), 0)
  assert.equal(transferAmount('0.000001'), 0.000001)
  assert.equal(transferAmount('4.543210'), 4.54321)
  assert.equal(transferAmount('.2'), 0.2)
  for (const bad of [
    '0',
    ' -1',
    '0.0000001',
    '1e-3',
    '1.2 ',
    '1.0000000',
    'Infinity',
    '',
    '99999999999.999999',
  ])
    assert.equal(transferAmount(bad), 0)
  assert.equal(maxWithdrawal(account), 4.54321)
  const request = { action: 'withdraw', amountUsd: 4.54321 }
  assert.equal(accountIssue(account, request), '')
  assert.ok(accountIssue(account, { ...request, amountUsd: 4.543211 }))
  assert.ok(accountIssue(account, request, { feeUsd: 0.6 }))
  assert.ok(accountIssue(account, { action: 'deposit', amountUsd: 10.000001 }))
  assert.ok(accountIssue({ ...account, walletSol: 0 }, { action: 'deposit', amountUsd: 10 }))
  assert.ok(accountIssue(account, request, { feeLamports: 10, rentLamports: 1e9, feeUsd: 0.5 }))
})

test('close is restricted to the same whole eligible position and recent mark', () => {
  const request = { action: 'close', symbol: 'SOL', netBaseLots: 56, mark: 60 }
  assert.equal(accountIssue(account, request), '')
  for (const fields of [{ netBaseLots: -56 }, { netBaseLots: 1 }, { mark: 65 }, { symbol: 'OTHER' }])
    assert.ok(accountIssue(account, { ...request, ...fields }))
  assert.equal(canClose({ ...holding, symbol: 'OTHER' }), false)
  assert.equal(canClose({ ...holding, size: 0.55 }), false)
  assert.ok(canClose({ ...holding, netBaseLots: -56 }))
})
