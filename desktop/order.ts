import { marketPrices, priceTicks } from './risk.ts'
import { sha256 } from '@noble/hashes/sha2.js'
import assetIds from './phoenix-asset-ids.json' with { type: 'json' }
import {
  address,
  getAddressEncoder,
  getAddressDecoder,
  isOffCurveAddress,
  getTransactionDecoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
} from '@solana/kit'
import type { Preview, Side } from './model'
import markets from './phoenix-markets.json' with { type: 'json' }
import referenceMarkets from './rwa-markets.json' with { type: 'json' }

export type Request = {
  execution?: 'market'
  riskUsd?: number
  address: string
  symbol: string
  side: Side
  usd: number
  entry: number
  target: number
  stop: number
}
const program = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih'
const check = (condition: boolean) => {
  if (!condition) throw Error('The Phoenix order does not match your review. No wallet request sent.')
}

function expectedOrder(p: Preview) {
  const long = p.side === 'Long'
  const bytes = new Uint8Array(95)
  bytes.set([0x5f, 0x2d, 0x44, 0xa8, 0xe8, 0xda, 0xd2, 0x5c, 1, long ? 0 : 1])
  const view = new DataView(bytes.buffer)
  const write = (offset: number, n: bigint) => {
    check(n > 0n && n <= 0xffffffffffffffffn)
    view.setBigUint64(offset, n, true)
  }
  write(10, BigInt(p.entryTicks))
  write(18, BigInt(p.baseLots))
  bytes[26] = 1
  const stop = BigInt(p.stopTicks),
    target = BigInt(p.targetTicks)
  const slip = (stop + 99n) / 100n
  for (let i = 0; i < 2; i++) {
    const limit = (i === 0) === long,
      offset = 55 + i * 20
    bytes.set([1, i, long ? 1 : 0, limit ? 1 : 0], offset)
    write(offset + 4, limit ? target : stop)
    write(offset + 12, limit ? target : long ? stop - slip : stop + slip)
  }
  return bytes
}

// Market orders are one atomic packet, optionally creating the conditional
// account first. Reconstruct the complete instruction list and PDAs locally.
// The wallet handoff re-runs this synchronously after the last quote check.
const addressBytes = getAddressEncoder()
const addressText = getAddressDecoder()
const text = (s: string) => new TextEncoder().encode(s)
function derive(...seeds: Uint8Array[]) {
  for (let bump = 255; bump >= 0; --bump) {
    const hash = sha256.create()
    for (const seed of seeds) hash.update(seed)
    hash.update(Uint8Array.of(bump))
    hash.update(Uint8Array.from(addressBytes.encode(address(program))))
    const result = addressText.decode(hash.update(text('ProgramDerivedAddress')).digest())
    if (isOffCurveAddress(result)) return result
  }
  throw Error('Cannot verify Phoenix accounts.')
}

