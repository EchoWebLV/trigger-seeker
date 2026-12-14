package app.trigger.seeker

import com.solana.mobilewalletadapter.common.util.Base58
import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import kotlin.math.abs

private const val PROGRAM = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih"
private const val REJECT = "The Phoenix transaction did not match the preview. No wallet request sent."

internal class PhoenixMarket(
    val publicKey: String, tickSize: Long, val lotDecimals: Int,
    val category: String = "Crypto", val liveEnabled: Boolean = true, val hasHyperliquid: Boolean = true,
) {
    val tick: BigDecimal = BigDecimal.valueOf(tickSize).scaleByPowerOfTen(lotDecimals - 6).stripTrailingZeros()
    fun price(ticks: Long): BigDecimal = tick * BigDecimal.valueOf(ticks)
    fun units(lots: Long): BigDecimal = BigDecimal.valueOf(lots).scaleByPowerOfTen(-lotDecimals)
    fun ticks(price: Double, rounding: RoundingMode): Long =
        BigDecimal.valueOf(price).divide(tick, 0, rounding).longValueExact()
}

internal fun exactUsd(value: BigDecimal): String {
    val amount = value.stripTrailingZeros()
    return "\$" + amount.setScale(maxOf(2, amount.scale())).toPlainString()
}

internal fun exactUsd(value: Double) = exactUsd(BigDecimal.valueOf(value))

internal fun marketCapTicks(entryTicks: Long, side: String): Long {
    require(entryTicks in 1..9_007_199_254_740_991L && side in setOf("Long", "Short"))
    // Integer tick rounding is always towards the reference.
    val delta = entryTicks * 3 / 1000
    return if (side == "Long") entryTicks + delta else entryTicks - delta
}

