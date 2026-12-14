import {
  getTransactionDecoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
} from '@solana/kit'
import type { Preview, Side } from './model'
import markets from './phoenix-markets.json' with { type: 'json' }
import referenceMarkets from './rwa-markets.json' with { type: 'json' }

export type Request = {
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

// Only the restricted Phoenix legacy limit + two conditional exits packet is supported.
// Pin the native market and scales independently of the server-provided quote.
export function checkedOrder(p: Preview, asked: Request, now = Date.now()) {
  check(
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
  check(new Set(keys).size === keys.length && msg.instructions.length === (p.createsAccount ? 2 : 1))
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
