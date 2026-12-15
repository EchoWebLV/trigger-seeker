package app.trigger.seeker

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs

const val LOCAL = "http://127.0.0.1:8787"
val reactions = listOf("🔥", "🐂", "🐻", "👀", "❤️", "🤝")
val ranges = listOf("1D", "1W", "1M")
internal val marketFilters = listOf("All", "Crypto", "Stocks", "ETFs", "Commodities")
internal fun categoryOf(symbol: String) = phoenixMarkets[symbol]?.category ?: "Crypto"
internal fun isTokenized(symbol: String) = categoryOf(symbol) != "Crypto"
internal fun quoteName(symbol: String) = if (isTokenized(symbol)) "Tokenized reference" else "Spot"

internal data class ChartRange(val displayed: String, val requested: String = displayed) {
    fun completed(interval: String, success: Boolean) = when {
        interval != requested -> this
        success -> ChartRange(interval)
        else -> ChartRange(displayed)
    }
}

data class User(val id: String, val name: String, val address: String) {
    val wallet get() = address.isNotBlank()
}
data class Market(
    val symbol: String, val name: String, val price: Double, val change: Double,
    val volume: Double, val mark: Double, val funding: Double, val interest: Double, val spark: List<Double>,
    val markTime: Long = 0,
    val category: String = categoryOf(symbol),
    val liveEnabled: Boolean = category == "Crypto" && phoenixMarkets[symbol]?.liveEnabled == true,
    val liveReason: String = "",
    val stale: Boolean = false,
    val updated: Long = 0,
    val fetchedAt: Long? = null,
) {
    val tokenized get() = category != "Crypto"
    val paperOnlyReason get() = liveReason.ifBlank {
        if (phoenixMarkets[symbol]?.liveEnabled == false) "Phoenix requires isolated margin for $symbol."
        else "Live orders are unavailable for $symbol."
    }

    fun matches(filter: String, search: String) = (filter == "All" || category == filter) &&
        (symbol.contains(search, ignoreCase = true) || name.contains(search, ignoreCase = true))

    // The source observation and the server's family cache have independent deadlines.
    // A cached result returned over a new connection never resets either clock.
    internal fun quoteLifetime(now: Long, fallbackFetchedAt: Long? = null): Long {
        if (stale || !price.isFinite() || price <= 0 || updated <= 0 || updated > now + 5_000L) return 0
        val sourceRemaining = updated + 360_000L - now
        val cached = fetchedAt ?: fallbackFetchedAt ?: return sourceRemaining.coerceAtLeast(0)
        if (cached <= 0 || cached > now + 5_000L) return 0
        // A cache age of exactly 150 seconds is allowed, a quote age of 360 seconds is not.
        return minOf(sourceRemaining, cached + 150_001L - now).coerceAtLeast(0)
    }
}
data class Point(val time: Long, val value: Double)

