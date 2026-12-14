package app.trigger.seeker

import com.solana.mobilewalletadapter.common.util.Base58
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.Base64
import kotlin.math.abs
import kotlin.math.roundToLong

private const val REJECT_FUNDS = "This Phoenix transaction does not match your review. Request a new preview."
private const val MAX_WIRE_INT = 9_007_199_254_740_991L

// This allowlist mirrors desktop/fundsWire.js. The server cannot supply a new
// mint, vault, recipient or program through the account or preview endpoints.
private object FundsPlan {
    private const val phoenix = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih"
    private const val system = "11111111111111111111111111111111"
    private const val token = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
    private const val associated = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
    private const val usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
    private const val canonical = "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A"
    private const val ember = "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy"
    private const val state = "6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz"
    private const val emberVault = "FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq"
    private const val log = "GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS"
    private const val config = "2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ"
    private const val vault = "csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu"
    private const val map = "2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC"
    private const val index = "HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK"
    private const val buffer = "2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok"
    private const val queue = "3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K"
    private const val onboarder = "EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z"
    private const val permission = "6UCimUpRW2CGh3ESJm3S59c4WcCaVLYcpPPbbrfX2nzr"

    private val prime = BigInteger.ONE.shiftLeft(255) - BigInteger.valueOf(19)
    private val exponent = (prime - BigInteger.ONE).shiftRight(1)
    private val d = (BigInteger.valueOf(-121665) * BigInteger.valueOf(121666).modInverse(prime)).mod(prime)

    // Solana excludes compressed Edwards points when deriving a PDA. The
    // ratio (y²-1)/(dy²+1) is square iff the product is square modulo p.
    private fun onCurve(bytes: ByteArray): Boolean {
        val littleY = bytes.copyOf()
        littleY[31] = (littleY[31].toInt() and 127).toByte()
        val y = BigInteger(1, littleY.reversedArray())
        val y2 = (y * y).mod(prime)
        val product = ((y2 - BigInteger.ONE) * (d * y2 + BigInteger.ONE)).mod(prime)
        return product.signum() == 0 || product.modPow(exponent, prime) == BigInteger.ONE
    }

    private fun pda(program: String, vararg seeds: ByteArray): String {
        val sha = MessageDigest.getInstance("SHA-256")
        val key = Base58.decode(program)
        for (bump in 255 downTo 0) {
            seeds.forEach { sha.update(it) }
            sha.update(bump.toByte())
            sha.update(key)
            val hash = sha.digest("ProgramDerivedAddress".toByteArray())
            if (!onCurve(hash)) return Base58.encode(hash)
        }
        error(REJECT_FUNDS)
    }

    fun exitAccounts(owner: String, market: String): List<String> {
        val trader = pda(phoenix, "trader".toByteArray(), Base58.decode(owner), ByteArray(2))
        val conditionals = pda(phoenix, "conditional_orders".toByteArray(), Base58.decode(trader))
        val spline = pda(phoenix, "spline".toByteArray(), Base58.decode(market))
        return listOf(phoenix, log, config, owner, trader, map, index, buffer, market, spline, owner, conditionals, system)
    }

    private data class Instruction(val program: String, val accounts: List<String>, val data: String)

    private fun le(value: Long): String {
        require(value in 1..MAX_WIRE_INT)
        return ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putLong(value).array().toHexString()
    }

    private fun JSONObject.number(key: String) = (get(key) as Number).toDouble().also { require(it.isFinite()) }
    private fun JSONObject.integer(key: String, signed: Boolean = false): Long {
        val n = number(key)
        val v = n.toLong()
        require(n == v.toDouble() && v in (if (signed) -MAX_WIRE_INT else 0L)..MAX_WIRE_INT)
        return v
    }

