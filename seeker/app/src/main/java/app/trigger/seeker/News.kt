package app.trigger.seeker

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

internal const val UTC_DAY = 86_400_000L
internal const val CALENDAR_TTL = 30 * 60_000L
internal const val PATTERN_CREDIT = "Data: PatternPlus"
internal const val PATTERN_HOME = "https://pattern.plus"
private val dateFormat = DateTimeFormatter.ofPattern("MMM d", Locale.US).withZone(ZoneOffset.UTC)
private val ticker = Regex("[A-Z0-9]{1,16}")
private val unsafe = Regex("[\\p{Cc}\\p{Cf}]")

internal fun utcDay(now: Long) = now - now % UTC_DAY
internal fun calendarDate(at: Long): String = dateFormat.format(Instant.ofEpochMilli(at))

// One foreground clock wakes at each live source deadline. Skip expired rows to avoid a tight loop.
internal fun newsTickDelay(
    now: Long, updated: Long, quotes: Collection<Market>, events: List<Story> = emptyList(),
    stories: List<Story> = emptyList(), scan: Opportunities? = null,
): Long {
    val calendar = (updated + CALENDAR_TTL - now).takeIf { it > 0L } ?: Long.MAX_VALUE
    var delay = minOf(30_000L, UTC_DAY - now % UTC_DAY, calendar)
    fun wake(at: Long?) {
        if (at != null && at > now) delay = minOf(delay, at - now)
    }
    wake(updated)
    for (event in events) wake(event.expiresAt)
    for (story in stories) {
        wake(story.expiresAt)
        wake(story.at)
        wake(story.at + UTC_DAY)
        wake(updated + story.kind.providerLifetime)
    }
    if (scan != null) {
        wake(scan.updated)
        wake(scan.updated + SCAN_WINDOW + 1L)
        for (item in scan.items) {
            wake(item.setup.started)
            wake(item.setup.expires)
        }
    }
    for (quote in quotes) {
        val remaining = quote.quoteLifetime(now)
        if (remaining > 0L) delay = minOf(delay, remaining)
    }
    return delay
}

internal enum class NewsSection { Latest, Calendar, AI, Saved }

internal enum class StoryKind(val wire: String, val label: String) {
    Article("news", "News"),
    Insight("insight", "AI summary"),
    Unlock("unlock", "Scheduled unlock"),
    Supply("supply", "Supply projection"),
    Vote("vote", "Governance vote"),
    Macro("macro", "Macro"),
    Earnings("earnings", "Estimated earnings");

    val isEvent get() = this != Article && this != Insight
    val providerLifetime get() = if (this == Insight) 600_000L else 300_000L
}

internal enum class NewsTone(val side: String?) { Bullish("Long"), Bearish("Short"), Mixed(null) }
internal data class StoryRead(val symbol: String, val tone: NewsTone, val why: String)

internal data class Story(
    val id: String, val kind: StoryKind, val title: String, val detail: String,
    val source: String, val url: String, val symbols: List<String>, val at: Long,
    val labels: List<String>, val cached: Boolean, val expiresAt: Long? = null,
    val reads: List<StoryRead> = emptyList(),
) {
    val eventLabel get() = if (kind == StoryKind.Unlock && "Planned" in labels) "Planned unlock" else kind.label
    fun inWeek(now: Long) = at in utcDay(now) until utcDay(now) + 7 * UTC_DAY
    // Older servers omitted the source deadline. Keep those rows only through the checked UTC date.
    fun expired(updated: Long, now: Long) = now >= (expiresAt ?: (utcDay(updated) + UTC_DAY))

    // A provider can fail separately from the other calendar sources.
    fun delayed(providers: List<String>): Boolean {
        val provider = when (kind) {
            StoryKind.Earnings -> "Phoenix earnings"
            StoryKind.Supply, StoryKind.Unlock -> "PatternPlus unlocks"
            else -> "PatternPlus calendar"
        }
        return cached || providers.any { it == source || it == provider || it == provider.substringBefore(' ') }
    }
}

internal data class PerpPost(
    val id: String, val symbol: String, val side: String, val author: String, val entry: Double?,
    val at: Long, val text: String, val url: String,
)

