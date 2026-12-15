package app.trigger.seeker

import org.json.JSONObject
import kotlin.math.abs

internal data class HomePulse(
    val updated: Long, val partial: Set<String>, val coins: List<PulseCoin>, val quotesOnly: Boolean = false,
) {
    private val deadline get() = updated + 150_000L
    val supportsCallouts get() = "callouts" in partial || coins.any { it.calloutCount != null }
    fun pollDelay(cold: Boolean) = when {
        cold && partial.isNotEmpty() && !quotesOnly -> 5_000L
        coins.any { coin -> coin.sampleStatus == SampleStatus.Checking ||
            coin.callouts.any { it.position == CallerPosition.Checking } } -> 5_000L
        else -> 15_000L
    }

    // Expire each observation independently, including while its sheet is open or a refresh failed.
    fun current(now: Long, previous: List<String> = emptyList()): List<PulseCoin> {
        if (now >= deadline || updated > now + 5_000L) return emptyList()
        val active = coins.filter { now < it.expiresAt }.associate { coin ->
            val posts = if ("callouts" in partial) emptyList()
                else coin.callouts.filter { it.current(now) }.map { it.forDisplay(now) }
            val split = coin.split?.takeIf { it.current(now) }
            coin.symbol to coin.copy(
                split = split,
                sampleStatus = if (coin.split != null && split == null) SampleStatus.Unavailable else coin.sampleStatus,
                whales = coin.whales.filter { it.observed <= now + 5_000L && now < it.expiresAt },
                news = coin.news.filter { it.at <= now + 5_000L && now < it.expiresAt },
                callouts = posts,
                calloutCount = if (posts.size == coin.callouts.size) coin.calloutCount else posts.size,
                setups = coin.setups.filter { now < it.expires })
        }
        return (previous + active.keys).distinct().mapNotNull(active::get)
    }

    fun nextChange(now: Long): Long {
        var next = now + 15_000L
        fun check(at: Long) { if (at > now) next = minOf(next, at) }
        check(deadline)
        for (coin in coins) {
            check(coin.expiresAt)
            coin.split?.let { check(it.expiresAt) }
            coin.whales.forEach { check(it.expiresAt) }
            coin.news.forEach { check(it.expiresAt) }
            coin.setups.forEach { check(it.expires) }
            coin.callouts.forEach { check(it.nextExpiry(now)) }
        }
        return next - now
    }
}

internal data class PulsePosition(val id: String, val side: String, val venue: String, val usd: Double, val observed: Long) {
    val expiresAt get() = observed + 120_000L
}
internal data class PulseStory(val id: String, val tone: NewsTone, val title: String, val source: String,
    val url: String, val at: Long, val expiresAt: Long, val insight: Boolean)
internal data class PulseSetup(val destination: SignalTarget, val name: String, val side: String,
    val levels: Levels, val expires: Long)
internal enum class SampleStatus(val label: String, val description: String) {
    Checking("Sampling", "Checking open positions"),
    Limited("Low data", "Fewer than 3 sampled accounts"),
    Unavailable("No split", "No fresh account sample"),
}
internal data class PulseCoin(
    val symbol: String, val price: Double, val change: Double?, val volume: Double?, val expiresAt: Long,
    val whales: List<PulsePosition>, val news: List<PulseStory>, val setups: List<PulseSetup>,
    val callouts: List<Callout> = emptyList(), val calloutCount: Int? = null, val split: AccountSplit? = null,
    val sampleStatus: SampleStatus? = null,
) {
    // One satellite per kind and direction. The sheet retains each distinct story and signal.
    fun satellites(filter: PulseFilter) = Satellite.entries.filter { marker ->
        (filter == PulseFilter.All || marker.kind == filter) && when (marker.kind) {
            PulseFilter.Whales -> whales.any { it.side == marker.side }
            PulseFilter.News -> news.any { it.tone.side == marker.side }
            PulseFilter.Setups -> setups.any { it.side == marker.side }
            PulseFilter.Callouts -> callouts.isNotEmpty()
            PulseFilter.All -> false
        }
    }

    fun sections(filter: PulseFilter, focus: Satellite?) = satellites(filter)
        .map { it.kind }.distinct().sortedByDescending { it == focus?.kind }

    fun unavailable(filter: PulseFilter, partial: Set<String>) = PulseFilter.entries.filter { kind ->
        kind != PulseFilter.All && (filter == PulseFilter.All || filter == kind) &&
            kind.name.lowercase() in partial && satellites(kind).isEmpty()
    }

    fun focused(marker: Satellite?) = when (marker?.kind) {
        PulseFilter.Whales -> copy(whales = whales.sortedByDescending { it.side == marker.side })
        PulseFilter.News -> copy(news = news.sortedByDescending { it.tone.side == marker.side })
        PulseFilter.Setups -> copy(setups = setups.sortedByDescending { it.side == marker.side })
        else -> this
    }
}

