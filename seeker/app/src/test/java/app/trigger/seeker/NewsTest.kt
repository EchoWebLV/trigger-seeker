package app.trigger.seeker

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class NewsTest {
    private val today = Instant.parse("2026-12-14T00:00:00Z").toEpochMilli()
    private val now = today + UTC_DAY - 1000

    private fun story(kind: String = "unlock", symbol: String = "PUMP", at: Long = today) = objectOf(
        "id" to "$kind-$symbol-$at", "kind" to kind, "title" to "Example title", "detail" to "Example detail",
        "source" to when (kind) {
            "insight" -> "CoinGecko AI"
            "news" -> "Publisher"
            "earnings" -> "Phoenix"
            else -> PATTERN_CREDIT
        }, "url" to "https://example.com/story", "at" to at, "cached" to false,
        "symbols" to (if (symbol.isEmpty()) JSONArray() else JSONArray().put(symbol)), "labels" to JSONArray(),
    )

    private fun feed(vararg rows: JSONObject) = objectOf("items" to JSONArray(rows), "updated" to now,
        "cached" to JSONArray(), "unavailable" to JSONArray(), "events" to JSONArray(), "calls" to JSONArray(),
        "pumpStatus" to "unconfigured")

    @Test fun headlinesAreNewestFirstAndTopicsAreNotWarnings() {
        val headline = story("news", "SOL").put("labels", JSONArray().put("Review").put("Unlock"))
        val insight = story("insight", "SOL", now)
        val data = feed(headline, insight, headline, story("news", "BTC"), story("unlock", "SOL"))
            .put("cached", JSONArray().put("CoinGecko AI")).put("unavailable", JSONArray().put("Phoenix earnings"))
            .newsFeed("SOL", now = now)
        assertEquals(listOf(StoryKind.Insight, StoryKind.Article), data.items.map { it.kind })
        assertEquals("CoinGecko AI", data.items.first().source)
        assertEquals(listOf("Review", "Unlock"), data.items.last().labels)
        assertEquals(listOf("CoinGecko AI"), data.cached)
        assertEquals(listOf("Phoenix earnings"), data.unavailable)
        assertNull(data.upcoming("SOL", now))
    }

    @Test fun onlyExactSymbolsAndGlobalMacroDatesReachTheSelectedCalendar() {
        val data = feed().put("events", JSONArray().put(story("vote", "AAVE", today + 2 * UTC_DAY))
            .put(story("macro", "")).put(story("unlock", "AAVEX")).put(story("macro", "AAVE")))
            .newsFeed("AAVE", now = now)
        assertEquals(listOf(StoryKind.Macro, StoryKind.Vote), data.events.map { it.kind })
        assertEquals(StoryKind.Vote, data.upcoming("AAVE", now)?.kind)
        assertNull(data.upcoming("AAVEX", now))
        assertNull(data.upcoming("BTC", now))
    }

    @Test fun projectionsCannotBecomeScheduledUnlocksAndEarningsRemainEstimates() {
        val data = feed(story(), story("supply", "SKR").put("labels", JSONArray().put("Scheduled")),
            story("earnings", "NVDA", today + UTC_DAY), story("unlock", "RAY").put("labels", JSONArray().put("Planned")))
            .newsFeed(eventsOnly = true, now = now)
        assertEquals("Scheduled unlock", data.upcoming("PUMP", now)?.eventLabel)
        assertEquals("Planned unlock", data.upcoming("RAY", now)?.eventLabel)
        assertEquals("Supply projection", data.upcoming("SKR", now)?.eventLabel)
        assertEquals("Estimated earnings", data.upcoming("NVDA", now)?.eventLabel)
        assertEquals(PATTERN_CREDIT, data.upcoming("SKR", now)?.source)
        assertEquals("https://pattern.plus", PATTERN_HOME)
    }

    @Test fun focusedCalendarLeadsWithTheTappedUnlockButGlobalDatesStayChronological() {
        val data = feed(story("macro", "", today + UTC_DAY), story("unlock", "PUMP", today + 4 * UTC_DAY),
            story("supply", "SKR", today + 2 * UTC_DAY), story("unlock", "PUMP", today + 5 * UTC_DAY))
            .newsFeed(eventsOnly = true, now = now)
        val focused = data.dates("PUMP", null, now)
        assertEquals(data.upcoming("PUMP", now), focused.first())
        assertEquals(listOf(StoryKind.Unlock, StoryKind.Unlock, StoryKind.Macro), focused.map { it.kind })
        assertEquals(listOf(StoryKind.Macro), data.dates("PUMP", StoryKind.Macro, now).map { it.kind })
        assertEquals(listOf(1L, 2L, 4L, 5L), data.dates(null, null, now).map { (it.at - today) / UTC_DAY })
    }

    @Test fun newsClockHidesQuotesAtTheFirstOfCacheAndSourceExpiry() {
        val at = today + 600_000L
        val market = Market("PUMP", "Pump", 1.0, 0.1, 100.0, 1.0, 0.0, 0.0, emptyList(),
            updated = at, fetchedAt = at - 149_000L)
        val expired = market.copy(fetchedAt = at - 150_001L)
        val firstTick = newsTickDelay(at, at, listOf(expired, market))
        assertEquals(1_001L, firstTick)
        assertEquals(1L, market.quoteLifetime(at + firstTick - 1))
        assertEquals(0L, market.quoteLifetime(at + firstTick))
        val oldSource = market.copy(updated = at - 359_700L)
        assertEquals(300L, newsTickDelay(at, at, listOf(market, expired, oldSource)))
        assertEquals(0L, oldSource.quoteLifetime(at + 300L))
        assertEquals(30_000L, newsTickDelay(at, at, listOf(expired)))
        assertEquals(1_000L, newsTickDelay(now, now, emptyList()))
        assertEquals(25L, newsTickDelay(at, at - CALENDAR_TTL + 25L, listOf(market)))
    }

    @Test fun aRecoveredWarningOpensTheSameCalendarEvenWithARecentFailedNewsProvider() = runBlocking {
        val requests = mutableListOf<String>()
        val macro = story("macro", "", today + UTC_DAY)
        val old = feed().put("events", JSONArray().put(macro))
            .put("unavailable", JSONArray().put("PatternPlus unlocks")).newsFeed("PUMP", now = now)
        val recovered = feed(macro, story("unlock", "PUMP", today + 4 * UTC_DAY),
            story("supply", "SKR", today + 2 * UTC_DAY)).newsFeed(eventsOnly = true, now = now)
        val reader = NewsReader("https://example.org", this) { path, _ ->
            requests += path
            if (path == "events") recovered else old
        }
        reader.select("PUMP")
        reader.current.refresh()
        yield()
        assertNull(reader.current.feed?.upcoming("PUMP", now))
        reader.calendar.refresh()
        yield()
        val warning = requireNotNull(reader.calendar.feed?.upcoming("PUMP", now))
        reader.section = NewsSection.Calendar
        reader.select("PUMP")
        reader.current.refresh()
        yield()
        val shown = requireNotNull(reader.current.feed)
        assertEquals(warning, shown.dates(reader.selected, null, now).first())
        assertEquals(listOf(StoryKind.Unlock, StoryKind.Macro), shown.dates("PUMP", null, now).map { it.kind })
        assertTrue(shown.unavailable.isEmpty())
        assertEquals(listOf("news?symbol=PUMP", "events"), requests)
    }

    @Test fun sevenUtcDatesIncludeTodayAndDoNotCountSevenTimesTwentyFourHoursFromNow() {
        val data = feed(story(), story("vote", "AAVE", today + 6 * UTC_DAY),
            story("supply", "SKR", today + 7 * UTC_DAY).put("expiresAt", now + CALENDAR_TTL),
            story("unlock", "PUMP", today - UTC_DAY))
            .newsFeed(eventsOnly = true, now = now)
        assertEquals(3, data.events.size)
        assertEquals("Dec 14", calendarDate(data.upcoming("PUMP", now)!!.at))
        assertNotNull(data.upcoming("AAVE", now))
        assertNull(data.upcoming("SKR", now))
        val midnight = today + UTC_DAY
        assertNull(data.upcoming("PUMP", midnight))
        assertNotNull(data.upcoming("SKR", midnight))
    }

    @Test fun futureUnlockCannotBecomeAWarningWhenItsSourceExpiresAtMidnight() {
        val midnight = today + UTC_DAY
        val checked = midnight - 10_000L
        val date = today + 7 * UTC_DAY
        val unlock = story("unlock", "PUMP", date).put("expiresAt", midnight)
        val earnings = story("earnings", "NVDA", date).put("expiresAt", midnight + 2_500L)
        val data = feed(unlock, earnings).put("updated", checked).newsFeed(eventsOnly = true, now = checked)
        assertNull(data.upcoming("PUMP", checked))
        assertTrue(data.currentCalendar(midnight - 1))
        assertFalse(data.currentCalendar(midnight))
        assertNull(data.upcoming("PUMP", midnight))
        assertEquals(StoryKind.Earnings, data.upcoming("NVDA", midnight)?.kind)
        assertEquals(2_500L, newsTickDelay(midnight, checked, emptyList(), data.events))
        assertNotNull(data.upcoming("NVDA", midnight + 2_499L))
        assertNull(data.upcoming("NVDA", midnight + 2_500L))
        assertEquals(30_000L, newsTickDelay(midnight + 2_500L, checked, emptyList(), data.events))
    }

    @Test fun legacyRowsExpireAtMidnightAndInvalidDeadlinesNeverGiveWarnings() {
        val midnight = today + UTC_DAY
        val data = feed(story(at = midnight), story("vote", "AAVE", midnight).put("expiresAt", "bad"),
            story("earnings", "NVDA", midnight).put("expiresAt", now + CALENDAR_TTL).put("cached", true))
            .newsFeed(eventsOnly = true, now = now)
        assertNotNull(data.upcoming("PUMP", midnight - 1))
        assertNull(data.upcoming("PUMP", midnight))
        assertNull(data.upcoming("AAVE", now))
        assertNull(data.upcoming("NVDA", now))
    }

    @Test fun staleFailedCachedAndMalformedCalendarDataNeverProduceTicketWarnings() {
        val data = feed(story(), story("vote", "AAVE").put("cached", true),
            story("supply", "SKR").put("cached", "false")).newsFeed(eventsOnly = true, now = now)
        assertNull(data.upcoming("AAVE", now))
        assertNull(data.upcoming("SKR", now))
        assertNotNull(data.copy(updated = now - CALENDAR_TTL + 1L).upcoming("PUMP", now))
        for (invalid in listOf(0L, now + 5_001, now - CALENDAR_TTL, now - UTC_DAY)) {
            assertNull(data.copy(updated = invalid).upcoming("PUMP", now))
        }
        assertNull(data.copy(cached = listOf("PatternPlus unlocks")).upcoming("PUMP", now))
        assertNull(data.copy(unavailable = listOf("PatternPlus unlocks")).upcoming("PUMP", now))
        assertNotNull(data.copy(unavailable = listOf("Phoenix earnings")).upcoming("PUMP", now))
        val bad = feed(story(at = today + 1), story().put("at", today.toString()),
            story("unknown"), story("news"), story().put("source", "Unknown"), story(at = today + UTC_DAY * 91))
        assertTrue(bad.newsFeed(eventsOnly = true, now = now).events.isEmpty())
    }

    @Test fun unsafeOrInvalidArticleLinksAndUnpublishedStoriesAreDiscarded() {
        val invalid = listOf("javascript:alert(1)", "http://example.org", "https://user@example.com/path",
            "https:///no-host", "https://domain.test\\@example.com", "https://x.test/\u202e",
            "https://example.com:0", "intent://other.app")
        for (value in invalid) {
            assertTrue(value, feed(story("news").put("url", value)).newsFeed(now = now).items.isEmpty())
        }
        assertTrue(feed(story("news", at = now + UTC_DAY), story("insight", at = today - 8 * UTC_DAY))
            .newsFeed(now = now).items.isEmpty())
    }

    @Test fun pumpPostsRequireReadyStatusAndCurrentMarketAndAllowNoEntry() {
        fun post() = objectOf("id" to "post1", "symbol" to "SOL", "side" to "Long", "text" to "A public post",
            "author" to "Author", "entry" to JSONObject.NULL, "at" to now, "url" to "https://pump.fun/")
        val response = feed().put("calls", JSONArray().put(post().put("side", "BUY"))
            .put(post().put("url", "https://pump.fun.example.com")).put(post().put("at", now - UTC_DAY))
            .put(post()).put(post().put("id", "post2").put("entry", 10.1)))
        assertTrue(response.newsFeed(now = now).calls.isEmpty())
        assertTrue(response.put("pumpStatus", "unavailable").newsFeed(now = now).calls.isEmpty())
        response.put("pumpStatus", "ready")
        assertTrue(response.newsFeed("BTC", now = now).calls.isEmpty())
        val posts = response.newsFeed("SOL", now = now).calls
        assertEquals(listOf(null, 10.1), posts.map { it.entry })
        assertEquals("Long", posts.first().side)
    }

    @Test fun overlappingAndRepeatedRequestsCoalesceAndFailureDropsOldDates() = runBlocking {
        var requests = 0
        var clock = now
        val delayed = CompletableDeferred<NewsFeed>()
        val channel = NewsChannel(this, { clock }) {
            requests++
            if (requests > 1) error("Offline")
            delayed.await()
        }
        channel.refresh()
        channel.refresh(force = true)
        yield()
        assertTrue(channel.loading)
        val data = feed(story()).newsFeed(eventsOnly = true, now = now)
        delayed.complete(data)
        yield()
        repeat(30) { channel.refresh() }
        yield()
        assertEquals(1, requests)
        assertEquals(data, channel.feed)
        clock += 60_000
        channel.refresh()
        yield()
        assertEquals(2, requests)
        assertNull(channel.feed)
        assertTrue(channel.failed)
        assertFalse(channel.loading)
    }

    @Test fun changingNewsMarketCannotDisplayALateResponseFromAnotherSelection() {
        runBlocking {
            val reader = NewsReader("https://example.org", this)
            val global = reader.current
            reader.select("SOL")
            val sol = reader.current
            assertNotSame(global, sol)
            reader.select("NVDA")
            assertEquals(NewsSection.Calendar, reader.section)
            assertNotSame(sol, reader.current)
            assertSame(reader.calendar, reader.current)
            reader.select("SOL")
            assertSame(reader.calendar, reader.current)
            reader.section = NewsSection.Latest
            assertSame(sol, reader.current)
            reader.select(null)
            assertSame(global, reader.current)
            assertNotSame(reader.current, reader.calendar)
        }
    }
}
