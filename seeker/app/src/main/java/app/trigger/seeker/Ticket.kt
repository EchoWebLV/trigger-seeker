package app.trigger.seeker

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow

internal fun priceInput(value: Double) = if (value.isFinite())
    BigDecimal.valueOf(value).stripTrailingZeros().toPlainString() else ""

// CoinGecko spot estimates may carry floating-point noise. Keep the unrounded
// quote in calculations and all exact Phoenix prices in the signing review.
internal fun indicativeUsd(value: Double) =
    exactUsd(BigDecimal.valueOf(value).round(MathContext(7, RoundingMode.HALF_UP)))

internal data class Levels(val entry: Double, val stop: Double, val target: Double) {
    fun valid(side: String) = listOf(entry, stop, target).all { it.isFinite() && it > 0.0 } && when (side) {
        "Long" -> stop < entry && entry < target
        "Short" -> target < entry && entry < stop
        else -> false
    }

    fun estimate(usd: Double): Exposure {
        val units = BigDecimal.valueOf(usd).divide(BigDecimal.valueOf(entry), 30, RoundingMode.DOWN)
        return exposure(units, BigDecimal.valueOf(entry), BigDecimal.valueOf(stop), BigDecimal.valueOf(target))
    }

    fun riskSize(riskUsd: Double): Double? {
        if (riskUsd !in 0.01..100_000.0 || entry <= 0 || !entry.isFinite() || stop <= 0 ||
            !stop.isFinite() || stop == entry) return null
        val price = BigDecimal.valueOf(entry)
        val distance = (price - BigDecimal.valueOf(stop)).abs()
        return (BigDecimal.valueOf(riskUsd) * price).divide(distance, 2, RoundingMode.DOWN).toDouble()
            .takeIf { it.isFinite() }
    }
}

internal data class Exposure(val loss: BigDecimal, val gain: BigDecimal) {
    fun checkBudget(riskUsd: Double?) {
        if (riskUsd != null) require(riskUsd in 0.01..100_000.0 && loss <= BigDecimal.valueOf(riskUsd)) {
            "The rounded order exceeds your risk budget. Adjust your size or stop."
        }
    }
}

private fun exposure(units: BigDecimal, entry: BigDecimal, stop: BigDecimal, target: BigDecimal) =
    Exposure(units * (entry - stop).abs(), units * (target - entry).abs())

internal data class MarketEstimate(
    val units: BigDecimal, val notional: BigDecimal, val exposure: Exposure?,
    val target: BigDecimal?, val stop: BigDecimal?,
)

// The sizing amount remains the user's input. Estimates reflect only the whole
// lots that fit at the reference price and the same tick-rounded exits as the order.
internal fun MarketEntry.estimate(symbol: String, usd: Double, levels: Levels?): MarketEstimate? {
    val market = phoenixMarkets[symbol] ?: return null
    val count = lots(usd).takeIf { it > 0 } ?: return null
    val units = market.units(count)
    fun rounded(value: Double) = BigDecimal.valueOf(value).divide(market.tick, 0, RoundingMode.HALF_UP) * market.tick
    val stop = levels?.let { rounded(it.stop) }
    val target = levels?.let { rounded(it.target) }
    val exits = if (stop != null && target != null) exposure(units, reference, stop, target) else null
    return MarketEstimate(units, units * reference, exits, target, stop)
}

internal fun Order.exposure() = exposure(
    market.units(baseLots), market.price(entryTicks), market.price(stopTicks), market.price(targetTicks),
)

internal fun validAmount(usd: Double, paper: Boolean) = usd in 1.0..(if (paper) 1_000_000.0 else 100_000.0)

// Check the fixed levels against the current mark at preview and again at wallet handoff.
internal fun Levels.phoenixIssue(symbol: String, plan: Setup, mark: Double?) =
    phoenixIssue(symbol, plan.side, mark, plan)

internal fun Levels.phoenixIssue(symbol: String, side: String, mark: Double?, plan: Setup? = null): String? {
    if (!valid(side) || (plan != null && plan.side != side)) return "Check the limit and exits."
    val market = phoenixMarkets[symbol] ?: return "No pinned Phoenix market for $symbol."
    if (!market.liveEnabled) return "Only paper trading is available for $symbol."
    val long = side == "Long"
    if (mark == null || !mark.isFinite() || mark <= 0.0 || abs(1 - entry / mark) >= .15)
        return "Refresh the Phoenix mark and request a new preview."
    if (plan != null && ((if (long) entry > plan.entry else entry < plan.entry) ||
        abs(plan.entry - entry) >= abs(plan.entry - plan.stop)))
        return "The selected limit is outside the original plan. Check the latest setup."
    val ticks = try {
        val limit = market.ticks(entry, if (long) RoundingMode.FLOOR else RoundingMode.CEILING)
        val stopTick = market.ticks(stop, RoundingMode.HALF_UP)
        val targetTick = market.ticks(target, RoundingMode.HALF_UP)
        Levels(market.price(limit).toDouble(), market.price(stopTick).toDouble(), market.price(targetTick).toDouble())
    } catch (_: ArithmeticException) {
        return "Price outside Phoenix tick bounds."
    }
    if (!ticks.valid(side)) return "Widen the exits. Prices must remain distinct after ${exactUsd(market.tick)} tick rounding."
    if (if (long) ticks.entry > mark else ticks.entry < mark)
        return "The limit would cross the mark. Review the latest setup."
    return null
}