// The Home quote and its signals never supply ticket inputs.
internal fun Room.pulseTicket(symbol: String, now: Long): Page.Trade? {
    val pinned = phoenixMarkets[symbol] ?: return null
    if (pinned.category != "Crypto" || !pinned.liveEnabled || !hasFreshQuote(now) ||
        !market.freshMark(symbol, now)) return null
    return Page.Trade(null)
}

internal enum class PulseFilter { All, Whales, News, Setups, Callouts }
internal enum class Satellite(val kind: PulseFilter, val side: String?, val angle: Int, val label: String) {
    WhaleLong(PulseFilter.Whales, "Long", -141, "Whale long"),
    WhaleShort(PulseFilter.Whales, "Short", 141, "Whale short"),
    Bullish(PulseFilter.News, "Long", -46, "Bullish news"),
    Bearish(PulseFilter.News, "Short", 46, "Bearish news"),
    Mixed(PulseFilter.News, null, 0, "Mixed news"),
    SetupLong(PulseFilter.Setups, "Long", -94, "Long setup"),
    SetupShort(PulseFilter.Setups, "Short", 94, "Short setup"),
    Callouts(PulseFilter.Callouts, null, 180, "Pump.fun callouts"),
}

private val unsafePulseText = Regex("[\\p{Cc}\\p{Cf}]")
private fun JSONObject.field(key: String) = (opt(key) as? String)
    ?.takeIf { it.isNotBlank() && it.length <= 2048 && !unsafePulseText.containsMatchIn(it) }
private fun JSONObject.number(key: String) = (opt(key) as? Number)?.toDouble()?.takeIf { it.isFinite() }
private fun <T> JSONObject.rows(key: String, parse: (JSONObject) -> T?): List<T> {
    val items = optJSONArray(key) ?: return emptyList()
    return (0 until items.length()).mapNotNull { items.optJSONObject(it)?.let(parse) }
}

private fun JSONObject.pulsePosition(): PulsePosition? {
    val side = field("side")?.takeIf { it == "Long" || it == "Short" } ?: return null
    val venue = field("venue")?.takeIf { it in copyVenues } ?: return null
    val usd = number("usd")?.takeIf { it >= 25_000 } ?: return null
    return PulsePosition(field("id") ?: return null, side, venue, usd, timestamp("observed"))
}

private fun JSONObject.pulseStory(): PulseStory? {
    val kind = field("kind")?.takeIf { it == "news" || it == "insight" } ?: return null
    val tone = NewsTone.entries.find { it.name == opt("tone") } ?: return null
    val at = timestamp("at")
    return PulseStory(field("id") ?: return null, tone, field("title") ?: return null,
        field("source") ?: return null, externalLink() ?: return null, at,
        minOf(timestamp("expiresAt"), at + 86_400_000L), kind == "insight")
}

private fun JSONObject.pulseSetup(symbol: String): PulseSetup? {
    val destination = SignalTarget(symbol, field("id") ?: return null, field("signalId") ?: return null)
    val side = field("side") ?: return null
    val levels = Levels(number("entry") ?: return null, number("stop") ?: return null, number("target") ?: return null)
    if (!destination.valid || !levels.valid(side)) return null
    return PulseSetup(destination, field("name") ?: return null, side, levels, timestamp("expires"))
}

private fun JSONObject.pulseCoin(checked: Long, now: Long): PulseCoin? {
    val symbol = field("symbol")?.takeIf { phoenixMarkets[it]?.category == "Crypto" } ?: return null
    val price = number("price")?.takeIf { it > 0.0 } ?: return null
    val posts = rows("callouts") { it.callout(checked, now)?.takeIf { post -> post.symbol == symbol } }
        .distinctBy { it.id }.sortedByDescending { it.at }.take(4)
    val count = when {
        optJSONArray("callouts") == null -> null
        posts.isEmpty() -> 0
        else -> number("calloutCount")?.takeIf { it % 1 == 0.0 && it in posts.size.toDouble()..200.0 }
            ?.toInt() ?: posts.size
    }
    val status = opt("splitStatus")
    val split = if (status == null || status == "ready") accountSplit(now) else null
    val sampleStatus = when {
        split != null || (status == null && !has("split")) -> null
        status == "checking" -> SampleStatus.Checking
        status == "limited" -> SampleStatus.Limited
        else -> SampleStatus.Unavailable
    }
    return PulseCoin(symbol, price, number("change"), number("volume")?.takeIf { it >= 0.0 }, timestamp("expiresAt"),
        rows("whales") { it.pulsePosition() }.distinctBy { it.id },
        rows("news") { it.pulseStory() }.distinctBy { it.id },
        rows("setups") { it.pulseSetup(symbol) }.distinctBy { it.destination }, posts, count, split, sampleStatus)
}

