package app.trigger.seeker

import org.json.JSONObject
import java.math.BigDecimal
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.pow
import kotlin.math.roundToLong

private const val SAFE_INTEGER = 9_007_199_254_740_991L
private const val SIZING_TTL = 60_000L
private const val EXPOSURE_TTL = 20_000L

private fun JSONObject.number(key: String) = (opt(key) as? Number)?.toDouble()?.takeIf { it.isFinite() }

private fun JSONObject.integer(key: String): Long? {
    val value = number(key) ?: return null
    return value.toLong().takeIf { it in -SAFE_INTEGER..SAFE_INTEGER && value == it.toDouble() }
}

private fun cents(amount: Double): Long {
    if (amount !in 1.0..1_000_000.0) return 0
    return (amount * 100).roundToLong().takeIf { it / 100.0 == amount } ?: 0
}

internal fun positionValue(base: Double, leverage: Int) = cents(base) * leverage / 100.0

// A sizing multiplier changes the requested notional once. No account setting changes.
internal data class LeveragedSize(val sizingUsd: Double, val leverage: Int) {
    val usd = positionValue(sizingUsd, leverage)
    init {
        require(leverage > 1 && validAmount(usd, paper = true))
    }

    fun matches(response: JSONObject) = response.integer("leverage") == leverage.toLong() &&
        response.number("sizingUsd") == sizingUsd
}

internal fun JSONObject.paperSizing(): LeveragedSize? {
    if (opt("mode") != "paper") return null
    val multiple = integer("leverage")?.takeIf { it in 2L..1_000_000L }?.toInt() ?: return null
    val base = number("sizingUsd") ?: return null
    if (cents(base) !in 1..100_000_000L / multiple) return null
    return LeveragedSize(base, multiple)
}

internal fun Ticket.confirmedBy(response: JSONObject) = paper && !(response.opt("id") as? String).isNullOrBlank() &&
    (sizing == null || sizing.matches(response))

internal fun adverseMove(usd: Double) = -usd / 100.0

internal fun Exposure.exceeds(sizing: LeveragedSize?) =
    sizing != null && loss > BigDecimal.valueOf(sizing.sizingUsd)

internal data class LeverageTier(val maxLeverage: Long, val maxSizeBaseLots: Long)

internal data class SizingConfig(
    val symbol: String, val asOf: Long, val baseLotsDecimals: Int, val tiers: List<LeverageTier>,
) {
    val expires get() = asOf + SIZING_TTL
    fun current(market: String, now: Long) = symbol == market && asOf > 0 && now in (asOf - 5_000) until expires

    // Phoenix getLeverageConstant interpolates between successive lot bounds, then truncates.
    fun leverageAtLots(absoluteLots: Long): Long {
        if (absoluteLots !in 0..SAFE_INTEGER) return 1
        var previous: LeverageTier? = null
        for (tier in tiers) {
            if (absoluteLots <= tier.maxSizeBaseLots) {
                if (previous == null) return tier.maxLeverage
                val fraction = (absoluteLots - previous.maxSizeBaseLots).toDouble() /
                    (tier.maxSizeBaseLots - previous.maxSizeBaseLots)
                return (previous.maxLeverage + fraction * (tier.maxLeverage - previous.maxLeverage)).toLong()
            }
            previous = tier
        }
        return 1
    }

    fun acceptsLots(multiplier: Int, lots: Long, side: String, netBaseLots: Long): Boolean {
        if (lots !in 1..SAFE_INTEGER || netBaseLots !in -SAFE_INTEGER..SAFE_INTEGER) return false
        val resulting = netBaseLots + if (side == "Long") lots else -lots
        return multiplier <= leverageAtLots(abs(resulting))
    }

    fun allowed(base: Double, multiplier: Int, entry: Double, side: String, live: Boolean, netBaseLots: Long = 0): Boolean {
        val baseCents = cents(base)
        if (baseCents == 0L || multiplier < 1 || !entry.isFinite() || entry <= 0 ||
            side != "Long" && side != "Short") return false
        val usd = baseCents * multiplier / 100.0
        if (!validAmount(usd, paper = !live)) return false
        val lots = usd / entry * 10.0.pow(baseLotsDecimals)
        return if (live) acceptsLots(multiplier, floor(lots).toLong(), side, netBaseLots)
            else acceptsLots(multiplier, ceil(lots).toLong(), side, 0)
    }

    fun marketLotIssue(
        prices: MarketEntry, usd: Double, multiplier: Int, side: String, netBaseLots: Long, actualLots: Long? = null,
    ): String? {
        val lots = prices.lots(usd)
        if (lots < 1) return "Increase the position value to cover at least one Phoenix lot."
        if (actualLots != null && actualLots != lots) return "The Phoenix quantity changed. Review the latest size."
        return if (acceptsLots(multiplier, lots, side, netBaseLots)) null else OVER_TIER
    }

    fun maxLeverage(
        base: Double, entry: Double, side: String, live: Boolean, netBaseLots: Long = 0, market: Boolean = false,
    ): Int {
        val baseCents = cents(base)
        if (baseCents == 0L || !entry.isFinite() || entry <= 0) return 1
        val cap = (if (live) 10_000_000L else 100_000_000L) / baseCents
        val top = minOf(tiers.first().maxLeverage, cap).toInt()
        // An opposite-side order can reduce or reverse an existing position.
        // Each candidate must pass independently, including a hand-entered value below Max.
        if (market) {
            val prices = marketEntry(symbol, side, entry) ?: return 1
            for (x in top downTo 2) {
                if (marketLotIssue(prices, baseCents * x / 100.0, x, side, netBaseLots) == null) return x
            }
        } else for (x in top downTo 2) if (allowed(base, x, entry, side, live, netBaseLots)) return x
        return 1
    }
}