internal fun chartChange(range: String, dailyChange: Double, chart: List<Point>, focus: Point? = null): Double {
    if (range == "1D" && focus == null) return dailyChange
    val start = chart.firstOrNull()?.value ?: return Double.NaN
    val end = focus?.value ?: chart.last().value
    return if (start > 0 && end > 0) (end / start - 1) * 100 else Double.NaN
}
data class Comment(val id: String, val author: User, val text: String, val created: Long)
data class Reaction(val emoji: String, val count: Int, val mine: Boolean)
data class Discussion(val id: String, val comments: List<Comment>, val reactions: List<Reaction>)
data class Score(
    val trades: Int, val winRate: Double?, val mean: Double?, val drawdown: Double?, val losses: Int? = null,
) {
    val smallSample get() = trades in 1..9
    val negativeAverage get() = trades > 0 && mean != null && mean < 0
    val sampleLabel get() = when (trades) {
        0 -> "No completed trades"
        1 -> "1 trade"
        else -> "$trades trades"
    } + when {
        trades == 0 || losses == null -> ""
        losses == 1 -> " · 1 loss"
        else -> " · $losses losses"
    }
}
data class Indicators(
    val rsi: Double?, val ema9: Double?, val ema21: Double?, val volumeRatio: Double?,
    val volatility: Double?, val support: Double?, val resistance: Double?,
)
data class Conviction(val phoenix: Int, val paper: Int)
data class Signal(
    val id: String, val setupId: String, val symbol: String, val name: String, val side: String,
    val entry: Double, val target: Double, val stop: Double, val started: Long, val expires: Long,
    val ended: Long, val exit: Double?, val status: String, val ta: String,
)
data class Setup(
    val discussion: Discussion, val name: String, val side: String, val entry: Double, val stop: Double,
    val target: Double, val reason: String, val status: String,
    val ta: String = "", val limit: Double = 0.0,
    val signalId: String = "", val started: Long = 0, val expires: Long = 0, val score: Score? = null,
    val indicators: Indicators? = null, val conviction: Conviction? = null,
) {
    val triggered get() = status == "Triggered"
    val tradable get() = triggered && Levels(entry, stop, target).valid(side)
    fun active(now: Long) = tradable && signalId.isNotBlank() && started > 0 && started <= now && now < expires
    // The mark may move while reviewing a fixed passive limit. The signal and its spot plan must match.
    fun stillTriggered(current: Setup?) = tradable && current?.triggered == true &&
        signalId.isNotBlank() && signalId == current.signalId && started == current.started && expires == current.expires &&
        discussion.id == current.discussion.id && side == current.side &&
        entry == current.entry && stop == current.stop && target == current.target
}

data class Post(
    val discussion: Discussion, val author: User, val symbol: String, val text: String, val created: Long,
    val side: String, val positionId: String,
)
data class Event(val time: Long, val text: String)
data class Position(
    val id: String, val author: User, val symbol: String, val side: String, val entry: Double,
    val size: Double, val mark: Double, val pnl: Double, val opened: Long, val closed: Long,
    val mode: String, val status: String, val signature: String, val events: List<Event>,
    val setupId: String = "", val stop: Double? = null, val target: Double? = null,
    val signalId: String = "", val custom: Boolean = false, val closeReason: String = "", val verifiedAt: Long = 0,
    val leverage: Int? = null, val sizingUsd: Double? = null,
) {
    val paper get() = mode == "paper"
    val open get() = closed == 0L && status == "Open"
    val priced get() = mark.isFinite() && mark > 0
}
data class Room(
    val market: Market, val chart: List<Point>, val strategies: List<Setup>, val posts: List<Post>,
    val positions: List<Position>, val people: List<User>, val updated: Long, val stale: Boolean,
    val following: Set<String>, val watching: Set<String>,
    val history: List<Signal> = emptyList(),
    val leverageGuides: Map<Setup, LeverageGuide> = emptyMap(),
) {
    internal fun quoteLifetime(now: Long) = if (stale) 0L else market.quoteLifetime(now, updated)
    internal fun hasFreshQuote(now: Long) = quoteLifetime(now) > 0
}
data class RecordStats(val closed: Int, val wins: Int, val winRate: Double?, val netPnl: Double?, val open: Int)
data class Reputation(
    val phoenix: RecordStats, val paper: RecordStats, val completedTheses: Int, val openTheses: Int?,
)
data class Profile(
    val user: User, val posts: List<Post>, val positions: List<Position>, val following: Boolean, val followers: Int,
    val reputation: Reputation? = null,
)
data class Alert(
    val id: String, val time: Long, val text: String, val symbol: String,
    val setupId: String = "", val signalId: String = "",
    val positionId: String = "", val authorId: String = "", val copyExit: Boolean = false,
) {
    val isExit get() = positionId.isNotBlank() || authorId.isNotBlank()
}
data class Opportunity(val symbol: String, val price: Double, val rank: Int, val setup: Setup)
data class Opportunities(
    val items: List<Opportunity>, val updated: Long, val scanned: Int, val total: Int,
    val leverageGuides: Map<Setup, LeverageGuide> = emptyMap(),
)
data class Session(val token: String, val user: User)

