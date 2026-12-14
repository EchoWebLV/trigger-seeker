package app.trigger.seeker

import org.json.JSONObject

internal val copyVenues = listOf("Phoenix", "Hyperliquid")
internal fun copyVenuesFor(symbol: String) =
    if (phoenixMarkets[symbol]?.hasHyperliquid == false) listOf("Phoenix") else copyVenues
private val evmWallet = Regex("0x[0-9a-fA-F]{40}")
private val unsafeLabel = Regex("[\\p{Cc}\\p{Cf}]")
private const val COPY_TTL = 120_000L

// One version of one position. Neither an address nor an instrument alone
// identifies a trade. A later position must never inherit the old review.
data class CopySource(
    val id: String, val venue: String, val wallet: String, val symbol: String, val side: String,
    val entry: Double, val usd: Double, val opened: Long, val observed: Long,
    val context: String, val change: String, val thesis: String, val authorId: String,
    val authorName: String, val following: Boolean,
) {
    fun recent(now: Long) = observed > 0L && observed in (now - COPY_TTL + 1)..now

    fun canCopy(room: Room?, now: Long) = recent(now) && room != null &&
        room.market.symbol == symbol && room.hasFreshQuote(now)

    fun checkPath() = "copy-check/${segment(symbol)}?id=${segment(id)}"
}

internal data class CopyFeed(
    val symbol: String, val updated: Long, val items: List<CopySource>, val unavailable: List<String>,
) {
    fun visible(venue: String, now: Long) = items.filter {
        (venue == "All" || venue == it.venue) && (it.following || it.recent(now))
    }
}

private fun JSONObject.copyText(key: String, max: Int = 500) =
    (opt(key) as? String).orEmpty().replace(unsafeLabel, " ").trim().take(max)

private fun JSONObject.copySource(symbol: String): CopySource? {
    val id = opt("id") as? String ?: return null
    if (id.isBlank() || id.length > 512 || unsafeLabel.containsMatchIn(id) || opt("symbol") != symbol) return null
    val venue = optString("venue")
    val wallet = optString("wallet")
    when (venue) {
        "Phoenix" -> if (!isSolanaKey(wallet)) return null
        "Hyperliquid" -> if (!evmWallet.matches(wallet)) return null
        else -> return null
    }
    val side = optString("side")
    if (side != "Long" && side != "Short") return null
    val entry = (opt("entry") as? Number)?.toDouble() ?: return null
    val usd = (opt("usd") as? Number)?.toDouble() ?: return null
    val observed = (opt("observed") as? Number)?.toLong() ?: return null
    val opened = (opt("opened") as? Number)?.toLong() ?: return null
    if (!entry.isFinite() || entry <= 0 || !usd.isFinite() || usd <= 0 ||
        observed <= 0 || opened !in 0L..(observed + 5_000L)) return null
    return CopySource(id, venue, wallet, symbol, side, entry, usd, opened, observed,
        copyText("context"), copyText("change", 120), copyText("thesis", 1200),
        copyText("authorId", 120), copyText("authorName", 60), opt("following") == true)
}

internal fun JSONObject.copyFeed(symbol: String): CopyFeed {
    require(symbol in phoenixMarkets && opt("symbol") == symbol) { "Unexpected market. Refresh Copy Trade." }
    val rows = getJSONArray("items")
    val parsed = (0 until rows.length()).mapNotNull { rows.optJSONObject(it)?.copySource(symbol) }
    val grouped = parsed.groupBy { it.id }
    val unique = parsed.filter { grouped[it.id]?.size == 1 }
    val unavailable = getJSONArray("unavailable")
    val venues = (0 until unavailable.length()).map { unavailable.optString(it) }
        .filter { it in copyVenues }.distinct()
    return CopyFeed(symbol, getLong("updated"), unique, venues)
}

internal const val COPY_CHANGED = "The source position changed or expired. Refresh Copy Trade and review again."

// Obtain the check while Trigger is in the foreground. Fail closed if wallet
// authorization outlasts this proof, just as we do for the Phoenix mark.
internal data class CopyProof(val copyId: String, val checked: Long) {
    fun current(source: CopySource, now: Long) =
        copyId == source.id && checked > 0 && checked in (now - 19_999L)..now && source.recent(now)
}

internal fun JSONObject.copyProof(source: CopySource, now: Long): CopyProof {
    require(opt("ok") == true && source.recent(now)) { COPY_CHANGED }
    return CopyProof(source.id, now)
}

// A copy starts at the user's own Phoenix limit, never at the source entry.
// Snap to a non-crossing tick while preserving the explicit editable input.
internal fun CopySource.passiveInput(quote: Market?) = passiveInput(quote, symbol, side)

internal fun passiveInput(quote: Market?, symbol: String, side: String): String {
    if (quote == null || quote.symbol != symbol || !quote.liveEnabled || quote.stale ||
        quote.mark <= 0 || !quote.mark.isFinite()) return ""
    val market = phoenixMarkets[symbol] ?: return ""
    val mode = if (side == "Long") java.math.RoundingMode.FLOOR else java.math.RoundingMode.CEILING
    val ticks = runCatching { market.ticks(quote.mark, mode) }.getOrNull()?.takeIf { it > 0 } ?: return ""
    return market.price(ticks).stripTrailingZeros().toPlainString()
}
