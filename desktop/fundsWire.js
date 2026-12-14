import {
  getAddressEncoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
} from '@solana/kit'
import markets from './phoenix-markets.json' with { type: 'json' }
import references from './rwa-markets.json' with { type: 'json' }

// Pins for the supported mainnet programs, their vaults and the default
// cross account. Changes require deliberate review on both wallet clients.
const phoenix = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih'
const system = '11111111111111111111111111111111'
const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const associated = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const canonical = 'PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A'
const ember = 'EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy'
const state = '6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz'
const emberVault = 'FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq'
const log = 'GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS'
const config = '2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ'
const vault = 'csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu'
const map = '2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC'
const index = 'HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK'
const buffer = '2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok'
const queue = '3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K'
const onboarder = 'EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z'
const permission = '6UCimUpRW2CGh3ESJm3S59c4WcCaVLYcpPPbbrfX2nzr'

function requireMatch(ok) {
  if (!ok) throw Error('This Phoenix transaction does not match your review. Request a new preview.')
}
const bytes = (a) => getAddressEncoder().encode(a)
const pda = async (programAddress, ...seeds) => (await getProgramDerivedAddress({ programAddress, seeds }))[0]
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const natural = (n) => Number.isSafeInteger(n) && n >= 0
function le(n) {
  requireMatch(natural(n) && n > 0)
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true)
  return hex(out)
}

async function expected(p, q, owner, count) {
  const trader = await pda(phoenix, 'trader', bytes(owner), new Uint8Array(2))
  const common = [phoenix, log, config]
  const instructions = []
  const write = new Set([owner, trader, index, buffer])
  if (q.action === 'register') {
    write.add(permission)
    if (count === 2)
      instructions.push([
        phoenix,
        [...common, owner, owner, trader, system],
        '4bf3e0a70105332080000000000000000000',
      ])
    instructions.push([
      phoenix,
      [...common, onboarder, permission, trader, index, buffer],
      'cfaa11153523589706000000000101010301020104010501',
    ])
  } else if (q.action === 'withdraw' || q.action === 'deposit') {
    const micros = Math.round(q.amountUsd * 1e6)
    requireMatch(q.amountUsd === p.amountUsd && micros / 1e6 === q.amountUsd)
    const amount = le(micros)
    const ata = (mint) => pda(associated, bytes(owner), bytes(token), bytes(mint))
    const [cash, ph] = await Promise.all([ata(usdc), ata(canonical)])
    for (const key of [cash, ph, canonical, config, emberVault, vault]) write.add(key)
    const create = (account, mint) => [associated, [owner, account, owner, mint, system, token], '01']
    const wrap = [owner, state, usdc, canonical, cash, ph, emberVault, token]
    instructions.push(create(ph, canonical))
    if (q.action === 'deposit') {
      instructions.push([ember, wrap, 'f223c68952e1f2b6' + amount])
      instructions.push([
        phoenix,
        [...common, owner, ph, trader, vault, token, index, buffer],
        'ca2734d33514fa58' + amount,
      ])
    } else {
      write.add(map)
      write.add(queue)
      instructions.push([token, [ph, state, owner], '04' + amount])
      instructions.push(create(cash, usdc))
      instructions.push([
        phoenix,
        [...common, owner, trader, map, vault, ph, token, index, buffer, queue],
        'ca5e5e2a9be35861' + amount,
      ])
      instructions.push([ember, wrap, 'b712469c946da12201' + amount])
    }
  } else {
    requireMatch(
      q.action === 'close' && Object.hasOwn(markets, q.symbol) && references[q.symbol]?.liveEnabled !== false,
    )
    const { marketPubkey, tickSize, baseLotsDecimals } = markets[q.symbol]
    const spline = await pda(phoenix, 'spline', bytes(marketPubkey))
    for (const key of [config, map, marketPubkey, spline]) write.add(key)
    requireMatch(
      p.netBaseLots === q.netBaseLots &&
        p.mark === q.mark &&
        p.symbol === q.symbol &&
        Number.isFinite(q.mark) &&
        q.mark > 0,
    )
    const sell = q.netBaseLots > 0
    const tick = tickSize * 10 ** (baseLotsDecimals - 6)
    const threshold = (q.mark * (sell ? 0.99 : 1.01)) / tick
    const delta = (p.limitTicks - threshold) * (sell ? 1 : -1)
    requireMatch(
      Number.isSafeInteger(q.netBaseLots) &&
        Number.isFinite(p.limit) &&
        p.limit > 0 &&
        Math.abs(p.limit / tick - p.limitTicks) < 1e-5 &&
        delta >= -1e-7 &&
        delta <= 1.0000001,
    )
    const quantity = le(Math.abs(q.netBaseLots))
    // IOC, exact lot quantity and minimum fill, 1 quote lot minimum,
    // abort on self-match, reduce-only, no extra cancels.
    const packet =
      '5a76c0fcc063279102' +
      (sell ? '01' : '00') +
      '01' +
      le(p.limitTicks) +
      quantity +
      '00' +
      quantity +
      le(1) +
      '00'.repeat(19) +
      '8000'
    instructions.push([phoenix, [...common, owner, trader, map, index, buffer, marketPubkey, spline], packet])
  }
  return { write, instructions }
}

