package app.trigger.seeker

import java.math.BigDecimal
import java.math.RoundingMode

internal const val STALE_MARK = "Refresh the Phoenix mark before opening an order."
internal const val MOVED_MARK = "The market moved beyond the price protection. Review the latest mark."
internal const val MARKET_EXITS = "Widen the exits to cover the mark and worst fill after tick rounding."
internal const val HOLDING_CHANGED = "Your holding changed. Check Positions before trading."
internal const val OPPOSITE_POSITION = "You have an opposite position. Check your private Phoenix positions before opening this side."

internal fun freshMarkTime(markTime: Long, now: Long) = markTime > 0 && now - markTime in -5_000L until 20_000L

internal fun Market.freshMark(symbol: String, now: Long) =
    this.symbol == symbol && liveEnabled && !stale && mark.isFinite() && mark > 0 && freshMarkTime(markTime, now)

// The displayed mark is sent unchanged. The Phoenix order sizes in whole lots at a
// side-rounded reference. Its worst fill is bounded in whole ticks toward that reference.
internal data class MarketEntry(val reference: BigDecimal, val cap: BigDecimal, private val lotCost: BigDecimal) {
    // Match the exact base-lot floor used for the wire packet. A floating-point
    // quotient or the unrounded mark can both discard an entire minimum lot.
    fun lots(usd: Double): Long = if (validAmount(usd, false))
        BigDecimal.valueOf(usd).divide(lotCost, 0, RoundingMode.FLOOR).longValueExact() else 0
}

internal fun marketEntry(symbol: String, side: String, mark: Double?): MarketEntry? {
    val market = phoenixMarkets[symbol]?.takeIf { it.liveEnabled } ?: return null
    if (mark == null || !mark.isFinite() || mark <= 0.0 || side !in setOf("Long", "Short")) return null
    return runCatching {
        val ticks = market.ticks(mark, if (side == "Long") RoundingMode.FLOOR else RoundingMode.CEILING)
        require(ticks > 0)
        val reference = market.price(ticks)
        MarketEntry(reference, market.price(marketCapTicks(ticks, side)), reference * market.units(1))
    }.getOrNull()
}

internal fun Levels.marketIssue(symbol: String, side: String, quote: Market?, now: Long): String? {
    if (quote == null || !quote.freshMark(symbol, now)) return STALE_MARK
    val prices = marketEntry(symbol, side, entry) ?: return STALE_MARK
    val market = requireNotNull(phoenixMarkets[symbol])
    val mark = BigDecimal.valueOf(quote.mark)
    val tapped = BigDecimal.valueOf(entry)
    if ((mark - tapped).abs() > tapped * BigDecimal("0.003") ||
        (if (side == "Long") mark > prices.cap else mark < prices.cap)) return MOVED_MARK

    if (!valid(side)) return MARKET_EXITS
    val rounded = try {
        fun rounded(price: Double) = market.price(market.ticks(price, RoundingMode.HALF_UP)).toDouble()
        Levels(prices.reference.toDouble(), rounded(stop), rounded(target))
    } catch (_: ArithmeticException) {
        return MARKET_EXITS
    }
    for (price in listOf(entry, prices.reference.toDouble(), prices.cap.toDouble(), quote.mark)) {
        if (!copy(entry = price).valid(side) || !rounded.copy(entry = price).valid(side)) return MARKET_EXITS
    }
    return null
}

internal fun PhoenixAccount.marketPositionIssue(symbol: String, side: String, exposure: CrossExposure?): String? {
    val position = positions.singleOrNull { it.symbol == symbol }
    return when {
        position != null && position.side != side -> OPPOSITE_POSITION
        exposure != null && exposure.netBaseLots != (position?.lots ?: 0L) -> ACCOUNT_CHANGED
        else -> null
    }
}