internal data class NewsFeed(
    val updated: Long, val items: List<Story>, val events: List<Story>,
    val unavailable: List<String>, val cached: List<String>,
    val calls: List<PerpPost>, val pumpStatus: String,
) {
    private fun recent(now: Long) = updated > 0 && now - updated in -5_000L until CALENDAR_TTL
    fun currentCalendar(now: Long) = recent(now) && events.none { it.cached || it.expired(updated, now) }
    fun currentEvent(story: Story, now: Long) =
        recent(now) && !story.expired(updated, now) && !story.delayed(unavailable + cached)

    fun upcoming(symbol: String, now: Long): Story? {
        return events.firstOrNull {
            symbol in it.symbols && it.inWeek(now) && currentEvent(it, now)
        }
    }

    // Keep global dates chronological. For a selected ticker, lead with its own
    // dates so an earlier macro release cannot bury the tapped market notice.
    fun dates(symbol: String?, filter: StoryKind?, now: Long): List<Story> {
        val rows = events.filter { it.at >= utcDay(now) && (filter == null || it.kind == filter) }
        if (symbol == null) return rows
        return rows.filter { symbol in it.symbols } + rows.filter { it.kind == StoryKind.Macro }
    }
}

private fun String.clean(limit: Int) = replace(unsafe, " ").trim().take(limit)
private fun JSONObject.text(key: String, limit: Int = 500) = (opt(key) as? String).orEmpty().clean(limit)
private fun JSONArray?.texts() = if (this == null) emptyList() else (0 until length()).mapNotNull {
    (opt(it) as? String)?.clean(96)?.ifBlank { null }
}.distinct()
private fun <T> JSONArray?.parseRows(make: (JSONObject) -> T?) =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it)?.let(make) }

private fun JSONObject.millis(key: String): Long {
    val n = opt(key) as? Number ?: return 0L
    return n.toLong().takeIf { it in 1_000_000_000_000L..9_999_999_999_999L && n.toDouble() == it.toDouble() } ?: 0L
}

internal fun JSONObject.externalLink(pump: Boolean = false): String? {
    val raw = opt("url") as? String ?: return null
    if (raw.length > 4096 || unsafe.containsMatchIn(raw)) return null
    val uri = runCatching { URI(raw) }.getOrNull() ?: return null
    if (uri.scheme != "https" || uri.host.isNullOrBlank() || uri.rawUserInfo != null ||
        uri.port !in -1..65535 || uri.port == 0 || uri.rawAuthority.endsWith(":") || '%' in uri.host) return null
    if (pump && uri.host != "pump.fun" && !uri.host.endsWith(".pump.fun")) return null
    return raw
}

// A malformed or ambiguous interpretation never supplies a side. Keep the
// article and source link available even when a provider omits this field.
private fun JSONObject.storyReads(symbols: List<String>): List<StoryRead> {
    val rows = optJSONArray("reads") ?: return emptyList()
    if (rows.length() != symbols.size) return emptyList()
    val reads = rows.parseRows { row ->
        val symbol = row.opt("symbol") as? String ?: return@parseRows null
        val tone = NewsTone.entries.singleOrNull { it.name == row.opt("tone") } ?: return@parseRows null
        val why = row.text("why")
        if (why.isEmpty()) null else StoryRead(symbol, tone, why)
    }
    return if (reads.map { it.symbol }.toSet() == symbols.toSet()) reads else emptyList()
}

private fun JSONObject.story(symbol: String?, event: Boolean, now: Long, saved: Boolean = false): Story? {
    val kind = StoryKind.entries.firstOrNull { it.wire == opt("kind") } ?: return null
    if (event != kind.isEvent) return null
    val id = text("id")
    val title = text("title")
    val source = text("source", 96)
    val at = millis("at")
    if (id.isEmpty() || title.isEmpty() || source.isEmpty() || at == 0L) return null
    val symbols = optJSONArray("symbols").texts().filter { ticker.matches(it) }
    if (kind == StoryKind.Macro) {
        if (symbols.isNotEmpty()) return null
    } else if (symbol != null && symbol !in symbols || event && symbols.isEmpty()) return null
    if (event) {
        if (at % UTC_DAY != 0L || at !in utcDay(now)..utcDay(now) + 90 * UTC_DAY) return null
        if (source != (if (kind == StoryKind.Earnings) "Phoenix" else PATTERN_CREDIT)) return null
    } else if (!saved && at !in now - 7 * UTC_DAY..now + 5_000L) return null
    val url = externalLink() ?: return null
    return Story(id, kind, title, text("detail", 1200), source, url, symbols, at,
        optJSONArray("labels").texts(), cached = saved || opt("cached") != false,
        expiresAt = if (!saved && has("expiresAt")) millis("expiresAt") else null,
        reads = if (event) emptyList() else storyReads(symbols))
}