data class Order(
    val transaction: String, val address: String, val symbol: String, val side: String, val size: Double,
    val usd: Double, val fee: Double, val entry: Double, val stop: Double, val target: Double,
    val expires: Long, val createsAccount: Boolean, val entryTicks: Long, val stopTicks: Long,
    val targetTicks: Long, val baseLots: Long,
    val execution: String? = null, val limitTicks: Long? = null, val limit: Double? = null,
    val receiptSlot: Long? = null,
) {
    internal val market get() = requireNotNull(phoenixMarkets[symbol]?.takeIf { it.liveEnabled }) { REJECT }

    fun checkTime(now: Long = System.currentTimeMillis()) {
        require(expires - now in 1..45_000L) { "Order preview expired. Request a fresh quote." }
    }

    fun checkedBytes(): ByteArray {
        try {
            require(side in setOf("Long", "Short"))
            require(listOf(entryTicks, stopTicks, targetTicks, baseLots).all { it in 1..Long.MAX_VALUE / 2 })
            require(market.units(baseLots).toDouble() == size)
            require(market.price(entryTicks).toDouble() == entry)
            require(market.price(stopTicks).toDouble() == stop)
            require(market.price(targetTicks).toDouble() == target)
            val bytes = Base64.getDecoder().decode(transaction)
            require(bytes.size in 165..1232)
            val wire = ByteBuffer.wrap(bytes)
            // All vectors in this restricted legacy schema are shorter than 128 elements.
            fun count() = wire.get().toInt().also { require(it >= 0) }
            fun read(n: Int) = ByteArray(n).also { wire.get(it) }
            require(count() == 1 && read(64).all { it == 0.toByte() })
            require(count() == 1 && count() == 0)
            val readonly = count()
            val keys = List(count()) { Base58.encode(read(32)) }
            // In this Rise layout only the program, its log authority and the system program are read-only.
            require(readonly == 3 && keys.size > readonly && keys.first() == address && keys.distinct().size == keys.size)
            read(32) // recent blockhash
            val instructions = count()
            if (execution != null) {
                checkMarketMessage(wire, keys, instructions)
                return bytes
            }
            require(limit == null && limitTicks == null)
            require(instructions == if (createsAccount) 2 else 1)
            var creation: List<Int>? = null
            repeat(instructions) { index ->
                val program = count()
                require(keys[program] == PROGRAM && program >= keys.size - readonly)
                val accounts = List(count()) { count().also { require(it < keys.size) } }
                require(accounts.first() == program && accounts[3] == 0)
                require(keys[accounts.last()] == "11111111111111111111111111111111")
                val payload = read(count())
                if (index == 0 && createsAccount) {
                    require(accounts.size == 8 && accounts[4] == 0)
                    creation = accounts
                    require(payload.contentEquals("c906703de70f39f820".hexToByteArray()))
                } else {
                    require(accounts.size == 13 && accounts[10] == 0)
                    require(keys[accounts[8]] == market.publicKey)
                    require(accounts[8] < keys.size - readonly)
                    creation?.let { create ->
                        require(create.take(4) == accounts.take(4) && create[5] == accounts[4] && create[6] == accounts[11])
                    }
                    require(payload.contentEquals(orderPayload()))
                }
            }
            require(!wire.hasRemaining())
            return bytes
        } catch (_: RuntimeException) {
            throw IllegalArgumentException(REJECT)
        }
    }

    // Every instruction, writable account and PDA is pinned. The entry is
    // fill-or-kill, followed immediately by exits sized only to those lots.
    private fun checkMarketMessage(wire: ByteBuffer, keys: List<String>, count: Int) {
        require(execution == "market" && count == if (createsAccount) 3 else 2)
        val cap = marketCapTicks(entryTicks, side)
        val long = side == "Long"
        require(cap == limitTicks && market.price(cap).toDouble() == limit)
        require(if (long) stopTicks < entryTicks && cap < targetTicks else targetTicks < cap && entryTicks < stopTicks)
        val accounts = phoenixExitAccounts(address, market.publicKey)
        val writable = accounts.subList(2, 12).toSet()
        require(keys.size == 12 && keys.toSet() == accounts.toSet() && keys.take(9).toSet() == writable)
        fun instruction(expected: List<String>, data: ByteArray) {
            require(keys[wire.get().toInt()] == PROGRAM && wire.get().toInt() == expected.size)
            for (key in expected) require(keys[wire.get().toInt()] == key)
            require(wire.get().toInt() == data.size)
            require(data.contentEquals(ByteArray(data.size).also { wire.get(it) }))
        }
        if (createsAccount) {
            instruction(accounts.take(4) + listOf(address, accounts[4], accounts[11], accounts[12]),
                "c906703de70f39f820".hexToByteArray())
        }
        val entryData = ByteBuffer.allocate(65).order(ByteOrder.LITTLE_ENDIAN)
        entryData.put("5a76c0fcc063279102".hexToByteArray()).put(if (long) 0.toByte() else 1.toByte())
        entryData.put(1.toByte()).putLong(cap).putLong(baseLots).put(0.toByte())
        entryData.putLong(baseLots).putLong(1L)
        instruction(accounts.take(10), entryData.array())
        val exits = ByteBuffer.allocate(62).order(ByteOrder.LITTLE_ENDIAN)
        exits.put("416c53814cc15c8f".hexToByteArray()).putInt(phoenixAssetIds.getValue(symbol))
        exits.put(orderPayload(), 55, 40)
        exits.put(1.toByte()).putLong(baseLots).put(0.toByte())
        instruction(accounts, exits.array())
        require(!wire.hasRemaining())
    }

    // The limit and position orders share identical take-profit and stop triggers.
    // Unknown instruction variants, optional flags and extra transfers fail closed.
    private fun orderPayload(): ByteArray {
        val long = side == "Long"
        val opposite: Byte = if (long) 1 else 0
        val slippage = (stopTicks + 99) / 100
        val execution = if (long) stopTicks - slippage else stopTicks + slippage
        require(execution > 0)
        val data = ByteBuffer.allocate(95).order(ByteOrder.LITTLE_ENDIAN)
        data.put("5f2d44a8e8dad25c01".hexToByteArray())
        data.put(if (long) 0.toByte() else 1.toByte())
        data.putLong(entryTicks).putLong(baseLots).put(1.toByte())
        data.position(55)
        repeat(2) { index ->
            val limit = (index == 0) == long
            data.put(1.toByte()).put(index.toByte()).put(opposite).put(if (limit) 1.toByte() else 0.toByte())
            data.putLong(if (limit) targetTicks else stopTicks)
            data.putLong(if (limit) targetTicks else execution)
        }
        return data.array()
    }
}

