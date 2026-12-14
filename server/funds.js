import { createHash, createPublicKey, verify } from 'node:crypto'
import bs58 from 'bs58'
import {
  Side,
  MarginType,
  priceUsdToTicksWithMarketParams,
  ticksToUsdWithMarketParams,
  usdToQuoteLots,
  quoteLotsToUsd,
  USDC_MINT_ADDRESS,
} from '@ellipsis-labs/rise'
import {
  AccountRole,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  isAddress,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'
import { checkedFunds, checkedRegistrationSignature } from '../desktop/fundsWire.js'
import pins from '../desktop/phoenix-markets.json' with { type: 'json' }
import { phoenixMint, readPhoenixAccount, walletToken } from './funds-account.js'
import { tradingSession } from './sessions.js'
import { check, validSymbol } from './social.js'
import { orderReceipt } from './order-receipt.js'

const onboarder = 'EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z'
const sendUrl = 'https://perp-api.phoenix.trade/v1/exchange/send-register-ixs'
const unavailable = 'Phoenix could not verify this review. Refresh your account and try again.'
const uncertain = 'Registration status is unknown. Check your wallet and Phoenix account before retrying.'
const changed = 'Your position or price changed. Refresh your Phoenix account and review it again.'
const digest = (token) => createHash('sha256').update(token).digest('hex')
const exact = (obj, ...keys) =>
  Object.keys(obj).length === keys.length && keys.every((k) => Object.hasOwn(obj, k))
const rpcCall = (call) => call.send({ abortSignal: AbortSignal.timeout(5500) })

// Upstream errors can include the wallet, sensitive RPC URL or signed bytes.
async function provider(fn, message = unavailable) {
  try {
    return await fn()
  } catch {
    check(false, message, 503)
  }
}

function validate(request) {
  const { action, amountUsd, symbol, netBaseLots, mark } = request
  if (action === 'register') return check(exact(request, 'action'))
  if (action === 'close') {
    validSymbol(symbol)
    check(
      exact(request, 'action', 'symbol', 'netBaseLots', 'mark') &&
        Object.hasOwn(pins, symbol) &&
        Number.isSafeInteger(netBaseLots) &&
        netBaseLots !== 0 &&
        Number.isFinite(mark) &&
        mark > 0,
      'Choose a current position to close.',
    )
    return
  }
  check((action === 'deposit' || action === 'withdraw') && exact(request, 'action', 'amountUsd'))
  check(
    Number.isFinite(amountUsd) &&
      amountUsd > 0 &&
      Number.isSafeInteger(Math.round(amountUsd * 1e6)) &&
      quoteLotsToUsd(usdToQuoteLots(amountUsd)) === amountUsd &&
      BigInt(Math.round(amountUsd * 1e6)) === usdToQuoteLots(amountUsd),
    'Enter a positive USDC amount with up to six decimal places.',
  )
}

function registrationMatches(data, { account, traderPda, missing }) {
  return (
    data.traderPda === traderPda &&
    data.traderOnboarder === onboarder &&
    data.txFeePayer === account.address &&
    data.maxPositions === 128 &&
    data.includeRegisterTrader === missing
  )
}

async function registerInstructions(client, state) {
  const address = state.account.address
  const built = await client.api
    .exchange()
    .buildRegisterIxs({ traderAuthority: address, txFeePayer: address, maxPositions: 128 })
  check(registrationMatches(built, state) && built.instructions.length === (state.missing ? 2 : 1))
  return built.instructions.map((ix) => ({
    programAddress: ix.programId,
    data: Uint8Array.from(ix.data),
    accounts: ix.keys.map(({ pubkey, isSigner, isWritable }) => ({
      address: pubkey,
      role: isSigner
        ? isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
  }))
}

function fresh(at) {
  return Number.isSafeInteger(at) && at > 0 && Date.now() - at < 20_000 && at <= Date.now() + 5000
}

async function closeOrder(client, account, request) {
  const { symbol, netBaseLots, mark } = request
  const position = account.positions.find((p) => p.symbol === symbol)
  check(position?.netBaseLots === netBaseLots && Math.abs(position.mark / mark - 1) <= 0.0025, changed, 409)
  const [market, stats] = await provider(() =>
    Promise.all([client.api.markets().getMarket(symbol), client.api.markets().getLatestMarketStats(symbol)]),
  )
  const spec = pins[symbol]
  check(
    market?.symbol === symbol &&
      Object.entries(spec).every(([k, v]) => market[k] === v) &&
      market.isolatedOnly === false &&
      market.marketStatus === 'active' &&
      tradingSession(symbol, market).liveEnabled &&
      Number.isFinite(market.takerFee) &&
      market.takerFee >= 0,
    'This market is unavailable for a cross-margin close.',
    503,
  )
  const asOf = Number(stats?.timestamp_ms)
  check(
    stats?.symbol === symbol && fresh(asOf) && Number.isFinite(stats.mark_price) && stats.mark_price > 0,
    'Waiting for a fresh Phoenix mark.',
    503,
  )
  check(Math.abs(stats.mark_price / mark - 1) <= 0.0025, changed, 409)
  const sell = netBaseLots > 0
  // The account mark is an exact tick. Do both percentage and directional
  // rounding in integers, even on markets with negative base lot decimals.
  const markTicks = priceUsdToTicksWithMarketParams(mark, spec, 'nearest')
  check(ticksToUsdWithMarketParams(markTicks, spec) === mark, changed, 409)
  const limit = sell ? (markTicks * 99n + 99n) / 100n : (markTicks * 101n) / 100n
  check(limit > 0n && Number.isSafeInteger(Number(limit)), changed, 409)
  const lots = BigInt(Math.abs(netBaseLots))
  const flow = await provider(() =>
    client.ixs.buildPlaceMarketOrderFlow({
      authority: account.address,
      symbol,
      side: sell ? Side.Ask : Side.Bid,
      marginType: MarginType.Cross,
      numBaseLots: lots,
      minBaseLotsToFill: lots,
      priceInTicksLimit: limit,
      isReduceOnly: true,
      subaccountIndex: 0,
      pdaIndex: 0,
    }),
  )
  return {
    instructions: flow.instructions,
    asOf,
    quote: {
      limitTicks: Number(limit),
      limit: ticksToUsdWithMarketParams(limit, spec),
      feeUsd: position.size * mark * market.takerFee,
    },
  }
}

async function build(client, state, request) {
  const { account } = state
  const { action, amountUsd } = request
  const authority = account.address
  check(account.walletSol > 0, 'Add SOL to your wallet for network fees and account rent.', 422)
  if (action === 'register') {
    check(!account.registered, 'Your Phoenix account is already set up. Refresh your account.', 409)
    return { instructions: await provider(() => registerInstructions(client, state)) }
  }
  check(account.registered, 'Set up your Phoenix account first.', 409)
  if (action === 'close') return closeOrder(client, account, request)
  const amount = usdToQuoteLots(amountUsd)
  if (action === 'deposit') {
    check(amount <= state.cash, 'Your wallet has insufficient USDC for this deposit.', 422)
    return provider(() => client.ixs.buildDepositIxs({ authority, amount }))
  }
  check(
    !state.wrapped || (state.wrapped.amount < amount && !state.wrapped.delegateOption),
    'Resolve existing Phoenix token balances or approvals in your wallet before withdrawing.',
    409,
  )
  const feeUsd = account.withdrawFeeUsd
  check(
    amount + usdToQuoteLots(feeUsd) <= usdToQuoteLots(account.withdrawableUsd),
    'Reduce this withdrawal to leave room for the Phoenix fee.',
    422,
  )
  check(
    !state.queued,
    'Phoenix withdrawals are queued. Check back before withdrawing USDC to your wallet.',
    409,
  )
  const { instructions } = await provider(() =>
    client.ixs.buildWithdrawIxs({ authority, amount, withFee: true }),
  )
  return { instructions, quote: { feeUsd } }
}

// Each path debits or credits the exact USDC amount, leaves wrapped tokens
// alone and consumes the entire one-time Ember approval on withdrawal.
function checkTransfer(value, state, request) {
  const { address } = state.account
  const cash = walletToken(value.accounts[0], address, USDC_MINT_ADDRESS)
  const wrapped = walletToken(value.accounts[1], address, phoenixMint)
  const amount = usdToQuoteLots(request.amountUsd)
  const withdraw = request.action === 'withdraw'
  check(cash.amount === state.cash + (withdraw ? amount : -amount))
  check(wrapped.amount === (state.wrapped?.amount ?? 0n))
  if (withdraw) check(wrapped.delegateOption === 0 && wrapped.delegatedAmount === 0n)
}

async function preview(client, rpc, state, request) {
  const { account, slot } = state
  const { instructions, asOf = account.asOf, quote } = await build(client, state, request)
  const { result, raw } = await provider(async () => {
    const block = await rpcCall(rpc.getLatestBlockhash({ commitment: 'confirmed', minContextSlot: slot }))
    check(block.context.slot >= slot)
    const unsigned = compileTransaction(
      pipe(
        createTransactionMessage({ version: 'legacy' }),
        (m) => setTransactionMessageFeePayer(account.address, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(block.value, m),
        (m) => appendTransactionMessageInstructions(instructions, m),
      ),
    )
    const result = {
      ...request,
      address: account.address,
      expires: Math.min(account.asOf, asOf) + (request.action === 'close' ? 20_000 : 40_000),
      transaction: getBase64EncodedWireTransaction(unsigned),
      feeLamports: 0,
      rentLamports: 0,
      feeUsd: 0,
      ...quote,
    }
    const raw = await checkedFunds(result, request, account.address)
    return { result, raw }
  })
  const transfer = request.action === 'deposit' || request.action === 'withdraw'
  const { value, context } = await provider(() =>
    rpcCall(
      rpc.simulateTransaction(result.transaction, {
        encoding: 'base64',
        commitment: 'confirmed',
        sigVerify: false,
        ...(transfer ? { accounts: { addresses: [state.usdcAta, state.phAta], encoding: 'base64' } } : {}),
        minContextSlot: slot,
      }),
    ),
  )
  check(
    value?.err === null,
    request.action === 'close'
      ? 'No close order sent. Phoenix could not verify a full close within the price limit. Refresh your position and check SOL for fees.'
      : 'No transaction sent. Check your USDC and Phoenix balances, account status and SOL for fees and rent.',
    422,
  )
  await provider(async () => {
    const { preBalances: pre, postBalances: post, fee } = value
    check(
      context.slot >= slot &&
        typeof fee === 'bigint' &&
        fee >= 0n &&
        typeof pre[0] === 'bigint' &&
        typeof post[0] === 'bigint' &&
        post[0] >= 0n,
    )
    result.feeLamports = Number(fee)
    result.rentLamports = Number(pre[0] - post[0] - fee)
    check(
      Number.isSafeInteger(result.feeLamports + result.rentLamports) &&
        (result.feeLamports + result.rentLamports) / 1e9 <= account.walletSol,
    )
    if (request.action === 'register') check(pre[1] === post[1] && typeof pre[1] === 'bigint')
    else if (request.action === 'close') check(result.rentLamports === 0)
    else checkTransfer(value, state, request)
    await checkedFunds(result, request, account.address)
    check(fresh(account.asOf) && fresh(asOf))
  })
  return { result, raw }
}

async function receipt(rpc, signature) {
  check(
    typeof signature === 'string' &&
      /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature) &&
      bs58.decode(signature).length === 64,
    'Invalid Solana signature.',
  )
  return provider(async () => {
    const { value } = await rpcCall(rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }))
    check(Array.isArray(value) && value.length === 1)
    const status = value[0]
    if (status === null || status.confirmationStatus === 'processed') return { state: 'pending' }
    check(['confirmed', 'finalized'].includes(status.confirmationStatus) && Object.hasOwn(status, 'err'))
    return { state: status.err === null ? 'confirmed' : 'failed' }
  }, 'Could not verify the transaction status. Check your wallet before retrying.')
}

function verifyRegistration(body, issued) {
  check(
    exact(body, 'transaction') && typeof body.transaction === 'string' && body.transaction.length <= 1644,
    'Invalid registration.',
  )
  const signed = Buffer.from(body.transaction, 'base64')
  check(signed.toString('base64') === body.transaction, 'Invalid registration.')
  try {
    checkedRegistrationSignature(issued.raw, signed)
  } catch {
    check(false, 'Registration does not match your review.', 409)
  }
  const key = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(bs58.decode(issued.account.address)).toString('base64url'),
    },
  })
  // Two legacy signatures. Only the payer may have signed the reviewed message.
  const signature = signed.subarray(1, 65)
  check(verify(null, signed.subarray(129), key, signature), 'Invalid wallet signature.', 403)
  return bs58.encode(signature)
}

