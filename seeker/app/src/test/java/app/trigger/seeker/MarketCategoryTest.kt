package app.trigger.seeker

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MarketCategoryTest {
    private val now = 400_000L
    private val setup = Setup(Discussion("NVDA-momentum", emptyList(), emptyList()), "Momentum", "Long",
        100.0, 98.0, 104.0, "test", "Triggered", limit = 99.9,
        signalId = "signal", started = now - 1_000, expires = now + 30_000)
    private val levels = Levels(99.9, 98.0, 104.0)
    private val ticket = Ticket("NVDA", "Long", 100.0, false, setup, levels, null)
    private val copy = CopySource("id", "Phoenix", "wallet", "NVDA", "Long", 99.0, 150.0,
        now - 10_000, now, "", "", "", "", "", false)

    private fun quote(symbol: String = "NVDA", live: Any? = true) = objectOf(
        "symbol" to symbol, "name" to if (symbol == "NVDA") "NVIDIA" else symbol,
        "category" to categoryOf(symbol), "liveEnabled" to live,
        "price" to 100.0, "change" to JSONObject.NULL, "volume" to JSONObject.NULL,
        "mark" to 100.0, "markTime" to now, "spark" to JSONArray(), "updated" to now,
    )

    private fun room(market: JSONObject) = objectOf(
        "market" to market, "chart" to JSONArray(), "strategies" to JSONArray(),
        "stale" to false, "updated" to now,
    ).room().copy(strategies = listOf(setup))

    @Test fun categoriesMatchThePinnedRegistryAndSearchWorksWithinTheSelectedFilter() {
        val markets = objectOf("markets" to JSONArray(phoenixMarkets.keys.map { quote(it) })).markets()
        assertEquals(mapOf("Crypto" to 20, "Stocks" to 16, "ETFs" to 4, "Commodities" to 2),
            markets.groupingBy { it.category }.eachCount())
        assertEquals("NVDA", markets.single { it.matches("Stocks", "VIDIA") }.symbol)
        assertEquals("QQQ", markets.single { it.matches("All", "qqq") }.symbol)
        assertTrue(markets.none { it.matches("Crypto", "NVDA") })
        assertEquals(setOf("GOLD", "SILVER"), markets.filterNot { it.liveEnabled }.map { it.symbol }.toSet())
        assertEquals(setOf("SPY", "QQQ"), markets.filter { copyVenuesFor(it.symbol) == listOf("Phoenix") }
            .map { it.symbol }.toSet())
        assertEquals("Tokenized reference", quoteName("NVDA"))
        assertEquals("Spot", quoteName("SOL"))
    }

    @Test fun cryptoDefaultsSurviveAndReferenceMarketsRequireExplicitUnambiguousApproval() {
        val old = quote("SOL", null).also { it.remove("category") }
        assertTrue(room(old).market.liveEnabled)
        assertFalse(room(old).market.tokenized)
        assertTrue(room(quote()).market.liveEnabled)
        for (invalid in listOf(null, "true", JSONObject.NULL, 1, false)) {
            assertFalse(room(quote(live = invalid)).market.liveEnabled)
        }
        val changed = room(quote().put("category", "Crypto")).market
        assertTrue(changed.tokenized)
        assertFalse(changed.liveEnabled)
        assertFalse(room(quote("UNKNOWN")).market.liveEnabled)
        assertEquals("N/A", signed(changed.change))
        assertEquals("N/A", compact(changed.volume))
        assertTrue(changed.spark.isEmpty())
    }

    @Test fun referenceAvailabilityIsRecheckedForBothSetupAndCopyWalletRequests() {
        val fresh = room(quote())
        val restricted = room(quote(live = false).put("liveReason", "Session ended."))
        val stale = room(quote().put("stale", true))
        assertEquals("Session ended.", restricted.market.paperOnlyReason)
        assertTrue(copy.canCopy(restricted, now))
        assertTrue(stale.stale)
        assertFalse(copy.canCopy(stale, now))
        assertNull(SignalTarget("NVDA", setup.discussion.id, setup.signalId).match(stale, now))
        assertEquals("", copy.passiveInput(restricted.market))
        assertEquals("", copy.passiveInput(stale.market))
        val liveCopy = ticket.copy(original = null, source = copy)
        for (order in listOf(ticket, liveCopy)) {
            val proof = order.source?.let { CopyProof(it.id, now) }
            order.requireLiveMarket(fresh.market)
            order.requireWalletHandoff(fresh, now, proof)
            for (blocked in listOf(restricted, stale)) {
                assertThrows(IllegalArgumentException::class.java) { order.requireLiveMarket(blocked.market) }
                assertThrows(IllegalArgumentException::class.java) { order.requireWalletHandoff(blocked, now, proof) }
            }
        }
    }

    @Test fun isolatedContractsRemainAvailableForPaperCopiesAndExitAlertsOnly() {
        for (symbol in listOf("GOLD", "SILVER")) {
            val market = room(quote(symbol)).market
            val source = copy.copy(symbol = symbol)
            assertFalse(market.liveEnabled)
            assertTrue(market.paperOnlyReason.contains("isolated"))
            assertNotNull(levels.phoenixIssue(symbol, source.side, 100.0))
            val paper = Ticket(symbol, source.side, 100.0, true, null, null, null, source)
            assertEquals(symbol, objectOf(*paper.fields()).getString("symbol"))
            assertEquals(symbol, Alert("e", now, "Exit", symbol, copyExit = true).copyMarket())
            assertThrows(IllegalArgumentException::class.java) { paper.copy(paper = false, levels = levels) }
        }
    }

    @Test fun aFreshPhoenixMarkCannotExtendTheQuoteOrFamilyCacheDeadline() {
        val target = SignalTarget("NVDA", setup.discussion.id, setup.signalId)
        val liveCopy = ticket.copy(original = null, source = copy)
        val proof = CopyProof(copy.id, now)
        fun check(next: Room, at: Long, expected: Boolean) {
            assertEquals(expected, next.hasFreshQuote(at))
            assertEquals(expected, copy.canCopy(next, at))
            assertEquals(expected, target.match(next, at) != null)
            for (order in listOf(ticket, liveCopy)) {
                if (expected) order.requireWalletHandoff(next, at, proof)
                else assertThrows(IllegalArgumentException::class.java) {
                    order.requireWalletHandoff(next, at, proof)
                }
            }
        }
        val source = room(quote().put("updated", now - 359_000L).put("fetchedAt", now))
        check(source, now + 999, true)
        check(source, now + 1_000, false)
        check(source, now + 2_000, false)
        val cache = room(quote().put("fetchedAt", now - 150_000L))
        val legacy = room(quote()).copy(updated = now - 150_000L)
        for (next in listOf(cache, legacy)) {
            check(next, now, true)
            check(next, now + 1, false)
        }
        for (field in listOf("updated", "fetchedAt")) {
            check(room(quote().put(field, now + 5_000L)), now, true)
            check(room(quote().put(field, now + 5_001L)), now, false)
            for (bad in listOf(0, -1, now.toString(), now + 0.9, JSONObject.NULL)) {
                check(room(quote().put(field, bad)), now, false)
            }
        }
        check(room(quote().also { it.remove("updated") }), now, false)
        check(room(quote()).copy(updated = now + 5_000L), now, true)
        check(room(quote()).copy(updated = now + 5_001L), now, false)
    }
}