// The cap is rounded inward. The minimum base fill equals the full size.
// No resting remainder, automatic cancels, transfers or other instructions.
function verifyMarket(
  p: Preview,
  asked: Request,
  msg: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>['decode']>,
  now: number,
) {
  if (msg.version !== 'legacy') throw Error('Unsupported transaction version')
  const long = p.side === 'Long'
  const pin = markets[p.symbol as keyof typeof markets]
  const { tickSize, baseLotsDecimals, marketPubkey } = pin
  const tick = tickSize * 10 ** (baseLotsDecimals - 6)
  const reference = Number(p.entryTicks)
  const cap = reference + (long ? 1 : -1) * Math.floor((reference * 3) / 1000)
  const lots = Number(p.baseLots)
  const bounds = marketPrices(p.symbol, p.side, asked.entry)
  const assetId = assetIds[p.symbol as keyof typeof assetIds]
  const exposure = p.exposure
  check(
    asked.riskUsd === undefined &&
      Number.isFinite(asked.usd) &&
      asked.usd >= 1 &&
      asked.usd <= 100000 &&
      Math.round(asked.usd * 100) / 100 === asked.usd &&
      [asked.entry, asked.stop, asked.target].every((n) => Number.isFinite(n) && n > 0) &&
      Number.isSafeInteger(assetId) &&
      Number.isSafeInteger(cap) &&
      typeof p.createsAccount === 'boolean' &&
      Number.isSafeInteger(p.expires) &&
      [p.baseLots, p.entryTicks, p.targetTicks, p.stopTicks].every((n) => typeof n === 'string') &&
      p.limitTicks === String(cap) &&
      typeof p.limit === 'number' &&
      Math.abs(p.limit / tick - cap) < 1e-6 &&
      (long
        ? p.stop < p.entry && p.entry <= p.limit && p.limit < p.target
        : p.target < p.limit && p.limit <= p.entry && p.entry < p.stop) &&
      bounds?.entry === p.entry &&
      bounds.limit === p.limit &&
      (BigInt(Math.round(asked.usd * 100)) * 10000n) / (BigInt(reference) * BigInt(tickSize)) ===
        BigInt(lots) &&
      priceTicks(asked.stop, pin, 'nearest') === BigInt(p.stopTicks) &&
      priceTicks(asked.target, pin, 'nearest') === BigInt(p.targetTicks) &&
      !!exposure &&
      exposure.symbol === p.symbol &&
      Number.isSafeInteger(exposure.asOf) &&
      exposure.asOf <= now + 5000 &&
      exposure.asOf > now - 20000 &&
      Number.isSafeInteger(exposure.netBaseLots) &&
      (long ? exposure.netBaseLots >= 0 : exposure.netBaseLots <= 0) &&
      Number.isFinite(exposure.collateralUsd) &&
      exposure.collateralUsd >= (p.sizingUsd ?? asked.usd),
  )
  const owner = address(p.address)
  const trader = derive(text('trader'), Uint8Array.from(addressBytes.encode(owner)), new Uint8Array(2))
  const conditionals = derive(text('conditional_orders'), Uint8Array.from(addressBytes.encode(trader)))
  const spline = derive(text('spline'), Uint8Array.from(addressBytes.encode(address(marketPubkey))))
  const log = 'GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS'
  const config = '2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ'
  const perpMap = '2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC'
  const index = 'HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK'
  const buffer = '2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok'
  const system = '11111111111111111111111111111111'
  const common = [program, log, config, owner]
  const entryAccounts = [...common, trader, perpMap, index, buffer, marketPubkey, spline]
  const exitAccounts = [...entryAccounts, owner, conditionals, system]
  const keys = msg.staticAccounts
  const all = new Set<string>(exitAccounts)
  const readonly = new Set<string>([program, log, system])
  check(
    keys.length === 12 &&
      keys.length === all.size &&
      keys.every((key, i) => all.has(key) && readonly.has(key) === i >= keys.length - 3),
  )
  const entry = new Uint8Array(65)
  const view = new DataView(entry.buffer)
  entry.set([0x5a, 0x76, 0xc0, 0xfc, 0xc0, 0x63, 0x27, 0x91, 2, long ? 0 : 1, 1])
  view.setBigUint64(11, BigInt(cap), true)
  view.setBigUint64(19, BigInt(lots), true)
  view.setBigUint64(28, BigInt(lots), true)
  view.setBigUint64(36, 1n, true)
  const exits = new Uint8Array(62)
  const bracket = new DataView(exits.buffer)
  exits.set([0x41, 0x6c, 0x53, 0x81, 0x4c, 0xc1, 0x5c, 0x8f])
  bracket.setUint32(8, assetId, true)
  exits.set(expectedOrder(p).subarray(55), 12)
  exits[52] = 1
  bracket.setBigUint64(53, BigInt(lots), true)
  const plan: [string[], Uint8Array][] = []
  if (p.createsAccount)
    plan.push([
      [...common, owner, trader, conditionals, system],
      new Uint8Array([0xc9, 6, 0x70, 0x3d, 0xe7, 0x0f, 0x39, 0xf8, 0x20]),
    ])
  plan.push([entryAccounts, entry], [exitAccounts, exits])
  check(msg.instructions.length === plan.length)
  for (const [i, ix] of msg.instructions.entries()) {
    const [accounts, data] = plan[i]
    check(
      keys[ix.programAddressIndex] === program &&
        ix.accountIndices?.length === accounts.length &&
        ix.accountIndices.every((id, j) => keys[id] === accounts[j]) &&
        ix.data?.length === data.length &&
        data.every((v, j) => v === ix.data?.[j]),
    )
  }
}

