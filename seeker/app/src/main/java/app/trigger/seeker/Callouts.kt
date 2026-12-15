package app.trigger.seeker

import org.json.JSONObject

// The comment and independent Hyperliquid account check have separate lifetimes.
// A ticker alone cannot link an arbitrary token to a supported market.
internal data class Callout(
    val id: String, val author: String, val text: String, val ticker: String, val symbol: String?,
    val network: String, val mint: String, val perp: Boolean, val at: Long, val expiresAt: Long,
    val avatar: String? = null, val postedUsd: Double? = null,
    val position: CallerPosition? = null, val context: CalloutContext? = null,
) {
    val url get() = "https://pump.fun/callouts/$mint/${id.removePrefix("pump:")}"
    fun current(now: Long) = now - at in -5_000L until UTC_DAY && now < expiresAt
}

internal data class CalloutFeed(val updated: Long, val expiresAt: Long, val items: List<Callout>) {
    fun current(now: Long) = updated <= now + 5_000L && now < expiresAt
    fun pollDelay() = if (items.any { it.position == CallerPosition.Checking }) 5_000L else 30_000L

    fun mostDiscussed(now: Long) = select(now, null, false).mapNotNull { it.symbol }
        .groupingBy { it }.eachCount().entries
        .sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key })
        .take(8)

    fun select(now: Long, market: String?, allPosts: Boolean, query: String = ""): List<Callout> {
        if (!current(now)) return emptyList()
        val term = query.trim()
        return items.filter { post ->
            val matches = when {
                market != null -> post.symbol == market
                allPosts -> true
                else -> post.symbol != null
            }
            matches && post.current(now) && (term.isEmpty() ||
                listOf(post.author, post.text, post.ticker, post.mint).any { it.contains(term, ignoreCase = true) })
        }.map { it.forDisplay(now) }
    }

    // Drop individual posts and then the whole sample at their own deadlines,
    // even if the request for a newer snapshot is still in flight.
    fun nextChange(now: Long): Long {
        if (!current(now)) return 15_000L
        val next = items.filter { it.expiresAt > now }.minOfOrNull { it.nextExpiry(now) } ?: expiresAt
        return minOf(15_000L, next - now, expiresAt - now)
    }
}

private val pumpId = Regex("pump:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
private val perpMint = Regex("[a-zA-Z0-9][a-zA-Z0-9:_-]{0,47}")
private val solanaMint = Regex("[1-9A-HJ-NP-Za-km-z]{32,44}")
private val evmMint = Regex("0x[0-9a-fA-F]{40}")
private val tokenNetworks = setOf("Solana", "BSC", "Base", "Robinhood", "Ethereum", "Elysium", "Arc", "Monad")
private val invalidText = Regex("[\\p{Cc}\\p{Cf}]")

private fun JSONObject.calloutText(key: String, limit: Int) = (opt(key) as? String)
    ?.takeIf { it.length <= limit && it.isNotBlank() && !invalidText.containsMatchIn(it) }

internal fun JSONObject.callout(checked: Long, now: Long = checked): Callout? {
    val id = (opt("id") as? String)?.takeIf { pumpId.matches(it) } ?: return null
    val mint = opt("mint") as? String ?: return null
    val ticker = calloutText("ticker", 24) ?: return null
    val network = opt("network") as? String ?: return null
    val value = opt("symbol") ?: return null
    val symbol = if (value === JSONObject.NULL) null else value as? String ?: return null
    val perp = when (opt("asset") as? String ?: return null) {
        "perp" -> {
            if (network != "Hyperliquid" || !perpMint.matches(mint) || ticker != mint.substringAfterLast(':')) return null
            if (symbol != null) {
                val market = phoenixMarkets[symbol]?.takeIf { it.hasHyperliquid } ?: return null
                val exactMint = if (market.category == "Crypto") symbol else "xyz:$symbol"
                if (symbol != ticker || mint != exactMint) return null
            }
            true
        }
        "token" -> {
            val validMint = if (network == "Solana") solanaMint else evmMint
            if (symbol != null || network !in tokenNetworks || !validMint.matches(mint)) return null
            false
        }
        else -> return null
    }
    val at = timestamp("at")
    val expiresAt = minOf(timestamp("expiresAt"), at + UTC_DAY)
    if (expiresAt > checked + 90_000L) return null
    val post = Callout(id, calloutText("author", 48) ?: return null, calloutText("text", 560) ?: return null,
        ticker, symbol, network, mint, perp, at, expiresAt,
        avatar = (opt("avatar") as? String)?.takeIf { avatarPath.matches(it) },
        postedUsd = if (perp) positiveAmount("postedUsd") else null,
        position = if (perp) optJSONObject("position")?.callerPosition(now) else null,
        context = symbol?.let { optJSONObject("context")?.calloutContext(it, now) })
    return post.takeIf { at > 0L && it.current(checked) && opt("url") == it.url }
}

internal fun JSONObject.calloutFeed(now: Long): CalloutFeed? {
    val checked = timestamp("updated")
    val expiresAt = timestamp("expiresAt")
    if (opt("status") != "ready" || checked !in 1..(now + 5_000L) ||
        expiresAt <= now || expiresAt > checked + 90_000L) return null
    val rows = optJSONArray("items") ?: return null
    val items = (0 until minOf(rows.length(), 200)).mapNotNull { rows.optJSONObject(it)?.callout(checked, now) }
        .distinctBy { it.id }.sortedByDescending { it.at }
    return CalloutFeed(checked, expiresAt, items)
}
