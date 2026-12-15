package app.trigger.seeker

import org.json.JSONObject

// Each sampled account contributes one vote, regardless of its position size.
internal data class AccountSplit(
    val long: Int, val short: Int, val hyperliquid: Int, val phoenix: Int,
    val observed: Long, val expiresAt: Long,
) {
    val total get() = long + short
    val longPercent get() = Math.round(100.0 * long / total).toInt()
    val shortPercent get() = 100 - longPercent
    val description get() = "$longPercent% long, $shortPercent% short, $total sampled accounts"
    fun current(now: Long) = observed <= now + 5_000L && now < expiresAt
}

internal sealed interface CallerPosition {
    data object Checking : CallerPosition
    data object Unavailable : CallerPosition
    sealed interface Observed : CallerPosition {
        val observed: Long
        val expiresAt: Long
    }
    data class Flat(override val observed: Long, override val expiresAt: Long) : Observed
    data class Open(
        override val observed: Long, override val expiresAt: Long,
        val side: String, val size: Double, val usd: Double, val entry: Double,
        val leverage: Int?, val pnl: Double?,
    ) : Observed
}

private val setupNames = setOf("Breakout", "Pullback", "Reversal", "Momentum")
internal data class CalloutSetup(val name: String, val side: String)
internal data class CalloutContext(
    val symbol: String, val change: Double?, val setups: List<CalloutSetup>?,
    val split: AccountSplit?, val expiresAt: Long,
) {
    // Compare the current position only. Posts have no inferred direction.
    fun alignment(position: CallerPosition?): String? {
        if (position !is CallerPosition.Open || setups.isNullOrEmpty()) return null
        return when (setups.count { it.side == position.side }) {
            0 -> "Opposite"
            setups.size -> "Aligned"
            else -> "Mixed"
        }
    }

    fun comparison(position: CallerPosition?): String? {
        if (position !is CallerPosition.Open) return null
        val long = position.side == "Long"
        val move = when {
            change == null || change == 0.0 -> null
            long == (change > 0) -> "With the 24h move"
            else -> "Against the 24h move"
        }
        val accounts = when {
            split == null || split.total < 5 -> null
            split.long == split.short -> "Even split"
            long == (split.long > split.short) -> "With the account majority"
            else -> "Against the account majority"
        }
        return listOfNotNull(move, accounts).joinToString(" · ").takeIf { it.isNotEmpty() }
    }
}

private fun JSONObject.finite(key: String) = (opt(key) as? Number)?.toDouble()
    ?.takeIf { kotlin.math.abs(it) <= 9_007_199_254_740_991.0 }
internal fun JSONObject.positiveAmount(key: String) = finite(key)?.takeIf { it > 0.0 }
private fun JSONObject.count(key: String) = finite(key)
    ?.takeIf { it in 0.0..1_000.0 && it % 1 == 0.0 }?.toInt()
private fun JSONObject.side() = (opt("side") as? String)?.takeIf { it == "Long" || it == "Short" }

internal fun JSONObject.accountSplit(now: Long): AccountSplit? {
    val row = optJSONObject("split") ?: return null
    val sample = AccountSplit(row.count("long") ?: return null, row.count("short") ?: return null,
        row.count("hyperliquid") ?: return null, row.count("phoenix") ?: return null,
        row.timestamp("observed"), row.timestamp("expiresAt"))
    return sample.takeIf { it.total in 3..1_000 && it.total == it.hyperliquid + it.phoenix &&
        it.observed > 0 && it.expiresAt - it.observed in 1..300_000L && it.current(now) }
}

internal fun JSONObject.callerPosition(now: Long): CallerPosition {
    val status = opt("status") as? String
    if (status == "checking") return CallerPosition.Checking
    val unknown = CallerPosition.Unavailable
    val observed = timestamp("observed")
    val until = timestamp("expiresAt")
    if (observed !in 1..now + 5_000L || until - observed !in 1..90_000L || until <= now) return unknown
    return when (status) {
        "flat" -> CallerPosition.Flat(observed, until)
        "open" -> CallerPosition.Open(observed, until, side() ?: return unknown,
            positiveAmount("size") ?: return unknown, positiveAmount("usd") ?: return unknown,
            positiveAmount("entry") ?: return unknown,
            positiveAmount("leverage")?.takeIf { it <= 1_000 && it % 1 == 0.0 }?.toInt(),
            finite("pnl"))
        else -> unknown
    }
}

private fun JSONObject.calloutSetups(): List<CalloutSetup>? {
    val rows = optJSONArray("setups") ?: return null
    if (rows.length() > setupNames.size) return null
    // Discard the whole comparison on malformed data. Dropping one side
    // could make conflicting setups look unanimous.
    return List(rows.length()) { index ->
        val row = rows.optJSONObject(index) ?: return null
        val name = (row.opt("name") as? String)?.takeIf { it in setupNames } ?: return null
        CalloutSetup(name, row.side() ?: return null)
    }.takeIf { plans -> plans.distinctBy { it.name }.size == plans.size }
}

internal fun JSONObject.calloutContext(symbol: String, now: Long): CalloutContext? {
    val until = timestamp("expiresAt")
    if (opt("symbol") != symbol || until <= now || until > now + 155_000L) return null
    return CalloutContext(symbol, finite("change")?.takeIf { it >= -100.0 }, calloutSetups(),
        accountSplit(now), until)
}

// Position checks, account samples, technical setups and posts can all
// expire independently while the network is slow or the sheet is open.
internal fun Callout.forDisplay(now: Long): Callout {
    val visible = if (position is CallerPosition.Observed &&
        (position.observed > now + 5_000L || position.expiresAt <= now)) CallerPosition.Unavailable else position
    val comparison = context?.takeIf { it.expiresAt > now && it.expiresAt <= now + 155_000L }
        ?.let { if (it.split?.current(now) == false) it.copy(split = null) else it }
    return if (visible === position && comparison === context) this
    else copy(position = visible, context = comparison)
}

internal fun Callout.nextExpiry(now: Long): Long {
    var next = expiresAt
    fun check(at: Long?) { if (at != null && at > now) next = minOf(next, at) }
    check((position as? CallerPosition.Observed)?.expiresAt)
    check(context?.expiresAt)
    check(context?.split?.expiresAt)
    return next
}
