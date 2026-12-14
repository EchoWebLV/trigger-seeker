package app.trigger.seeker

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class NewsCardsTest {
    private val now = Instant.parse("2026-12-14T12:00:00Z").toEpochMilli()
    private val sol = Market("SOL", "Solana", 100.0000002, .5, 1.0, 0.0, 0.0, 0.0,
        listOf(99.0, 100.0), updated = now, fetchedAt = now)
    private val eth = sol.copy(symbol = "ETH", name = "Ethereum", price = 200.0)
    private val quotes = newsQuotes(listOf(eth, sol), null)
    private val long = Setup(Discussion("SOL-momentum", emptyList(), emptyList()), "Momentum",
        "Long", 100.0, 95.0, 110.0, "Trend", "Triggered", signalId = "s", started = now, expires = now + 60_000)
    private val short = long.copy(discussion = long.discussion.copy(id = "ETH-momentum"),
        side = "Short", signalId = "e", entry = 200.0, stop = 220.0, target = 160.0)
    private val buy = Opportunity("SOL", sol.price, 1, long)
    private val sell = Opportunity("ETH", eth.price, 2, short)
    private val scan = Opportunities(listOf(buy, sell), now, 2, 42)

    private fun read(symbol: String = "SOL", tone: String = "Bullish") =
        objectOf("symbol" to symbol, "tone" to tone, "why" to "Price direction")
    private fun story() = objectOf("id" to "headline", "kind" to "news", "title" to "Market update",
        "source" to "Publisher", "url" to "https://example.org/article", "at" to now - 60_000L,
        "expiresAt" to now + 120_000L, "cached" to false, "symbols" to JSONArray().put("SOL"),
        "reads" to JSONArray().put(read()))
    private fun multi() = story().put("symbols", JSONArray().put("ETH").put("SOL"))
        .put("reads", JSONArray().put(read()).put(read("ETH", "Bearish")))
    private fun feed(vararg rows: JSONObject) = objectOf("items" to JSONArray(rows), "updated" to now,
        "cached" to JSONArray(), "unavailable" to JSONArray(), "events" to JSONArray()).newsFeed(now = now)

    private suspend fun CoroutineScope.reader(
        data: NewsFeed = feed(story()), section: NewsSection = NewsSection.Latest,
        symbol: String? = null, ready: Boolean = false,
    ): NewsReader {
        val reader = NewsReader("https://example.org", this) { _, _ -> data }
        reader.select(symbol)
        reader.section = section
        reader.readyOnly = ready
        reader.current.refresh()
        yield()
        return reader
    }

    @Test fun exactSelectedMarketControlsToneQuoteAndPayloadAndGlobalScopeIsEmpty() = runBlocking<Unit> {
        val reader = reader(feed(multi()))
        val first = reader.cards(quotes, scan, now).single()
        assertEquals(eth, first.market)
        assertEquals(sell, first.opportunity)
        assertEquals("ETH-breakout", first.watchId)
        val fields = objectOf(*first.paperFields())
        assertEquals(setOf("symbol", "side", "usd", "setupId", "signalId", "originalEntry", "originalStop",
            "originalTarget", "stop", "target", "newsStoryId", "newsScope"), fields.keys().asSequence().toSet())
        assertEquals("ETH", fields.getString("symbol"))
        assertEquals("Short", fields.getString("side"))
        assertEquals(25, fields.getInt("usd"))
        assertEquals("ETH-momentum", fields.getString("setupId"))
        assertEquals("e", fields.getString("signalId"))
        assertEquals("headline", fields.getString("newsStoryId"))
        assertEquals("", fields.getString("newsScope"))
        assertEquals(200.0, fields.getDouble("originalEntry"), 0.0)
        assertEquals(220.0, fields.getDouble("originalStop"), 0.0)
        assertEquals(160.0, fields.getDouble("originalTarget"), 0.0)
        assertEquals(fields.get("stop"), fields.get("originalStop"))
        assertEquals(fields.get("target"), fields.get("originalTarget"))

        reader.assets["headline"] = "SOL"
        for (size in listOf(10, 25, 50, 100)) {
            reader.paperSize = size
            val selected = reader.cards(quotes, scan, now).single()
            assertNotEquals(first, selected)
            assertEquals(NewsTone.Bullish, selected.read?.tone)
            assertEquals(buy, selected.opportunity)
            assertEquals(sol, selected.market)
            val payload = objectOf(*selected.paperFields())
            assertEquals(size, payload.getInt("usd"))
            assertEquals("", payload.getString("newsScope"))
            assertEquals("Long", payload.getString("side"))
        }
        assertThrows(IllegalArgumentException::class.java) { first.copy(usd = 99).paperFields() }
        assertThrows(IllegalArgumentException::class.java) { first.copy(scope = "SOL").paperFields() }
    }

    @Test fun heldPaperAndSetupPressCannotFollowAReplacementOnTheSameArticle() = runBlocking {
        val card = reader().cards(quotes, scan, now).single()
        val press = card.actionKey(4)
        assertEquals(press, card.copy().actionKey(4))
        assertNotEquals(press, card.actionKey(5))
        val replacements = listOf(
            long.copy(signalId = "replacement"), long.copy(side = "Short"),
            long.copy(discussion = long.discussion.copy(id = "SOL-breakout")),
            long.copy(entry = 100.01), long.copy(stop = 94.0), long.copy(target = 108.0),
        ).map { card.copy(opportunity = buy.copy(setup = it)) } + listOf(
            card.copy(scope = "SOL"), card.copy(symbol = "ETH"), card.copy(usd = 50),
            card.copy(market = sol.copy(price = 100.0000003)), card.copy(opportunity = null),
        )
        for (replacement in replacements) {
            assertEquals(card.key, replacement.key)
            assertNotEquals(press, replacement.actionKey(4))
        }
    }

    @Test fun heldWatchPressIsBoundToOneActorAndTicker() = runBlocking {
        val reader = reader(feed(multi()))
        val first = reader.cards(quotes, null, now).single()
        reader.assets[first.story.id] = "SOL"
        val second = reader.cards(quotes, null, now).single()
        assertEquals(first.key, second.key)
        assertNotEquals(first.actionKey(1), first.actionKey(2))
        assertNotEquals(first.actionKey(1), second.actionKey(1))
        assertEquals(first.actionKey(1), first.copy(usd = 100).actionKey(1))
    }

    @Test fun aFreshQuoteCannotCarryASetupAcrossServerChanges() = runBlocking {
        val reader = reader()
        val origin = "https://first.example.org"
        val before = listOf(sol)
        val same = before.forServer(origin, origin)
        assertNotNull(reader.cards(newsQuotes(same, null), scan, now).single().opportunity)
        val changed = before.forServer(origin, "https://second.example.org")
        val card = reader.cards(newsQuotes(changed, null), scan, now).single()
        assertNull(card.market)
        assertNull(card.opportunity)
    }

    @Test fun tradeFilterFindsEachEligibleTickerAndScopedFeedsCannotTradeAnotherMarket() = runBlocking {
        val reader = reader(feed(multi()), ready = true)
        val cards = reader.cards(quotes, scan, now)
        assertEquals(listOf("ETH", "SOL"), cards.map { it.symbol })
        assertEquals(2, cards.distinctBy { it.key }.size)
        assertEquals("SOL", reader.cards(quotes, scan.copy(items = listOf(buy)), now).single().symbol)
        assertTrue(reader.cards(quotes, null, now).isEmpty())
        val filtered = reader(feed(multi()), symbol = "SOL", ready = true)
        filtered.assets["headline"] = "ETH"
        val card = filtered.cards(quotes, scan, now).single()
        assertEquals("SOL", card.symbol)
        assertEquals("SOL", objectOf(*card.paperFields()).get("newsScope"))
        assertTrue(filtered.cards(quotes, scan.copy(items = listOf(sell)), now).isEmpty())
    }

    @Test fun onlyGlobalTradeFilterRequestsExpandedCoverageAndNeverSendsAssetSelection() = runBlocking {
        val requests = mutableListOf<String>()
        val reader = NewsReader("https://example.org", this) { path, _ ->
            requests += path
            feed(multi())
        }
        reader.current.refresh()
        reader.readyOnly = true
        reader.current.refresh()
        reader.assets["headline"] = "ETH"
        reader.section = NewsSection.AI
        reader.current.refresh()
        reader.select("SOL")
        reader.current.refresh()
        reader.readyOnly = false
        reader.current.refresh()
        yield()
        assertEquals(listOf("news", "news?setups=1", "news?symbol=SOL"), requests)
    }

    @Test fun noInferredSymbolsAndNoAmbiguousOrMixedReadsCanSubmit() = runBlocking {
        val global = story().put("symbols", JSONArray())
        val general = reader(feed(global)).cards(quotes, scan, now).single()
        assertNull(general.symbol)
        assertNull(general.opportunity)
        assertNull(general.watchId)
        val invalid = listOf(story().put("reads", JSONObject.NULL),
            story().put("reads", JSONArray().put(read("ETH"))),
            story().put("reads", JSONArray().put(read(tone = "Unknown"))),
            story().put("reads", JSONArray().put(read().put("why", ""))),
            story().put("reads", JSONArray().put(read(tone = "Mixed"))),
            multi().put("reads", JSONArray().put(read("ETH", "Bearish")).put(read("ETH", "Bullish"))),
            multi().put("reads", JSONArray().put(read("ETH", "Bearish"))))
        for (row in invalid) {
            val card = reader(feed(row)).cards(quotes, scan, now).single()
            assertNull(card.opportunity)
            assertFalse(card.reason.isNullOrEmpty())
            assertThrows(IllegalArgumentException::class.java) { card.paperFields() }
        }
    }

    @Test fun bothSourceDeadlineAndSeparateArticleAgeLimitAreExclusive() = runBlocking {
        val recent = reader(feed(story().put("expiresAt", now + 12)))
        assertNotNull(recent.cards(quotes, scan, now + 11).single().opportunity)
        assertTrue(recent.cards(quotes, scan, now + 12).single().cached)
        val old = reader(feed(story().put("at", now - UTC_DAY + 1)))
        assertNotNull(old.cards(quotes, scan, now).single().opportunity)
        val archived = old.cards(quotes, scan, now + 1).single()
        assertFalse(archived.cached)
        assertNull(archived.opportunity)
        assertTrue(archived.reason!!.contains("24h"))
        val badRows = listOf(story().put("cached", true), story().put("cached", "false"),
            story().put("expiresAt", JSONObject.NULL), story().put("expiresAt", now.toString()),
            story().put("expiresAt", now), story().put("at", now + 1))
        for (row in badRows) assertNull(reader(feed(row)).cards(quotes, scan, now).single().opportunity)
        val data = feed(story())
        for (bad in listOf(data.copy(unavailable = listOf("CoinGecko news")), data.copy(cached = listOf("Publisher")),
            data.copy(updated = 0), data.copy(updated = now - 300_000), data.copy(updated = now + 1))) {
            assertNull(reader(bad).cards(quotes, scan, now).single().opportunity)
        }
        val ai = feed(story().put("kind", "insight").put("source", "CoinGecko AI"))
            .copy(updated = now - 400_000, cached = listOf("CoinGecko news"))
        assertNotNull(reader(ai, NewsSection.AI).cards(quotes, scan, now).single().opportunity)
        assertNull(reader(ai.copy(unavailable = listOf("CoinGecko AI")), NewsSection.AI)
            .cards(quotes, scan, now).single().opportunity)
    }

    @Test fun onlyExactValidActiveSetupWithFreshMarketAndScanQualifies() = runBlocking {
        val reader = reader()
        val invalid = listOf(long.copy(status = "Watching"), long.copy(signalId = ""),
            long.copy(started = now + 1), long.copy(expires = now), long.copy(stop = 111.0),
            long.copy(side = "Short", stop = 110.0, target = 95.0),
            long.copy(discussion = long.discussion.copy(id = "ETH-momentum")))
        for (setup in invalid) {
            val other = buy.copy(setup = setup)
            assertNull(reader.cards(quotes, scan.copy(items = listOf(other)), now).single().opportunity)
            assertEquals(buy, reader.cards(quotes, scan.copy(items = listOf(other, buy)), now).single().opportunity)
        }
        for (bad in listOf(scan.copy(updated = now - 150_001), scan.copy(updated = now + 1),
            scan.copy(items = listOf(sell)), scan.copy(items = listOf(buy.copy(price = Double.NaN))),
            scan.copy(items = listOf(buy.copy(price = 101.0))), scan.copy(scanned = 0))) {
            assertNull(reader.cards(quotes, bad, now).single().opportunity)
        }
        assertNotNull(reader.cards(quotes, scan.copy(updated = now - 150_000), now).single().opportunity)
        for (bad in listOf(sol.copy(price = 0.0), sol.copy(stale = true), sol.copy(price = 101.0),
            sol.copy(updated = now - 360_000), sol.copy(fetchedAt = now - 150_001), eth)) {
            assertNull(reader.cards(mapOf("SOL" to bad), scan, now).single().opportunity)
        }
    }

    @Test fun foregroundTimerObservesArticleScanAndSignalBoundariesWithoutSpinning() {
        val row = feed(story()).items.single()
        fun tick(item: Story = row, active: Opportunities = scan) =
            newsTickDelay(now, now, quotes.values, stories = listOf(item), scan = active)
        assertEquals(1L, tick(row.copy(expiresAt = now + 1)))
        assertEquals(7L, tick(row.copy(at = now - UTC_DAY + 7)))
        assertEquals(8L, tick(active = scan.copy(updated = now - 149_993)))
        assertEquals(19L, tick(active = scan.copy(items = listOf(buy.copy(setup = long.copy(expires = now + 19))))))
        assertEquals(30_000L, tick(row.copy(expiresAt = now), scan.copy(updated = now - 150_001)))
    }

    @Test fun malformedWireTimestampsAndStaleScansCannotEnableAnAction() = runBlocking {
        val reader = reader()
        val plan = objectOf("id" to "SOL-momentum", "name" to "Momentum", "side" to "Long",
            "entry" to 100.0, "stop" to 95.0, "target" to 110.0, "reason" to "Trend", "status" to "Triggered",
            "signalId" to "s", "started" to now, "expires" to now + 30_000)
        val item = objectOf("symbol" to "SOL", "price" to sol.price, "rank" to 1, "setup" to plan)
        val doc = objectOf("items" to JSONArray().put(item), "updated" to now, "scanned" to 1, "total" to 42)
        fun candidate() = reader.cards(quotes, doc.opportunities(), now).single().opportunity
        assertNotNull(candidate())
        doc.put("stale", true)
        assertNull(candidate())
        doc.put("stale", false).put("updated", now.toString())
        assertNull(candidate())
        doc.put("updated", now)
        plan.put("started", now - .5)
        assertNull(candidate())
        plan.put("started", now).put("expires", (now + 5_000).toString())
        assertNull(candidate())
        plan.put("expires", now + 5_000).put("signalId", 42)
        assertNull(candidate())
    }

    @Test fun savedStoriesAreReadOnlyUntilTheSelectedFeedReturnsTheSameStory() = runBlocking {
        val live = feed(story())
        val saved = decodeBookmarks(live.items.encodeBookmarks())
        assertEquals(live.items.single().copy(cached = true, expiresAt = null), saved.single())
        assertTrue(decodeBookmarks("invalid data").isEmpty())
        val cold = reader(feed(), NewsSection.Saved).cards(quotes, scan, now, saved).single()
        assertNull(cold.opportunity)
        assertNotNull(reader(live, NewsSection.Saved).cards(quotes, scan, now, saved).single().opportunity)
        assertTrue(reader(feed(), NewsSection.Saved, "ETH").cards(quotes, scan, now, saved).isEmpty())
    }
}