internal fun JSONObject.sizingConfig(symbol: String, now: Long): SizingConfig? {
    val market = phoenixMarkets[symbol] ?: return null
    if (opt("symbol") != symbol || integer("baseLotsDecimals") != market.lotDecimals.toLong()) return null
    val asOf = integer("asOf") ?: return null
    val rows = optJSONArray("tiers") ?: return null
    if (rows.length() == 0) return null
    val tiers = mutableListOf<LeverageTier>()
    for (index in 0 until rows.length()) {
        val row = rows.optJSONObject(index) ?: return null
        val max = row.integer("maxLeverage") ?: return null
        val size = row.integer("maxSizeBaseLots") ?: return null
        val previous = tiers.lastOrNull()
        if (max < 1 || max > (previous?.maxLeverage ?: SAFE_INTEGER) || size <= (previous?.maxSizeBaseLots ?: 0)) return null
        tiers += LeverageTier(max, size)
    }
    return SizingConfig(symbol, asOf, market.lotDecimals, tiers).takeIf { it.current(symbol, now) }
}

// Private, transient account data. Never persist it in a Room, Position, attempt or notification.
internal data class CrossExposure(
    val symbol: String, val asOf: Long, val collateralUsd: Double,
    val grossUsd: Double, val netUsd: Double, val netBaseLots: Long,
) {
    val expires get() = asOf + EXPOSURE_TTL
    fun current(market: String, now: Long) = symbol == market && asOf > 0 && now in (asOf - 5_000) until expires
    val currentRatio get() = grossUsd / collateralUsd
    fun afterFill(side: String, usd: Double): Double {
        val signedOrder = if (side == "Long") usd else -usd
        return (grossUsd - abs(netUsd) + abs(netUsd + signedOrder)) / collateralUsd
    }
}

internal fun JSONObject.crossExposure(symbol: String, now: Long): CrossExposure? {
    if (opt("symbol") != symbol) return null
    val value = CrossExposure(symbol, integer("asOf") ?: return null, number("collateralUsd") ?: return null,
        number("grossUsd") ?: return null, number("netUsd") ?: return null, integer("netBaseLots") ?: return null)
    with(value) {
        if (!current(symbol, now) || collateralUsd <= 0 || grossUsd < abs(netUsd) ||
            !((grossUsd + 100_000.0) / collateralUsd).isFinite() ||
            (netBaseLots > 0) != (netUsd > 0) || (netBaseLots < 0) != (netUsd < 0)) return null
    }
    return value
}

internal const val CONFIG_REQUIRED = "Fresh Phoenix size limits are unavailable. Use 1x or wait for a refresh."
internal const val EXPOSURE_REQUIRED = "Fresh cross margin data is unavailable. Use 1x or wait for a refresh."
internal const val OVER_COLLATERAL = "Your sizing amount exceeds your effective cross collateral."
internal const val OVER_TIER = "This leverage is unavailable for the resulting position. Adjust your size or leverage."