// Pin the native market and scales independently of the server-provided quote.
export function checkedOrder(p: Preview, asked: Request, now = Date.now()) {
  check(
    (asked.execution === undefined || asked.execution === 'market') &&
      asked.execution === p.execution &&
      (p.execution === 'market' || (p.limit === undefined && p.limitTicks === undefined)) &&
      p.address === asked.address &&
      p.symbol === asked.symbol &&
      p.side === asked.side &&
      Object.hasOwn(markets, p.symbol) &&
      referenceMarkets[p.symbol as keyof typeof referenceMarkets]?.liveEnabled !== false,
  )
  check(p.expires > now && p.expires - now <= 45000)
  const market = markets[p.symbol as keyof typeof markets]
  const tick = market.tickSize * 10 ** (market.baseLotsDecimals - 6)
  check(
    [p.entryTicks, p.targetTicks, p.stopTicks, p.baseLots].every(
      (n) => /^[1-9][0-9]{0,15}$/.test(n) && Number.isSafeInteger(Number(n)),
    ),
  )
  check([p.entry, p.target, p.stop, p.size, p.usd].every((v) => Number.isFinite(v) && v > 0))
  check(
    Number.isFinite(p.fee) &&
      p.fee >= 0 &&
      p.usd <= asked.usd + 1e-6 &&
      Math.abs(p.size * p.entry - p.usd) < 1e-6,
  )
  check(Math.abs(p.size * 10 ** market.baseLotsDecimals - Number(p.baseLots)) < 1e-5)
  for (const name of ['entry', 'target', 'stop'] as const) {
    check(
      Math.abs(p[name] / tick - Number(p[(name + 'Ticks') as 'entryTicks' | 'targetTicks' | 'stopTicks'])) <
        1e-5,
    )
    check(Math.abs(p[name] - asked[name]) <= tick + 1e-10)
  }
  if (asked.riskUsd !== undefined)
    check(
      asked.riskUsd >= 0.01 &&
        asked.riskUsd <= 100000 &&
        Math.abs(p.entry - p.stop) * p.size <= asked.riskUsd + 1e-8,
    )
  check(p.side === 'Long' ? p.stop < p.entry && p.entry < p.target : p.target < p.entry && p.entry < p.stop)
  const bytes = Uint8Array.from(atob(p.transaction), (c) => c.charCodeAt(0))
  check(
    bytes.length >= 165 && bytes.length <= 1232 && bytes[0] === 1 && bytes.slice(1, 65).every((b) => b === 0),
  )
  const decoded = getTransactionDecoder().decode(bytes)
  const msg = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes)
  if (msg.version !== 'legacy') throw Error('Unsupported transaction version')
  const canonical = getCompiledTransactionMessageEncoder().encode(msg)
  check(
    canonical.length === decoded.messageBytes.length &&
      canonical.every((b, i) => decoded.messageBytes[i] === b),
  )
  const keys = msg.staticAccounts
  check(msg.header.numReadonlyNonSignerAccounts === 3)
  check(
    msg.header.numSignerAccounts === 1 && msg.header.numReadonlySignerAccounts === 0 && keys[0] === p.address,
  )
  check(new Set(keys).size === keys.length && canonical.length + 65 === bytes.length)
  if (asked.execution === 'market') {
    verifyMarket(p, asked, msg, now)
    return bytes
  }
  check(msg.instructions.length === (p.createsAccount ? 2 : 1))
  for (const [index, ix] of msg.instructions.entries()) {
    check(
      keys[ix.programAddressIndex] === program &&
        ix.programAddressIndex >= keys.length - msg.header.numReadonlyNonSignerAccounts,
    )
    const acc = ix.accountIndices ?? []
    check(acc.every((n) => n < keys.length) && acc[3] === 0)
    const last = index === msg.instructions.length - 1
    check(
      acc[0] === ix.programAddressIndex && keys[acc[acc.length - 1]] === '11111111111111111111111111111111',
    )
    if (last) {
      check(
        acc.length === 13 &&
          acc[10] === 0 &&
          acc[8] < keys.length - 3 &&
          keys[acc[8]] === market.marketPubkey,
      )
      if (p.createsAccount) {
        const create = msg.instructions[0].accountIndices ?? []
        check(
          create.slice(0, 4).every((v, i) => v === acc[i]) && create[5] === acc[4] && create[6] === acc[11],
        )
      }
    } else check(acc.length === 8 && acc[4] === 0)
    const data = ix.data ?? []
    const expected = last
      ? expectedOrder(p)
      : Uint8Array.from([0xc9, 6, 0x70, 0x3d, 0xe7, 0x0f, 0x39, 0xf8, 0x20])
    check(data.length === expected.length && expected.every((v, i) => data[i] === v))
  }
  return bytes
}
