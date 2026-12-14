package app.trigger.seeker

import kotlin.math.hypot
import kotlin.math.sin
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class HomePulseTest {
    private val now = 1_800_000_000_000L
    private fun coin() = JSONObject("""{
      "symbol":"SOL","price":150,"change":-3.54,"volume":3500000,"expiresAt":1800000040000,
      "whales":[{"id":"w1","side":"Long","venue":"Phoenix","usd":25000,"observed":1799999890000},
                {"id":"w2","side":"Short","venue":"Hyperliquid","usd":67000,"observed":1799999900000}],
      "news":[{"id":"a","kind":"news","tone":"Bullish","title":"SOL gains","source":"Example",
               "url":"https://example.com/a","at":1799999990000,"expiresAt":1800000025000},
              {"id":"b","kind":"insight","tone":"Mixed","title":"Activity","source":"Example",
               "url":"https://example.com/b","at":1799913615000,"expiresAt":1800000100000}],
      "setups":[{"id":"SOL-breakout","signalId":"s1","name":"Breakout","side":"Short",
                 "entry":150,"target":145,"stop":152,"expires":1800000030000}]
    }""")
    private fun feed(vararg coins: JSONObject) = JSONObject()
        .put("updated", now).put("partial", JSONArray().put("whales")).put("coins", JSONArray(coins.toList()))
        .homePulse(now)

    @Test fun eachSourceDisappearsAtItsOwnDeadlineEvenBetweenPolls() {
        val pulse = feed(coin())
        val first = pulse.current(now).single()
        assertEquals(-3.54, first.change!!, 0.0001)
        assertEquals(setOf("whales"), pulse.partial)
        assertEquals(listOf("Long", "Short"), first.whales.map { it.side })
        assertEquals(listOf(NewsTone.Bullish, NewsTone.Mixed), first.news.map { it.tone })
        assertEquals(SignalTarget("SOL", "SOL-breakout", "s1"), first.setups.single().destination)
        assertEquals("Short", pulse.current(now + 10_000).single().whales.single().side)
        assertEquals("a", pulse.current(now + 15_000).single().news.single().id)
        assertTrue(pulse.current(now + 20_000).single().whales.isEmpty())
        assertTrue(pulse.current(now + 25_000).single().news.isEmpty())
        assertTrue(pulse.current(now + 30_000).single().setups.isEmpty())
        assertTrue(pulse.current(now + 40_000).isEmpty())
    }

    @Test fun invalidDirectionsLinksAndCrossSymbolTargetsNeverOpenFromAValidQuote() {
        val row = coin()
        row.getJSONArray("whales").getJSONObject(0).put("usd", 24999.99)
        row.getJSONArray("whales").getJSONObject(1).put("side", "Buy")
        row.getJSONArray("news").getJSONObject(0).put("url", "javascript:void(0)")
        row.getJSONArray("news").getJSONObject(1).put("tone", "Up")
        row.getJSONArray("setups").getJSONObject(0).put("id", "BTC-breakout")
        val item = feed(row).current(now).single()
        assertTrue(item.whales.isEmpty())
        assertTrue(item.news.isEmpty())
        assertTrue(item.setups.isEmpty())
        row.getJSONArray("setups").getJSONObject(0).put("id", "SOL-breakout").put("stop", 145)
        assertTrue(feed(row).current(now).single().setups.isEmpty())
    }

    @Test fun serverRankSurvivesFilteringAndMissingChangeStaysUnknown() {
        val pulse = feed(coin().put("symbol", "XRP").put("change", JSONObject.NULL),
            coin().put("symbol", "INVALID"), coin().put("symbol", "AAPL"),
            coin().put("symbol", "ETH").put("expiresAt", now), coin(),
            coin().put("symbol", "BTC").put("price", "0"))
        assertEquals(listOf("XRP", "SOL"), pulse.current(now).map { it.symbol })
        assertNull(pulse.current(now).first().change)
    }

    @Test fun staleSnapshotsCannotKeepCoinsAliveEvenWithOverlongExpiries() {
        val pulse = feed(coin().put("expiresAt", now + 600_000))
        assertTrue(pulse.current(now + 149_999).isNotEmpty())
        assertTrue(pulse.current(now + 150_000).isEmpty())
    }

    @Test fun clockRollbackDropsFutureSnapshotsEvenWhenTheCoinWasAlreadyVisible() {
        val pulse = feed(coin())
        val visible = pulse.current(now).map { it.symbol }
        assertEquals(listOf("SOL"), visible)
        assertTrue(pulse.current(now - 5_001, visible).isEmpty())
        assertEquals("SOL", pulse.current(now - 5_000, visible).single().symbol)
    }

    @Test fun partialSourcesIdentifyOnlyMissingDataInTheCurrentFilter() {
        val pulse = feed(coin()).copy(partial = setOf("quotes", "whales", "news", "setups"))
        val item = pulse.current(now + 25_000).single()
        assertEquals(listOf(PulseFilter.Whales, PulseFilter.News), item.unavailable(PulseFilter.All, pulse.partial))
        assertEquals(listOf(PulseFilter.News), item.unavailable(PulseFilter.News, pulse.partial))
        assertTrue(item.unavailable(PulseFilter.Setups, pulse.partial).isEmpty())
        assertTrue(item.unavailable(PulseFilter.Whales, setOf("quotes", "news")).isEmpty())
        val expired = pulse.current(now + 30_000).single()
        assertEquals(listOf(PulseFilter.Setups), expired.unavailable(PulseFilter.Setups, pulse.partial))
        assertTrue(expired.unavailable(PulseFilter.All, emptySet()).isEmpty())
    }

    @Test fun legacyMarketFallbackRanksFreshCryptoWithoutInventingSignalsOrRenewingQuotes() {
        fun market(symbol: String, move: Double, volume: Double) =
            Market(symbol, symbol, 5.0, move, volume, 0.0, 0.0, 0.0, emptyList(),
                updated = now - 60_000, fetchedAt = now - 149_000)
        val markets = listOf(market("ETH", 5.0, 3.0), market("SOL", -20.0, 4.0),
            market("BTC", 1.0, 9.0), market("AAPL", 50.0, 99.0),
            market("XRP", -50.0, 8.0).copy(stale = true),
            market("SUI", -50.0, 8.0).copy(fetchedAt = now - 150_000))
        val fallback = markets.quotePulse(now)
        assertEquals(listOf("SOL", "BTC", "ETH"), fallback.current(now).map { it.symbol })
        assertTrue(fallback.current(now).all { it.satellites(PulseFilter.All).isEmpty() })
        assertTrue(fallback.current(now + 1_000).isEmpty())
    }

    @Test fun onlyMissingRoutesUseQuotesAndColdStartGetsOneQuickSignalRefresh() = runBlocking {
        val noRoute = loadPulse({ throw ServerError(404, "Unknown route") }, { emptyList() }, { now })
        assertTrue(noRoute.quotesOnly)
        assertEquals(15_000L, noRoute.pollDelay(true))
        val sample = JSONObject().put("updated", now).put("coins", JSONArray().put(coin()))
            .put("partial", JSONArray().put("whales"))
        val restored = loadPulse({ sample }, { error("Unexpected fallback") }, { now })
        assertFalse(restored.quotesOnly)
        assertEquals(5_000L, restored.pollDelay(true))
        assertEquals(15_000L, restored.pollDelay(false))
        assertEquals(15_000L, restored.copy(partial = emptySet()).pollDelay(true))
        val error = runCatching {
            loadPulse({ throw ServerError(429, "Rate limited") }, { emptyList() }, { now })
        }.exceptionOrNull()
        assertEquals(429, (error as? ServerError)?.code)
    }

    @Test fun refreshingKeepsSurvivingCoinsInPlaceAndAppendsNewMarketsInRankOrder() {
        val pulse = feed(coin(), coin().put("symbol", "BTC"),
            coin().put("symbol", "XRP"), coin().put("symbol", "ETH"))
        val visible = pulse.current(now, listOf("XRP", "DOGE", "SOL")).map { it.symbol }
        assertEquals(listOf("XRP", "SOL", "BTC", "ETH"), visible)
    }

    @Test fun nextRedrawTracksIndependentDeadlinesWithoutContinuousAnimations() {
        val pulse = feed(coin())
        assertEquals(10_000L, pulse.nextChange(now))
        assertEquals(3L, pulse.nextChange(now + 14_997))
        assertEquals(10_000L, pulse.nextChange(now + 30_000))
    }

    @Test fun filtersKeepOppositeDirectionsAndGroupDuplicateDirectionsOnlyOnTheMap() {
        val row = coin()
        val news = row.getJSONArray("news")
        news.put(JSONObject(news.getJSONObject(0).toString()).put("id", "a2"))
        news.put(JSONObject(news.getJSONObject(0).toString()).put("id", "a3").put("tone", "Bearish"))
        val item = feed(row).current(now).single()
        assertEquals(4, item.news.size)
        assertEquals(setOf("Long", "Short"), item.satellites(PulseFilter.Whales).map { it.side }.toSet())
        assertEquals(setOf("Long", "Short", null), item.satellites(PulseFilter.News).map { it.side }.toSet())
        assertEquals("Short", item.satellites(PulseFilter.Setups).single().side)
        assertEquals(6, item.satellites(PulseFilter.All).size)
    }

    @Test fun tappingASatellitePrioritizesItsSectionAndDirectionWithoutLosingOtherRows() {
        val item = feed(coin()).current(now).single()
        val short = item.focused(Satellite.WhaleShort)
        assertEquals(listOf("Short", "Long"), short.whales.map { it.side })
        assertEquals(listOf("b", "a"), item.focused(Satellite.Mixed).news.map { it.id })
        assertEquals(listOf(PulseFilter.Setups, PulseFilter.Whales, PulseFilter.News),
            item.sections(PulseFilter.All, Satellite.SetupShort))
        assertEquals(listOf(PulseFilter.News), item.sections(PulseFilter.News, null))
        assertEquals(listOf("a", "b"), item.news.map { it.id })
    }

    @Test fun tradeOpensOnlyAManualDraftForTheTappedSymbolWithAFreshLiveRoomAndMark() {
        val quote = Market("SOL", "Solana", 150.0, -3.0, 100000.0, 151.0, 0.0, 0.0, emptyList(),
            markTime = now, updated = now)
        val room = Room(quote, emptyList(), emptyList(), emptyList(), emptyList(), emptyList(),
            now, false, emptySet(), emptySet())
        val page = requireNotNull(room.pulseTicket("SOL", now))
        assertNull(page.setup)
        assertNull(page.source)
        val draft = TicketDraft(page, "SOL", quote)
        assertTrue(draft.isMarket)
        assertEquals("1", draft.leverage)
        assertNull(room.pulseTicket("ETH", now))
        assertNull(room.copy(stale = true).pulseTicket("SOL", now))
        assertNull(room.copy(market = quote.copy(liveEnabled = false)).pulseTicket("SOL", now))
        assertNull(room.pulseTicket("SOL", now + 20_000))
    }

    @Test fun everyClusterAndItsFullOrbitFitWithoutTouchingOtherTargets() {
        for (width in listOf(320f, 360f, 393f, 412f, 600f, 680f)) {
            for (height in listOf(414f, 457f, 540f, 700f, 1010f)) {
                for (count in 1..5) {
                    val clusters = pulseLayout(width, height, count)
                    assertEquals(count, clusters.size)
                    for ((i, c) in clusters.withIndex()) {
                        assertTrue(c.radius >= 34f)
                        assertTrue(c.x in c.extent..(width - c.extent))
                        assertTrue(c.y in c.extent..(height - c.extent))
                        assertTrue(c.orbit - c.badge / 2f > c.radius)
                        for ((j, a) in Satellite.entries.withIndex()) {
                            for (b in Satellite.entries.drop(j + 1)) {
                                val halfAngle = Math.toRadians(kotlin.math.abs(a.angle - b.angle) / 2.0)
                                assertTrue("Overlapping $a and $b", 2 * c.orbit * sin(halfAngle) > c.badge)
                            }
                        }
                        for (other in clusters.drop(i + 1)) {
                            assertTrue("Collision at ${width}x$height, page size $count",
                                hypot(c.x - other.x, c.y - other.y) > c.extent + other.extent)
                        }
                    }
                }
            }
        }
    }

    @Test fun defaultHomePreservesOrderRecoveryAndPinnedSetupBackDestinations() {
        assertEquals(listOf(Page.Home(Tab.Home)), launchPages(false))
        assertEquals(listOf(Page.Home(Tab.Home), Page.Trade(null)), launchPages(true))
        assertEquals(Page.Home(Tab.Home), Page.Home(Tab.Home).signalRoot())
        assertEquals(Page.Home(Tab.Market), Page.Home(Tab.Home).signalRoot(details = false))
        assertEquals(Page.Home(Tab.Explore), Page.Home(Tab.Explore).signalRoot())
        assertEquals(Page.Home(Tab.Market), Page.Inbox.signalRoot())
    }
}