internal fun LeveragedSize.limitIssue(
    config: SizingConfig?, account: CrossExposure?, symbol: String, side: String, paper: Boolean,
    entry: Double, now: Long, actualLots: Long? = null,
): String? {
    if (config == null || !config.current(symbol, now)) return CONFIG_REQUIRED
    if (!paper) {
        if (account == null || !account.current(symbol, now)) return EXPOSURE_REQUIRED
        if (sizingUsd > account.collateralUsd) return OVER_COLLATERAL
    }
    val net = if (paper) 0L else requireNotNull(account).netBaseLots
    val fits = if (actualLots != null) config.acceptsLots(leverage, actualLots, side, net)
        else config.allowed(sizingUsd, leverage, entry, side, !paper, net)
    return if (fits) null else OVER_TIER
}

internal const val MARKET_CONFIG_REQUIRED = "Fresh Phoenix size limits are required for every market order."
internal const val MARKET_EXPOSURE_REQUIRED = "A fresh Phoenix cross account is required for every market order."

internal fun marketSizingIssue(
    config: SizingConfig?, account: CrossExposure?, symbol: String, side: String, base: Double, now: Long,
) = when {
    config == null || !config.current(symbol, now) -> MARKET_CONFIG_REQUIRED
    account == null || !account.current(symbol, now) -> MARKET_EXPOSURE_REQUIRED
    side == "Long" && account.netBaseLots < 0L || side == "Short" && account.netBaseLots > 0L -> OPPOSITE_POSITION
    base > account.collateralUsd -> OVER_COLLATERAL
    else -> null
}

internal fun Ticket.sizingIssue(
    config: SizingConfig?, account: CrossExposure?, entry: Double, now: Long, actualLots: Long? = null,
): String? {
    if (!market) return sizing?.limitIssue(config, account, symbol, side, paper, entry, now, actualLots)
    marketSizingIssue(config, account, symbol, side, sizing?.sizingUsd ?: usd, now)?.let { return it }
    val prices = marketEntry(symbol, side, levels?.entry) ?: return STALE_MARK
    return requireNotNull(config).marketLotIssue(prices, usd, sizing?.leverage ?: 1, side,
        requireNotNull(account).netBaseLots, actualLots)
}

internal fun Ticket.checkSizing(config: SizingConfig?, account: CrossExposure?, entry: Double, now: Long,
                                actualLots: Long? = null) {
    sizingIssue(config, account, entry, now, actualLots)?.let { throw IllegalArgumentException(it) }
}

internal data class LivePreview(
    val ticket: Ticket, val order: Order, val config: SizingConfig?, val account: CrossExposure?,
) {
    val notional get() = order.market.units(order.baseLots) * order.market.price(order.entryTicks)
    val expires get() = if (!ticket.requiresExposure) order.expires
        else minOf(order.expires, config?.expires ?: 0L, account?.expires ?: 0L)

    fun checkTime(now: Long = System.currentTimeMillis()) {
        require(order.execution == ticket.execution) { "Phoenix returned a different order type." }
        order.checkTime(now)
        ticket.checkSizing(config, account, order.entry, now, order.baseLots)
    }
}

internal fun JSONObject.checkedPreview(
    address: String, ticket: Ticket, config: SizingConfig?, estimate: CrossExposure?,
    now: Long = System.currentTimeMillis(),
): LivePreview {
    require(!ticket.paper)
    if (ticket.market) require(opt("execution") == "market") {
        "This server did not return a protected Phoenix market order. No wallet request sent."
    }
    val levels = requireNotNull(ticket.levels)
    val order = checkedOrder(address, ticket.symbol, ticket.side, levels, ticket.usd, now, execution = ticket.execution)
    order.exposure().checkBudget(ticket.riskUsd)
    if (ticket.sizing != null) {
        require(ticket.sizing.matches(this)) { "Phoenix returned different sizing. Request a new preview." }
    } else {
        require(!has("sizingUsd") && !has("leverage")) { "Unexpected leverage. Request a new preview." }
    }
    // A previous estimate must never stand in for the server's own market-order snapshot.
    val account = if (ticket.requiresExposure) optJSONObject("exposure")?.crossExposure(ticket.symbol, now)
        else estimate?.takeIf { it.current(ticket.symbol, now) }
    ticket.checkSizing(config, account, levels.entry, now)
    return LivePreview(ticket, order, config, account).also { it.checkTime(now) }
}