internal data class Ticket(
    val symbol: String, val side: String, val usd: Double, val paper: Boolean,
    val original: Setup?, val levels: Levels?, val riskUsd: Double?, val source: CopySource? = null,
    val sizing: LeveragedSize? = null, val manualLive: Boolean = false,
    val tappedMarkTime: Long? = null, val reviewedHolding: HoldingKey? = null,
) {
    val market get() = tappedMarkTime != null
    val execution get() = if (market) "market" else null
    val requiresExposure get() = market || sizing != null

    init {
        require(reviewedHolding == null || market && reviewedHolding.symbol == symbol)
        require(!market || (!paper && riskUsd == null && positionValue(usd, 1) == usd))
        require(validAmount(usd, paper) && side in listOf("Long", "Short"))
        require(paper || phoenixMarkets[symbol]?.liveEnabled == true) { "Live orders are unavailable for $symbol." }
        require(sizing == null || (riskUsd == null && sizing.usd == usd))
        // A missing source or signal must never turn a reviewed order into a manual order.
        require(manualLive == (!paper && original == null && source == null))
        if (source != null) {
            require(source.id.isNotBlank() && source.symbol == symbol && source.side == side && symbol in phoenixMarkets)
            require(original == null && riskUsd == null)
            if (paper) require(levels == null) else require(levels != null && levels.valid(side))
        } else if (original == null) {
            if (paper) require(levels == null && riskUsd == null)
            else require(levels != null && levels.valid(side))
        } else {
            require(original.side == side && original.tradable && original.discussion.id.startsWith("$symbol-"))
            require(original.signalId.isNotBlank())
            require(levels != null && levels.valid(side))
            // The server executes paper orders at the raw spot. Setup.entry is rounded
            // to seven significant figures and still travels unchanged as originalEntry.
            if (paper) require(abs(levels.entry / original.entry - 1) < 1e-6)
            else if (!market) require(levels.entry == original.limit)
        }
        if (riskUsd != null) require(levels?.riskSize(riskUsd) == usd)
    }

    fun requireMarketHolding(account: PhoenixAccount) {
        require(market && reviewedHolding == account.holding(symbol)) { HOLDING_CHANGED }
    }

    // A later poll can invalidate the displayed mark, but cannot extend its deadline.
    fun requireMarketMark(quote: Market, now: Long) {
        require(freshMarkTime(requireNotNull(tappedMarkTime), now)) { STALE_MARK }
        requireNotNull(levels).marketIssue(symbol, side, quote, now)?.let { throw IllegalArgumentException(it) }
    }

    fun requireWalletHandoff(next: Room, now: Long, proof: CopyProof? = null) {
        require(!paper && levels != null)
        require(next.hasFreshQuote(now)) { "The quote expired. Request a fresh preview." }
        requireLiveMarket(next.market)
        if (source != null) {
            require(proof?.current(source, now) == true && source.canCopy(next, now)) { COPY_CHANGED }
        } else if (!manualLive) {
            require(original != null)
            val match = SignalTarget(symbol, original.discussion.id, original.signalId).match(next, now)
            require(original.stillTriggered(match)) { "This signal changed. Request a fresh preview." }
        }
        if (market) {
            requireMarketMark(next.market, now)
            return
        }
        require(next.market.markTime > 0 && abs(now - next.market.markTime) < 20_000) {
            "The Phoenix mark is stale or unavailable. Request a fresh preview."
        }
        // A server refresh can suggest a different passive limit. Check the one
        // the user reviewed, without modifying its entry or either exit.
        levels.phoenixIssue(symbol, side, next.market.mark, original)?.let { throw IllegalArgumentException(it) }
    }

    fun requireLiveMarket(market: Market) {
        require(!paper && market.symbol == symbol && !market.stale) { "A fresh price is required." }
        require(market.liveEnabled) { market.paperOnlyReason }
    }

    fun fields(): Array<Pair<String, Any?>> = arrayOf(
        "symbol" to symbol, "side" to side, "usd" to usd,
        "execution" to execution, "copyId" to source?.id,
        "setupId" to original?.discussion?.id, "signalId" to original?.signalId,
        "originalEntry" to original?.entry, "originalStop" to original?.stop, "originalTarget" to original?.target,
        "entry" to levels?.entry?.takeUnless { paper }, "stop" to levels?.stop, "target" to levels?.target,
        "riskUsd" to riskUsd, "leverage" to sizing?.leverage, "sizingUsd" to sizing?.sizingUsd,
    )
}

// Freeze the scale during a drag. A small input step keeps a handle on the correct side
// of the fixed price even for sub-cent assets. Manual fields retain full precision.
internal data class PriceAxis(val low: Double, val high: Double) {
    fun fraction(price: Double) = ((high - price) / (high - low)).coerceIn(0.0, 1.0).toFloat()

    fun dragged(fraction: Float, entry: Double, above: Boolean): Double {
        val price = high - fraction.coerceIn(0f, 1f) * (high - low)
        val places = (5 - floor(log10(entry)).toInt()).coerceIn(2, 14)
        val step = minOf(10.0.pow(-places), entry / 2)
        val rounded = BigDecimal.valueOf(price).setScale(places, RoundingMode.HALF_UP).toDouble()
        val fixed = BigDecimal.valueOf(entry)
        val offset = BigDecimal.valueOf(step)
        return if (above) maxOf(rounded, (fixed + offset).toDouble())
            else rounded.coerceIn(step, (fixed - offset).toDouble())
    }

    companion object {
        fun fit(points: List<Point>, levels: Levels): PriceAxis {
            val min = minOf(levels.stop, levels.target, points.minOfOrNull { it.value } ?: levels.entry)
            val max = maxOf(levels.stop, levels.target, points.maxOfOrNull { it.value } ?: levels.entry)
            val pad = maxOf((max - min) * .16, levels.entry * .001)
            return PriceAxis((min - pad).coerceAtLeast(0.0), max + pad)
        }
    }
}
