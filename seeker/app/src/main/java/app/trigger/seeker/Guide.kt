package app.trigger.seeker

import org.json.JSONObject
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import kotlin.math.abs

// Keep estimates in the response that supplied them. A refresh can change a guide
// without changing the identity of a setup, news card or pending ticket.
data class LeverageGuide(
    val strength: String, val leverage: Int?, val reason: String, val stopPct: Double,
    val cap: String?, val expires: Long,
) {
    internal fun current(now: Long) = expires - now in 1..65_000L

    internal val capText get() = when (cap) {
        "stop" -> "Limited by stop distance"
        "market" -> "Limited by Phoenix size tiers"
        "both" -> "Limited by stop distance and Phoenix size tiers"
        else -> null
    }

    internal val lossText get() = leverage?.let {
        val loss = it * stopPct
        val pct = if (loss < 0.01) "<0.01%" else percent(loss, 2)
        "Est. loss at stop · $pct of sizing amount before fees and slippage."
    }
}

private val invalidReason = Regex("[\\p{Cc}\\p{Cf}]")
private val stopPrecision = MathContext(12, RoundingMode.HALF_UP)

internal fun JSONObject.leverageGuide(setup: Setup, spot: Double): LeverageGuide? {
    val guide = optJSONObject("leverageGuide") ?: return null
    if (!setup.tradable || opt("signalId") !is String || setup.signalId.isBlank() ||
        timestamp("started") == 0L || timestamp("expires") == 0L ||
        listOf("entry", "limit", "stop", "target").any { opt(it) !is Number } ||
        !Levels(spot, setup.stop, setup.target).valid(setup.side) ||
        !Levels(setup.limit, setup.stop, setup.target).valid(setup.side) ||
        (if (setup.side == "Long") setup.limit > setup.entry else setup.limit < setup.entry)) return null

    val strength = guide.opt("strength") as? String ?: return null
    val band = when (strength) {
        "Base" -> 3..4
        "Moderate" -> 5..6
        "Strong" -> 7..8
        "Very strong" -> 9..10
        else -> return null
    }
    val reason = (guide.opt("reason") as? String)?.trim() ?: return null
    if (reason.isEmpty() || reason.length > 200 || invalidReason.containsMatchIn(reason)) return null
    val expires = guide.timestamp("expires")
    if (expires <= setup.started || expires > setup.expires) return null
    val stopPct = (guide.opt("stopPct") as? Number)?.toDouble() ?: return null
    fun distance(price: Double) = 100 * abs(price - setup.stop) / price
    // The setup entry is rounded. Include the full spot and normalize once
    // to the server's 12 significant digits before applying the 6% threshold.
    val maximum = maxOf(distance(setup.entry), distance(spot), distance(setup.limit))
    if (!maximum.isFinite() || maximum <= 0 || !stopPct.isFinite() || stopPct <= 0) return null
    val normalized = BigDecimal(maximum, stopPrecision).toDouble()
    if (abs(stopPct - normalized) > 2 * Math.ulp(normalized)) return null
    if (!guide.has("cap") || !guide.has("leverage")) return null
    val cap = if (guide.isNull("cap")) null else guide.opt("cap") as? String ?: return null
    if (cap != null && cap !in listOf("stop", "market", "both")) return null
    val leverage = if (guide.isNull("leverage")) {
        if (cap == null) return null
        null
    } else {
        val value = (guide.opt("leverage") as? Number)?.toDouble() ?: return null
        val multiple = value.toInt()
        if (value != multiple.toDouble() || multiple !in 3..10 ||
            (if (cap == null) multiple !in band else multiple >= band.last) ||
            // Repeating percentages such as 6 / 7 round slightly above 6% at 7×.
            maxOf(stopPct, normalized) * multiple > 6.0 + 1e-10) return null
        multiple
    }
    return LeverageGuide(strength, leverage, reason, stopPct, cap, expires)
}

internal fun Opportunities.guideFor(item: Opportunity, market: Market?, now: Long): LeverageGuide? {
    if (scanned <= 0 || updated <= 0 || now - updated !in 0..SCAN_WINDOW ||
        market?.symbol != item.symbol || !market.canReviewPhoenix(item.setup, now) ||
        !item.destination().valid || !item.price.isFinite() || abs(item.price / item.setup.entry - 1) >= 1e-6) return null
    return leverageGuides[item.setup]?.takeIf { it.current(now) }
}

// A tap must still refer to the displayed suggestion, amount and venue.
// Candidate validation uses the same individual tier check as a typed value.
internal data class GuideChoice(
    val setup: Setup, val guide: LeverageGuide, val sizing: LeveragedSize, val paper: Boolean,
    val marketMark: Double? = null, val replay: Score? = setup.score,
)

internal fun TicketDraft.guideChoice(
    room: Room?, limits: TicketLimits, spot: Double?, balance: PhoenixAccount?, wallet: String?, now: Long,
): GuideChoice? {
    val setup = page.setup ?: return null
    if (byRisk || page.source != null || side != setup.side || stop.toDoubleOrNull() != setup.stop ||
        target.toDoubleOrNull() != setup.target || room == null) return null
    val latest = SignalTarget(symbol, setup.discussion.id, setup.signalId).match(room, now) ?: return null
    if (!setup.stillTriggered(latest) || !isMarket && latest.limit != setup.limit) return null
    val guide = room.leverageGuides[latest]?.takeIf { it.current(now) } ?: return null
    val multiple = guide.leverage ?: return null
    val quote = room.market
    if (!quote.canReviewPhoenix(latest, now) || abs(quote.price / latest.entry - 1) >= 1e-6 ||
        quote.markTime <= 0 || now - quote.markTime !in 0 until 20_000L) return null
    if (!isMarket && Levels(setup.limit, setup.stop, setup.target).phoenixIssue(symbol, setup, quote.mark) != null)
        return null

    val base = amount.toDoubleOrNull() ?: return null
    if (!validAmount(positionValue(base, multiple), paper)) return null
    if (!paper && (wallet.isNullOrBlank() || balance?.current(wallet, now) != true || !balance.funded(base))) return null
    val sizing = LeveragedSize(base, multiple)
    val entry = when {
        paper -> spot?.takeIf { it == quote.price } ?: return null
        isMarket -> quote.mark
        else -> setup.limit
    }
    if (!isMarket) {
        if (sizing.limitIssue(limits.config, limits.account, symbol, side, paper, entry, now) != null) return null
        return GuideChoice(setup, guide, sizing, paper, replay = latest.score)
    }
    if (Levels(entry, setup.stop, setup.target).marketIssue(symbol, side, quote, now) != null ||
        marketSizingIssue(limits.config, limits.account, symbol, side, base, now) != null ||
        balance?.marketPositionIssue(symbol, side, limits.account) != null) return null
    val prices = marketEntry(symbol, side, entry) ?: return null
    val reference = prices.reference.toDouble()
    val stopPct = maxOf(guide.stopPct, 100 * abs(reference - setup.stop) / reference)
    if (multiple * stopPct > 6.0 + 1e-10 ||
        requireNotNull(limits.config).marketLotIssue(prices, sizing.usd, multiple, side,
            requireNotNull(limits.account).netBaseLots) != null) return null
    return GuideChoice(setup, guide.copy(stopPct = stopPct), sizing, false, entry, latest.score)
}

internal fun TicketDraft.useGuide(displayed: GuideChoice, current: GuideChoice?) {
    if (displayed == current && displayed.setup == page.setup) leverage = displayed.sizing.leverage.toString()
}