fun normalizeOrigin(input: String, debug: Boolean): String? {
    val uri = runCatching { URI(input.trim()) }.getOrNull() ?: return null
    if (uri.host.isNullOrBlank() || uri.port !in -1..65535 || uri.port == 0 ||
        uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null ||
        uri.rawPath !in setOf("", "/") || uri.rawAuthority.endsWith(":")
    ) return null
    if (uri.scheme != "https" && !(debug && uri.scheme == "http" && uri.host in setOf("127.0.0.1", "localhost"))) {
        return null
    }
    return uri.toString().trimEnd('/')
}

internal fun checkedNonce(value: Any?): String {
    require(value is String && value.matches(Regex("[a-f0-9]{48}"))) {
        "Unrecognized login request. Check the server address."
    }
    return value
}

// Match the exact challenge variant requested from the server. Never sign server-provided text.
internal const val SIGN_IN_BRAND = "Pings"
private fun challengePrefix(address: String) = "Sign in to $SIGN_IN_BRAND\nWallet: $address\nNonce: "
private const val CHALLENGE_SUFFIX = "\nThis verifies your wallet. No transaction or transfer."

internal fun challengeText(address: String, nonce: String): String {
    require(isSolanaKey(address)) { "The wallet returned an invalid Solana address." }
    return challengePrefix(address) + checkedNonce(nonce) + CHALLENGE_SUFFIX
}

fun validateChallenge(address: String, message: String): ByteArray {
    val nonce = message.removePrefix(challengePrefix(address)).removeSuffix(CHALLENGE_SUFFIX)
    require(challengeText(address, nonce) == message) {
        "Unrecognized login request. Check the server address."
    }
    return message.encodeToByteArray()
}

// MWA supplies the message followed by its Ed25519 signature. Some wallets return just the signature.
fun detachedSignature(message: ByteArray, signed: ByteArray): ByteArray {
    if (signed.size == 64) return signed
    require(signed.size == message.size + 64 && signed.copyOfRange(0, message.size).contentEquals(message)) {
        "The wallet signed a different message. Please retry."
    }
    return signed.copyOfRange(message.size, signed.size)
}

fun objectOf(vararg fields: Pair<String, Any?>): JSONObject = JSONObject().apply {
    fields.forEach { (key, value) -> if (value != null) put(key, value) }
}
private fun <T> JSONArray?.list(make: (JSONObject) -> T): List<T> =
    if (this == null) emptyList() else List(length()) { make(getJSONObject(it)) }
private fun JSONArray?.ids(): Set<String> =
    if (this == null) emptySet() else List(length()) { getString(it) }.toSet()

fun JSONObject.user() = User(getString("id"), getString("name"), optString("address"))
fun JSONObject.session() = Session(getString("token"), getJSONObject("user").user())
private fun JSONObject.author() = getJSONObject("author").user()
private fun JSONObject.discussion() = Discussion(
    getString("id"),
    optJSONArray("comments").list { Comment(it.getString("id"), it.author(), it.getString("text"), it.getLong("created")) },
    optJSONArray("reactions").list { Reaction(it.getString("emoji"), it.getInt("count"), it.optBoolean("mine")) },
)
private fun JSONObject.finite(key: String) = optDouble(key).takeIf { it.isFinite() }
private fun JSONObject.optionalId(key: String) = if (isNull(key)) "" else optString(key)
private fun JSONObject.score() = optJSONObject("score")?.run {
    fun metric(name: String) = (opt(name) as? Number)?.toDouble()?.takeIf { it.isFinite() }
    fun count(name: String, max: Int) = metric(name)?.let { n ->
        n.toInt().takeIf { it in 0..max && n == it.toDouble() }
    }
    val trades = count("trades", Int.MAX_VALUE) ?: return@run null
    if (trades == 0) Score(0, null, null, null) else Score(
        trades, metric("winRate")?.takeIf { it in 0.0..100.0 }, metric("mean"),
        metric("drawdown")?.takeIf { it in 0.0..100.0 }, count("losses", trades),
    )
}
private fun JSONObject.setup() = Setup(
    discussion(), getString("name"), getString("side"), getDouble("entry"), getDouble("stop"),
    getDouble("target"), getString("reason"), getString("status"), optString("ta"),
    finite("limit") ?: 0.0, optionalId("signalId"), optLong("started"), optLong("expires"), score(),
    optJSONObject("indicators")?.let {
        Indicators(it.finite("rsi"), it.finite("ema9"), it.finite("ema21"), it.finite("volumeRatio"),
            it.finite("volatility"), it.finite("support"), it.finite("resistance"))
    },
    optJSONObject("conviction")?.let { Conviction(it.getInt("phoenix"), it.getInt("paper")) },
)
fun JSONObject.opportunities(): Opportunities {
    val guides = mutableMapOf<Setup, LeverageGuide>()
    val items = getJSONArray("items").list {
        val row = it.getJSONObject("setup")
        val setup = row.setup().copy(
            signalId = (row.opt("signalId") as? String).orEmpty(),
            started = row.timestamp("started"), expires = row.timestamp("expires"),
        )
        val spot = it.getDouble("price")
        row.leverageGuide(setup, spot)?.let { guide -> guides[setup] = guide }
        Opportunity(it.getString("symbol"), spot, it.getInt("rank"), setup)
    }
    val updated = if (optBoolean("stale")) 0L else timestamp("updated")
    return Opportunities(items, updated, getInt("scanned"), getInt("total"), guides)
}
// Reject missing, fractional and string timestamps. Only a genuinely omitted
// fetchedAt may fall back to the room snapshot on older servers.
internal fun JSONObject.timestamp(key: String): Long {
    val value = opt(key) as? Number ?: return 0
    return value.toLong().takeIf { it in 1..9_007_199_254_740_991L && value.toDouble() == it.toDouble() } ?: 0
}

