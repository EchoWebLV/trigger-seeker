package app.trigger.seeker

import com.solana.mobilewalletadapter.common.util.Base58
import org.json.JSONObject

internal data class SolanaPool(
    val mint: String, val pool: String, val symbol: String, val name: String, val price: Double,
    val change: Double?, val volume: Double?, val liquidity: Double?, val buys: Long?, val sells: Long?,
)
internal data class SolanaFeed(val items: List<SolanaPool>, val updated: Long, val stale: Boolean)

private val address = Regex("[1-9A-HJ-NP-Za-km-z]{32,44}")
internal fun isSolanaKey(key: String) = address.matches(key) && runCatching { Base58.decode(key).size == 32 }.getOrDefault(false)

internal fun poolUrl(pool: String) =
    if (isSolanaKey(pool)) "https://www.geckoterminal.com/solana/pools/$pool" else null

private val controls = Regex("[\\p{Cc}\\p{Cf}]")
private fun JSONObject.label(key: String, limit: Int) =
    (opt(key) as? String).orEmpty().replace(controls, "").trim().take(limit).ifBlank { "Unknown" }

private fun JSONObject.number(key: String): Double? = (opt(key) as? Number)?.toDouble()
    ?.takeIf { it.isFinite() && (key == "change" || it >= 0.0) }

private fun JSONObject.count(key: String) = number(key)?.takeIf { it % 1 == 0.0 && it < Long.MAX_VALUE }?.toLong()

internal fun JSONObject.solanaFeed(mint: String): SolanaFeed {
    val rows = getJSONArray("items")
    val valid = (0 until rows.length()).mapNotNull { i ->
        val item = rows.optJSONObject(i) ?: return@mapNotNull null
        val token = item.optString("mint")
        val pool = item.optString("pool")
        if ((mint.isNotEmpty() && mint != token) || !isSolanaKey(token) || !isSolanaKey(pool)) return@mapNotNull null
        val price = item.number("price")?.takeIf { it > 0.0 } ?: return@mapNotNull null
        SolanaPool(token, pool, item.label("symbol", 20), item.label("name", 70), price,
            item.number("change"), item.number("volume"), item.number("liquidity"), item.count("buys"), item.count("sells"))
    }.distinctBy { it.mint }
    return SolanaFeed(valid, getLong("updated"), getBoolean("stale"))
}

// Public, research-only endpoint. Never send a viewer token or resolve a symbol as a trade market.
internal suspend fun fetchPools(origin: String, mint: String): SolanaFeed {
    require(mint.isEmpty() || isSolanaKey(mint))
    val path = if (mint.isEmpty()) "solana" else "solana?mint=" + segment(mint)
    return Api(origin).get(path).solanaFeed(mint)
}