internal fun JSONObject.homePulse(now: Long): HomePulse {
    val checked = timestamp("updated")
    require(checked in 1..(now + 5_000L) && optJSONArray("coins") != null)
    val partial = getJSONArray("partial")
    val sources = (0 until partial.length()).map { partial.optString(it) }
        .filter { it in listOf("quotes", "whales", "news", "setups", "callouts") }.toSet()
    return HomePulse(checked, sources, rows("coins") { it.pulseCoin(checked, now) }.distinctBy { it.symbol })
}

internal suspend fun loadPulse(
    home: suspend () -> JSONObject, markets: suspend () -> List<Market>, now: () -> Long = System::currentTimeMillis,
): HomePulse {
    val response = try {
        home()
    } catch (e: ServerError) {
        if (e.code != 404) throw e
        return markets().quotePulse(now())
    }
    return response.homePulse(now())
}

// An older service can still supply public spot quotes. Match /home's equal percentile
// weights and source deadlines, and never manufacture signals from the price move.
internal fun List<Market>.quotePulse(now: Long): HomePulse {
    val quotes = mapNotNull { market ->
        if (phoenixMarkets[market.symbol]?.category != "Crypto" || market.quoteLifetime(now) <= 0L)
            return@mapNotNull null
        val expires = minOf(market.updated + 360_000L, (market.fetchedAt ?: now) + 150_000L)
        if (expires <= now) return@mapNotNull null
        PulseCoin(market.symbol, market.price, market.change.takeIf { it.isFinite() },
            market.volume.takeIf { it.isFinite() && it >= 0.0 }, expires, emptyList(), emptyList(), emptyList())
    }.distinctBy { it.symbol }
    val moves = quotes.mapNotNull { it.change?.let(::abs) }
    val volumes = quotes.mapNotNull { it.volume }
    fun rank(c: PulseCoin) = moves.count { it < abs(c.change ?: 0.0) } * volumes.size.coerceAtLeast(1) +
        volumes.count { it < (c.volume ?: 0.0) } * moves.size.coerceAtLeast(1)
    return HomePulse(now, setOf("whales", "news", "setups"),
        quotes.sortedWith(compareByDescending<PulseCoin>(::rank).thenBy { it.symbol }), quotesOnly = true)
}

internal data class PulseCluster(val x: Float, val y: Float, val radius: Float, val badge: Float, val tilt: Int) {
    val orbit get() = radius + badge * .61f
    val extent get() = orbit + badge / 2f
}

// Distances include an empty margin around every badge. Filtering or a late source
// can change the visible satellites without moving any of the five touch targets.
internal fun pulseLayout(width: Float, height: Float, count: Int): List<PulseCluster> {
    val scale = minOf(width / 360f, height / 466f)
    val dx = (width - 360f * scale) / 2f
    val dy = (height - 466f * scale) / 2f
    fun cluster(x: Int, y: Int, radius: Int, badge: Int, tilt: Int) =
        PulseCluster(dx + x * scale, dy + y * scale, radius * scale, badge * scale, tilt)
    val center = cluster(180, 233, 62, 30, 0)
    val nw = cluster(81, 81, 48, 27, -16)
    val ne = cluster(284, 100, 39, 26, 34)
    val sw = cluster(74, 366, 40, 26, 19)
    val se = cluster(282, 383, 46, 27, -29)
    return when (count) {
        1 -> listOf(cluster(180, 233, 82, 36, 0))
        2 -> listOf(cluster(132, 125, 68, 32, -16), cluster(233, 340, 62, 30, 25))
        3 -> listOf(center, nw, se)
        4 -> listOf(cluster(100, 103, 59, 30, -16), cluster(274, 163, 46, 27, 24),
            cluster(95, 322, 45, 28, 19), cluster(263, 357, 51, 28, -29))
        5 -> listOf(center, nw, se, sw, ne)
        else -> emptyList()
    }
}
