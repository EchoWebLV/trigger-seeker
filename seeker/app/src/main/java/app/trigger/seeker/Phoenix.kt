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
    val publicKey: String, tickSize: Long, private val lotDecimals: Int,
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

data class Order(
    val transaction: String, val address: String, val symbol: String, val side: String, val size: Double,
    val usd: Double, val fee: Double, val entry: Double, val stop: Double, val target: Double,
    val expires: Long, val createsAccount: Boolean, val entryTicks: Long, val stopTicks: Long,
    val targetTicks: Long, val baseLots: Long,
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

    // Reconstruct the one supported Phoenix limit packet, including both conditional exits.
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

internal fun JSONObject.checkedOrder(
    expectedAddress: String, expectedSymbol: String, expectedSide: String, requested: Levels, amount: Double,
    now: Long = System.currentTimeMillis(),
): Order {
    require(requested.valid(expectedSide)) { REJECT }
    val quote = Order(
        getString("transaction"), getString("address"), getString("symbol"), getString("side"),
        getDouble("size"), getDouble("usd"), getDouble("fee"), getDouble("entry"), getDouble("stop"),
        getDouble("target"), getLong("expires"), getBoolean("createsAccount"),
        getString("entryTicks").toLong(), getString("stopTicks").toLong(),
        getString("targetTicks").toLong(), getString("baseLots").toLong(),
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
        require(if (side == "Long") stop < entry && entry < target else target < entry && entry < stop) { REJECT }
        checkTime(now)
        checkedBytes()
    }
    return quote
}