// Offline bookmarks are read-only. Only a fresh row in the selected /news
// response can replace a saved copy with a tradeable story.
internal fun List<Story>.encodeBookmarks(): String = JSONArray(map { story ->
    objectOf("id" to story.id, "kind" to story.kind.wire, "title" to story.title,
        "detail" to story.detail, "source" to story.source, "url" to story.url,
        "symbols" to JSONArray(story.symbols), "at" to story.at, "labels" to JSONArray(story.labels),
        "reads" to JSONArray(story.reads.map {
            objectOf("symbol" to it.symbol, "tone" to it.tone.name, "why" to it.why)
        }))
}).toString()

internal fun decodeBookmarks(value: String): List<Story> = runCatching {
    JSONArray(value).parseRows { it.story(null, event = false, now = 0L, saved = true) }.distinctBy { it.id }
}.getOrDefault(emptyList())

private fun JSONObject.perpPost(symbol: String?, now: Long): PerpPost? {
    val id = text("id")
    val author = text("author", 96)
    val market = opt("symbol") as? String ?: return null
    val side = opt("side") as? String ?: return null
    val at = millis("at")
    if (id.isEmpty() || author.isEmpty() || !ticker.matches(market) || (symbol != null && symbol != market) ||
        side !in listOf("Long", "Short") || now - at !in -5_000L until UTC_DAY) return null
    val entry = (opt("entry") as? Number)?.toDouble()?.takeIf { it.isFinite() && it > 0 }
    return PerpPost(id, market, side, author, entry, at, text("text"), externalLink(pump = true) ?: return null)
}

internal fun JSONObject.newsFeed(
    symbol: String? = null, eventsOnly: Boolean = false, now: Long = System.currentTimeMillis(),
): NewsFeed {
    val rows = getJSONArray("items")
    val events = if (eventsOnly) rows else getJSONArray("events")
    val status = if (eventsOnly) "unconfigured" else text("pumpStatus")
    return NewsFeed(
        millis("updated"),
        if (eventsOnly) emptyList() else rows.parseRows { it.story(symbol, false, now) }
            .distinctBy { it.id }.sortedByDescending { it.at },
        events.parseRows { it.story(symbol, true, now) }.distinctBy { it.id }.sortedBy { it.at },
        getJSONArray("unavailable").texts(), getJSONArray("cached").texts(),
        if (status != "ready") emptyList() else optJSONArray("calls").parseRows { it.perpPost(symbol, now) }
            .distinctBy { it.id }.sortedByDescending { it.at },
        status,
    )
}

// Scope responses by origin and market. A late reply for another selection can
// only populate its own channel, even if its HTTP request resisted cancellation.
internal class NewsChannel(
    private val scope: CoroutineScope,
    private val clock: () -> Long = System::currentTimeMillis,
    private val load: suspend () -> NewsFeed,
) {
    var feed by mutableStateOf<NewsFeed?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    var failed by mutableStateOf(false)
        private set
    private var lastAttempt: Long? = null

    fun refresh(force: Boolean = false) {
        val now = clock()
        val interval = if (force) 1_500L else if (failed) 20_000L else 60_000L
        if (loading || lastAttempt?.let { now - it in 0 until interval } == true) return
        lastAttempt = now
        loading = true
        scope.launch {
            try {
                feed = load()
                failed = false
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                feed = null
                failed = true
            } finally {
                loading = false
            }
        }
    }
}

internal class NewsReader(
    origin: String,
    private val scope: CoroutineScope,
    private val read: suspend (String, String?) -> NewsFeed = { path, symbol ->
        // Public feeds never receive the wallet session.
        withContext(Dispatchers.IO) { Api(origin).get(path).newsFeed(symbol, eventsOnly = path == "events") }
    },
) {
    val calendar = NewsChannel(scope) { read("events", null) }
    private val setups = NewsChannel(scope) { read("news?setups=1", null) }
    private val channels = mutableMapOf<String?, NewsChannel>()
    var section by mutableStateOf(NewsSection.Latest)
    var readyOnly by mutableStateOf(false)
    var orderSize by mutableIntStateOf(10)
    val assets = mutableStateMapOf<String, String>()
    var selected by mutableStateOf<String?>(null)
        private set
    // Both the notice and its destination read the same /events snapshot.
    // A previous /news response can predate a provider's recovery.
    val current: NewsChannel
        get() {
            if (section == NewsSection.Calendar) return calendar
            val symbol = selected
            if (symbol == null && readyOnly && section != NewsSection.Saved) return setups
            return channels.getOrPut(symbol) {
                val path = if (symbol == null) "news" else "news?symbol=" + segment(symbol)
                NewsChannel(scope) { read(path, symbol) }
            }
        }

    fun select(symbol: String?) {
        selected = symbol
        if (symbol != null && isTokenized(symbol)) section = NewsSection.Calendar
    }
}