private fun JSONObject.market(staleList: Boolean = false): Market {
    val symbol = getString("symbol")
    val pinned = phoenixMarkets[symbol]
    val category = pinned?.category ?: optString("category").takeIf { it in marketFilters.drop(1) } ?: "Crypto"
    // Older servers omitted these fields for crypto. Reference markets require
    // explicit approval from both the app registry and the current quote.
    val live = pinned?.liveEnabled == true && (!has("category") || opt("category") == category) &&
        (opt("liveEnabled") == true || (!has("liveEnabled") && category == "Crypto"))
    val series = optJSONArray("spark") ?: JSONArray()
    return Market(
        symbol, getString("name"), getDouble("price").also { require(it.isFinite() && it > 0) },
        finite("change") ?: Double.NaN, finite("volume") ?: Double.NaN,
        finite("mark") ?: 0.0, finite("funding") ?: 0.0, finite("openInterest") ?: 0.0,
        (0 until series.length()).mapNotNull { i -> series.optDouble(i).takeIf { it.isFinite() && it > 0 } },
        optLong("markTime"), category, live, (opt("liveReason") as? String).orEmpty().trim(),
        staleList || optBoolean("stale"), timestamp("updated"), if (has("fetchedAt")) timestamp("fetchedAt") else null,
    )
}
fun JSONObject.markets() = getJSONArray("markets").list { it.market(optBoolean("stale")) }
private fun JSONObject.posts() = optJSONArray("posts").list {
    Post(it.discussion(), it.author(), it.getString("symbol"), it.getString("text"),
        it.getLong("created"), it.getString("side"), it.optString("positionId"))
}
private fun JSONObject.positions() = optJSONArray("positions").list { p ->
    with(p) {
        val sizing = paperSizing()
        Position(getString("id"), author(), getString("symbol"), getString("side"), getDouble("entry"),
            getDouble("size"), if (optBoolean("unpriced")) 0.0 else finite("mark") ?: 0.0,
            getDouble("pnl"), getLong("opened"), getLong("closed"),
            getString("mode"), getString("status"), optString("signature"),
            optJSONArray("events").list { Event(it.getLong("time"), it.getString("text")) },
            optionalId("setupId"), finite("stop")?.takeIf { it > 0 }, finite("target")?.takeIf { it > 0 },
            optionalId("signalId"), optBoolean("custom"), optionalId("closeReason"), optLong("verifiedAt"),
            sizing?.leverage, sizing?.sizingUsd)
    }
}
fun JSONObject.room(): Room {
    val series = getJSONArray("chart")
    val market = getJSONObject("market").market()
    val guides = mutableMapOf<Setup, LeverageGuide>()
    val strategies = getJSONArray("strategies").list { row ->
        val setup = row.setup()
        row.leverageGuide(setup, market.price)?.let { guides[setup] = it }
        setup
    }
    return Room(
        market,
        List(series.length()) { series.getJSONArray(it).let { pair -> Point(pair.getLong(0), pair.getDouble(1)) } },
        strategies,
        posts(), positions(), optJSONArray("people").list { it.user() },
        timestamp("updated"), market.stale || optBoolean("stale"), optJSONArray("following").ids(), optJSONArray("watching").ids(),
        optJSONArray("history").list {
            Signal(it.getString("id"), it.getString("setupId"), it.getString("symbol"), it.getString("name"),
                it.getString("side"), it.getDouble("entry"), it.getDouble("target"), it.getDouble("stop"),
                it.getLong("started"), it.getLong("expires"), it.optLong("ended"), it.finite("exit")?.takeIf { v -> v > 0 },
                it.getString("status"), it.optString("ta"))
        }, guides,
    )
}
private fun JSONObject.record() = RecordStats(
    getInt("closed"), getInt("wins"), finite("winRate"), finite("netPnl"), getInt("open"),
)
fun JSONObject.profile() = Profile(getJSONObject("user").user(), posts(), positions(),
    optBoolean("following"), optInt("followers"), optJSONObject("reputation")?.let {
        Reputation(it.getJSONObject("phoenix").record(), it.getJSONObject("paper").record(),
            it.getInt("completedTheses"), it.getInt("openTheses"))
    })