export function createFunds({ client, rpc, store, request = fetch }) {
  const registrations = new Map()
  function remember(address, data) {
    registrations.set(address, data)
    setTimeout(
      () => {
        if (registrations.get(address) === data) registrations.delete(address)
      },
      Math.max(1, data.expires - Date.now()),
    ).unref()
  }
  return async function funds(route, token, body) {
    const user = store.session(token)
    check(user, 'Reconnect to Trigger', 401)
    const { address } = user
    check(typeof address === 'string' && isAddress(address), 'Sign in with a Solana wallet first.', 403)
    function authorize() {
      const current = store.session(token)
      check(current?.id === user.id && current.address === address, 'Please sign in again.', 401)
    }
    if (route === 'phoenix-register') {
      const issued = registrations.get(address)
      check(
        issued?.session === digest(token) && issued.expires > Date.now(),
        'No current registration review for this session.',
        409,
      )
      const signature = verifyRegistration(body, issued)
      authorize()
      check(issued.expires > Date.now(), 'Registration review expired.', 409)
      // Consume before the first await. Even a timeout can mean submission.
      remember(address, { sent: true, expires: Date.now() + 120_000 })
      const result = await provider(async () => {
        const response = await request(sendUrl, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transaction: body.transaction,
            traderAuthority: address,
            txFeePayer: address,
            maxPositions: 128,
            traderPdaIndex: 0,
            traderSubaccountIndex: 0,
          }),
        })
        check(response.ok)
        const sent = await response.json()
        check(registrationMatches(sent, issued) && sent.signature === signature)
        return { signature }
      }, uncertain)
      authorize()
      return result
    }
    if (route === 'phoenix-receipt' || route === 'phoenix-order-receipt') {
      const result =
        route === 'phoenix-receipt' ? await receipt(rpc, body) : await orderReceipt(store, rpc, address, body)
      authorize()
      return result
    }
    check(['phoenix-account', 'phoenix-intent'].includes(route), 'Unknown route', 404)
    if (route === 'phoenix-intent') validate(body)
    const state = await readPhoenixAccount(client, address, rpc)
    authorize()
    if (route === 'phoenix-account') return state.account
    const { result, raw } = await preview(client, rpc, state, body)
    authorize()
    if (body.action === 'register') {
      const previous = registrations.get(address)
      check(!previous?.sent || previous.expires <= Date.now(), uncertain, 409)
      remember(address, {
        session: digest(token),
        account: { address },
        traderPda: state.traderPda,
        missing: state.missing,
        raw,
        expires: result.expires,
      })
    }
    return result
  }
}