export async function checkedFunds(preview, request, address, now = Date.now()) {
  const p = preview,
    q = request
  requireMatch(
    p &&
      q &&
      p.address === address &&
      p.action === q.action &&
      natural(now) &&
      natural(p.expires) &&
      p.expires > now &&
      p.expires - now <= 45_000 &&
      natural(p.feeLamports) &&
      natural(p.rentLamports) &&
      Number.isFinite(p.feeUsd) &&
      p.feeUsd >= 0 &&
      typeof p.transaction === 'string' &&
      p.transaction.length <= 1644,
  )
  const raw = Uint8Array.from(atob(p.transaction), (c) => c.charCodeAt(0))
  const signers = q.action === 'register' ? 2 : 1
  const prefix = 1 + signers * 64
  requireMatch(raw.length <= 1232 && raw[0] === signers && raw.subarray(1, prefix).every((n) => n === 0))
  const tx = getTransactionDecoder().decode(raw)
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
  requireMatch(msg.version === 'legacy')
  const canonicalMessage = getCompiledTransactionMessageEncoder().encode(msg)
  requireMatch(
    canonicalMessage.length + prefix === raw.length &&
      canonicalMessage.every((b, i) => raw[prefix + i] === b),
  )
  const { instructions, write } = await expected(p, q, address, msg.instructions.length)
  const keys = msg.staticAccounts
  const all = new Set(instructions.flatMap(([program, accounts]) => [program, ...accounts]))
  all.add(address) // Activation-only has no payer account in the instruction itself.
  const h = msg.header
  requireMatch(
    keys[0] === address &&
      (signers === 1 || keys[1] === onboarder) &&
      h.numSignerAccounts === signers &&
      h.numReadonlySignerAccounts === signers - 1 &&
      h.numReadonlyNonSignerAccounts === all.size - write.size - (signers - 1) &&
      new Set(keys).size === all.size &&
      keys.length === all.size &&
      instructions.length === msg.instructions.length,
  )
  for (const [i, key] of keys.entries()) {
    const writable = i === 0 || (i >= signers && i < keys.length - h.numReadonlyNonSignerAccounts)
    requireMatch(all.has(key) && write.has(key) === writable)
  }
  for (const [i, ix] of msg.instructions.entries()) {
    const [program, accounts, data] = instructions[i]
    requireMatch(
      keys[ix.programAddressIndex] === program &&
        ix.accountIndices?.length === accounts.length &&
        ix.accountIndices.every((key, j) => keys[key] === accounts[j]) &&
        hex(ix.data) === data,
    )
  }
  return raw
}

// Only the payer signature may change. The server independently verifies
// that Ed25519 signature and the session-bound message before co-signing.
export function checkedRegistrationSignature(unsigned, signed) {
  requireMatch(
    unsigned instanceof Uint8Array &&
      signed instanceof Uint8Array &&
      unsigned.length > 129 &&
      signed.length === unsigned.length &&
      unsigned[0] === 2 &&
      unsigned.subarray(1, 129).every((n) => n === 0) &&
      signed.subarray(1, 65).some((n) => n !== 0) &&
      unsigned.every((v, i) => (i > 0 && i < 65) || signed[i] === v),
  )
  return signed
}