fun JSONObject.alerts() = getJSONArray("alerts").list {
    Alert(it.getString("id"), it.getLong("time"), it.getString("text"), it.getString("symbol"),
        it.optionalId("setupId"), it.optionalId("signalId"), it.optionalId("positionId"), it.optionalId("authorId"),
        it.opt("copyExit") == true)
}.sortedByDescending { it.time }.distinctBy { it.id }

private fun decimal(value: Double, places: Int = 2): String = String.format(Locale.US, "%,.${places}f", value)
fun money(value: Double): String = "\$" + decimal(value, when {
    value == 0.0 || abs(value) >= 1 -> 2
    abs(value) >= 0.01 -> 4
    else -> 7
})
fun signed(value: Double, percent: Boolean = true, places: Int = 2): String {
    if (!value.isFinite()) return "N/A"
    val sign = if (value < 0) "−" else if (value > 0) "+" else ""
    return sign + if (percent) decimal(abs(value), places) + "%" else money(abs(value))
}
fun compact(value: Double): String = when {
    !value.isFinite() || value <= 0 -> "N/A"
    value >= 1e9 -> money(value / 1e9) + "B"
    value >= 1e6 -> money(value / 1e6) + "M"
    value >= 1e3 -> money(value / 1e3) + "K"
    else -> money(value)
}
fun quantity(size: Double) = decimal(size, 6).trimEnd('0').trimEnd('.')
fun timeLabel(ms: Long, pattern: String = "MMM d, HH:mm"): String = SimpleDateFormat(pattern, Locale.US).format(Date(ms))
fun shorten(input: String) = if (input.length > 14) input.take(5) + "…" + input.takeLast(5) else input

data class Occurrence(val start: Long, val end: Long, val entry: Double, val exit: Double, val side: String, val net: Double)
data class Replay(val trades: List<Occurrence>, val updated: Long, val score: Score? = null) {
    val positive = if (trades.isEmpty()) null else 100.0 * trades.count { it.net > 0 } / trades.size
    val mean = if (trades.isEmpty()) null else trades.sumOf { it.net } / trades.size
}
fun JSONObject.replay() = Replay(
    getJSONArray("trades").list {
        Occurrence(it.getLong("ts"), it.getLong("end"), it.getDouble("px"), it.getDouble("exit"),
            it.getString("side"), it.getDouble("net"))
    }.sortedByDescending { it.start },
    getLong("updated"), score(),
)