fun JSONObject.checkedOrder(
    expectedAddress: String, expectedSymbol: String, requested: Setup, amount: Double,
    now: Long = System.currentTimeMillis(),
): Order = checkedOrder(expectedAddress, expectedSymbol, requested.side,
    Levels(requested.entry, requested.stop, requested.target), amount, now)

// Old previews have no simulation slot. Invalid metadata must never enable reconciliation.
internal fun JSONObject.receiptSlot(): Long? = (opt("receiptSlot") as? Number)?.toString()
    ?.toLongOrNull()?.takeIf { it in 1..9_007_199_254_740_991L }

internal fun JSONObject.checkedOrder(
    expectedAddress: String, expectedSymbol: String, expectedSide: String, requested: Levels, amount: Double,
    now: Long = System.currentTimeMillis(), execution: String? = null,
): Order {
    require(if (execution == null) !has("execution") && !has("limitTicks") && !has("limit")
        else execution == "market" && get("execution") == execution && get("limitTicks") is String &&
            get("limit") is Number && get("createsAccount") is Boolean) { REJECT }
    require(requested.valid(expectedSide)) { REJECT }
    val quote = Order(
        getString("transaction"), getString("address"), getString("symbol"), getString("side"),
        getDouble("size"), getDouble("usd"), getDouble("fee"), getDouble("entry"), getDouble("stop"),
        getDouble("target"), getLong("expires"), getBoolean("createsAccount"),
        getString("entryTicks").toLong(), getString("stopTicks").toLong(),
        getString("targetTicks").toLong(), getString("baseLots").toLong(),
        execution, execution?.let { getString("limitTicks").toLong() }, execution?.let { getDouble("limit") },
        execution?.let { receiptSlot() },
    )
    with(quote) {
        require(address == expectedAddress && symbol == expectedSymbol && side == expectedSide) { REJECT }
        require(listOf(size, usd, entry, stop, target).all { it.isFinite() && it > 0 }) { REJECT }
        require(fee.isFinite() && fee >= 0 && usd <= amount + 1e-6 && abs(usd - size * entry) < 1e-6) { REJECT }
        val rounding = if (side == "Long") RoundingMode.FLOOR else RoundingMode.CEILING
        require(market.ticks(requested.entry, rounding) == entryTicks &&
            market.ticks(requested.stop, RoundingMode.HALF_UP) == stopTicks &&
            market.ticks(requested.target, RoundingMode.HALF_UP) == targetTicks) { REJECT }
        val notional = market.price(entryTicks) * market.units(baseLots)
        val lotCost = market.price(entryTicks) * market.units(1)
        val remainder = BigDecimal.valueOf(amount) - notional
        require(remainder.signum() >= 0 && remainder <= lotCost) { REJECT }
        if (execution == "market") {
            require(remainder < lotCost && amount in 1.0..100_000.0 &&
                BigDecimal.valueOf(amount).stripTrailingZeros().scale() <= 2) { REJECT }
            require(listOf("baseLots", "entryTicks", "limitTicks", "stopTicks", "targetTicks").all {
                (get(it) as? String)?.matches(Regex("[1-9][0-9]{0,15}")) == true
            }) { REJECT }
        }
        require(if (side == "Long") stop < entry && entry < target else target < entry && entry < stop) { REJECT }
        checkTime(now)
        checkedBytes()
    }
    return quote
}