    fun validate(p: JSONObject, q: JSONObject, owner: String, now: Long): ByteArray {
        val action = q.get("action") as String
        require(p.get("address") == owner && p.get("action") == action && now >= 0)
        require(p.integer("expires") - now in 1..45_000L)
        p.integer("feeLamports")
        p.integer("rentLamports")
        require(p.number("feeUsd") >= 0)
        val encoded = p.get("transaction") as String
        require(encoded.length <= 1644)
        val raw = Base64.getDecoder().decode(encoded)
        require(raw.size in 165..1232)
        val wire = ByteBuffer.wrap(raw)
        // Every supported compact length fits in one byte. Reject alternate
        // encodings, v0 messages, signatures and trailing data.
        fun count() = wire.get().toInt().also { require(it >= 0) }
        fun read(n: Int) = ByteArray(n).also { wire.get(it) }
        val signers = if (action == "register") 2 else 1
        require(count() == signers && read(signers * 64).all { it.toInt() == 0 })
        require(count() == signers && count() == signers - 1)
        val readonly = count()
        val keys = List(count()) { Base58.encode(read(32)) }
        require(keys.first() == owner && (signers == 1 || keys[1] == onboarder))
        read(32) // recent blockhash
        val instructionCount = count()

        val payer = Base58.decode(owner)
        val trader = pda(phoenix, "trader".toByteArray(), payer, ByteArray(2))
        val writable = mutableSetOf(owner, trader, index, buffer)
        val common = listOf(phoenix, log, config)
        val expected = mutableListOf<Instruction>()
        when (action) {
            "register" -> {
                writable += permission
                if (instructionCount == 2) {
                    expected += Instruction(phoenix, common + listOf(owner, owner, trader, system),
                        "4bf3e0a70105332080000000000000000000")
                }
                expected += Instruction(phoenix, common + listOf(onboarder, permission, trader, index, buffer),
                    "cfaa11153523589706000000000101010301020104010501")
            }
            "deposit", "withdraw" -> {
                val usd = q.number("amountUsd")
                val micros = (usd * 1e6).roundToLong()
                require(usd == p.number("amountUsd") && micros / 1e6 == usd)
                val amount = le(micros)
                fun ata(mint: String) = pda(associated, payer, Base58.decode(token), Base58.decode(mint))
                val cash = ata(usdc)
                val ph = ata(canonical)
                writable += listOf(cash, ph, canonical, config, emberVault, vault)
                fun create(account: String, mint: String) =
                    Instruction(associated, listOf(owner, account, owner, mint, system, token), "01")
                val wrap = listOf(owner, state, usdc, canonical, cash, ph, emberVault, token)
                expected += create(ph, canonical)
                if (action == "deposit") {
                    expected += Instruction(ember, wrap, "f223c68952e1f2b6" + amount)
                    expected += Instruction(phoenix, common + listOf(owner, ph, trader, vault, token, index, buffer),
                        "ca2734d33514fa58" + amount)
                } else {
                    writable += listOf(map, queue)
                    expected += Instruction(token, listOf(ph, state, owner), "04" + amount)
                    expected += create(cash, usdc)
                    expected += Instruction(phoenix, common + listOf(owner, trader, map, vault, ph, token, index, buffer, queue),
                        "ca5e5e2a9be35861" + amount)
                    expected += Instruction(ember, wrap, "b712469c946da12201" + amount)
                }
            }
            "close" -> {
                val symbol = q.get("symbol") as String
                val market = requireNotNull(phoenixMarkets[symbol]?.takeIf { it.liveEnabled })
                val book = market.publicKey
                val spline = pda(phoenix, "spline".toByteArray(), Base58.decode(book))
                writable += listOf(config, map, book, spline)
                val lots = q.integer("netBaseLots", true)
                val mark = q.number("mark")
                require(p.get("symbol") == symbol && p.integer("netBaseLots", true) == lots)
                require(mark > 0 && p.number("mark") == mark)
                val sell = lots > 0
                val tick = market.tick.toDouble()
                val limitTicks = p.integer("limitTicks")
                val limit = p.number("limit")
                val threshold = mark * (if (sell) 0.99 else 1.01) / tick
                val delta = if (sell) limitTicks - threshold else threshold - limitTicks
                require(limit > 0 && abs(limit / tick - limitTicks) < 1e-5 && delta in -1e-7..1.0000001)
                val amount = le(abs(lots))
                // Full-fill, reduce-only IOC with a bounded price. No extra cancels.
                val packet = "5a76c0fcc063279102" + (if (sell) "01" else "00") + "01" +
                    le(limitTicks) + amount + "00" + amount + le(1) + "00".repeat(19) + "8000"
                expected += Instruction(phoenix, common + listOf(owner, trader, map, index, buffer, book, spline), packet)
            }
            else -> error(REJECT_FUNDS)
        }

        val all = expected.flatMap { it.accounts + it.program }.toSet() + owner
        require(instructionCount == expected.size && keys.size == all.size && keys.toSet() == all)
        require(readonly == all.size - writable.size - (signers - 1))
        keys.forEachIndexed { i, key ->
            val canWrite = i == 0 || i in signers until keys.size - readonly
            require(canWrite == (key in writable))
        }
        for (ix in expected) {
            require(keys[count()] == ix.program && count() == ix.accounts.size)
            ix.accounts.forEach { require(keys[count()] == it) }
            require(read(count()).toHexString() == ix.data)
        }
        require(!wire.hasRemaining())
        return raw
    }
}

internal fun phoenixExitAccounts(owner: String, market: String): List<String> = FundsPlan.exitAccounts(owner, market)

internal suspend fun checkedFunds(
    preview: JSONObject, request: JSONObject, address: String, now: Long = System.currentTimeMillis(),
): ByteArray = withContext(Dispatchers.Default) {
    try {
        FundsPlan.validate(preview, request, address, now)
    } catch (e: Exception) {
        throw IllegalArgumentException(REJECT_FUNDS, e)
    }
}

// The server also verifies the signature cryptographically before forwarding.
internal fun checkedRegistrationSignature(unsigned: ByteArray, signed: ByteArray): ByteArray {
    require(unsigned.size > 129 && signed.size == unsigned.size && unsigned[0].toInt() == 2 &&
        (1..128).all { unsigned[it].toInt() == 0 } && (1..64).any { signed[it].toInt() != 0 } &&
        unsigned.indices.all { it in 1..64 || unsigned[it] == signed[it] }) { REJECT_FUNDS }
    return signed
}
