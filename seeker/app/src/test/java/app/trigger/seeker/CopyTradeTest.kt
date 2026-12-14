package app.trigger.seeker

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CopyTradeTest {
    private val now = 400_000L
    private val wallet = "0x" + "4a".repeat(20)
    private fun row(id: String = "copy/3a+?&") = objectOf(
        "id" to id, "symbol" to "SOL", "wallet" to wallet, "venue" to "Hyperliquid", "side" to "Long",
        "entry" to 46.0, "usd" to 700_000, "observed" to now, "opened" to 0L,
        "change" to "Increased", "context" to "Spot up.", "following" to false,
    )
    private fun feed(vararg rows: JSONObject) = objectOf(
        "symbol" to "SOL", "updated" to now, "items" to JSONArray(rows),
        "unavailable" to JSONArray().put("Phoenix"),
    ).copyFeed("SOL")
    private val source = feed(row()).items.single()
    private val room = Room(
        Market("SOL", "Solana", 53.0, 3.0, 150.0, 53.219, 0.0, 0.0, emptyList(), now, updated = now),
        emptyList(), emptyList(), emptyList(), emptyList(), emptyList(), now, false, emptySet(), emptySet(),
    )
    private val ticket = Ticket("SOL", "Long", 200.0, false, null, Levels(53.21, 51.00, 57.00), null, source)

    @Test fun feedSeparatesVenuesLevelsContextAndVoluntaryThesis() {
        val phoenix = row("abc").put("venue", "Phoenix").put("wallet", "11111111111111111111111111111111")
            .put("authorName", "Sam").put("thesis", "My view").put("opened", now - 60_000L)
        val feed = feed(row(), phoenix)
        assertEquals(2, feed.visible("All", now).size)
        assertEquals("My view", feed.visible("Phoenix", now).single().thesis)
        assertEquals("Spot up.", feed.visible("Hyperliquid", now).single().context)
        assertTrue(source.thesis.isEmpty())
        assertEquals(0L, source.opened)
        assertEquals(listOf("Phoenix"), feed.unavailable)
        assertEquals("copy-check/SOL?id=copy%2F3a%2B%3F%26", source.checkPath())
    }

    @Test fun malformedMarketsAddressesPricesAndAmbiguousIdsAreDiscarded() {
        val invalid = listOf(
            "wallet" to "https://example.com", "wallet" to "0x1", "wallet" to "sol",
            "wallet" to wallet + "\n", "venue" to "Unknown", "venue" to "Phoenix",
            "side" to "Buy", "symbol" to "BTC", "opened" to -1, "opened" to now + 5_001,
            "observed" to 0, "entry" to "12", "entry" to 0, "usd" to -1, "id" to "",
        )
        invalid.forEach { (key, value) -> assertTrue(feed(row().put(key, value)).items.isEmpty()) }
        assertTrue(feed(row(), row()).items.isEmpty())
        assertThrows(IllegalArgumentException::class.java) {
            objectOf("symbol" to "BTC", "items" to JSONArray()).copyFeed("SOL")
        }
    }

    @Test fun unverifiedOrStaleSourcesCannotBeCopiedButFollowingCanBeRemoved() {
        assertTrue(source.canCopy(room, now))
        assertTrue(source.canCopy(room, now + 119_999L))
        assertFalse(source.canCopy(room, now + 120_000L))
        assertFalse(source.canCopy(room, now + 120_001L))
        assertFalse(source.canCopy(room, now - 1))
        assertFalse(source.canCopy(room.copy(stale = true), now))
        assertFalse(source.canCopy(room.copy(updated = now - 150_001), now))
        assertFalse(source.canCopy(room.copy(market = room.market.copy(symbol = "BTC")), now))
        assertFalse(source.canCopy(room.copy(market = room.market.copy(price = Double.NaN)), now))
        val stale = feed(row(), row("watched").put("following", true))
        assertEquals("watched", stale.visible("All", now + 120_001L).single().id)
        assertFalse(stale.visible("All", now + 120_001L).single().canCopy(room, now + 120_001L))
    }

    @Test fun manualPaperBodyOnlyCopiesDirectionAndExactSourceVersion() {
        val paper = ticket.copy(paper = true, levels = null, usd = 35.0)
        val request = objectOf(*paper.fields())
        assertEquals(setOf("symbol", "side", "usd", "copyId"), request.keys().asSequence().toSet())
        assertEquals(source.id, request.getString("copyId"))
        assertEquals("Long", request.getString("side"))
        assertEquals(35.0, request.getDouble("usd"), 0.0)
        val plan = Setup(Discussion("SOL-momentum", listOf(), listOf()), "Momentum", "Long", 53.0, 51.0, 56.0, "", "Triggered")
        listOf<() -> Ticket>(
            { paper.copy(symbol = "BTC") }, { paper.copy(side = "Short") },
            { paper.copy(original = plan) }, { paper.copy(levels = ticket.levels) },
            { paper.copy(riskUsd = 5.0) }, { paper.copy(paper = false) },
            { ticket.copy(source = null) }, { ticket.copy(levels = Levels(53.21, 55.0, 51.0)) },
        ).forEach { invalid -> assertThrows(IllegalArgumentException::class.java) { invalid() } }
        assertThrows(IllegalArgumentException::class.java) { Page.Trade(plan, source) }
    }

    @Test fun liveCopyUsesReviewedEntryAndExitsAndValidatesPinnedPhoenixBytes() {
        val fields = objectOf(*ticket.fields())
        assertEquals(setOf("symbol", "side", "usd", "copyId", "entry", "stop", "target"), fields.keys().asSequence().toSet())
        assertEquals(53.21, fields.getDouble("entry"), 0.0)
        assertEquals("53.21", source.passiveInput(room.market))
        assertEquals("53.22", source.copy(side = "Short").passiveInput(room.market))
        assertEquals("", source.passiveInput(room.market.copy(mark = 0.0)))
        val fixture = JSONObject(requireNotNull(javaClass.getResource("/sol-unsigned.json")).readText())
        val address = fixture.getString("address")
        val clock = fixture.getLong("expires") - 1000
        fun verify(levels: Levels) = fixture.checkedOrder(address, "SOL", ticket.side, levels, ticket.usd, clock)
        val levels = requireNotNull(ticket.levels)
        assertEquals(53.21, verify(levels).entry, 0.0)
        assertThrows(IllegalArgumentException::class.java) { verify(levels.copy(entry = 53.22)) }
        assertThrows(IllegalArgumentException::class.java) { verify(levels.copy(stop = 52.0)) }
        assertThrows(IllegalArgumentException::class.java) { verify(levels.copy(target = 58.0)) }
    }

    @Test fun leveragedCopiesPreserveTheExactSourceAndUseOnlyTheViewersOrderValue() {
        val size = LeveragedSize(25.0, 8)
        for (paper in listOf(true, false)) {
            val order = ticket.copy(paper = paper, levels = ticket.levels.takeUnless { paper }, sizing = size)
            val request = objectOf(*order.fields())
            assertEquals(source.id, request.getString("copyId"))
            assertEquals(25.0, request.getDouble("sizingUsd"), 0.0)
            assertEquals(8, request.getInt("leverage"))
            assertEquals(200.0, request.getDouble("usd"), 0.0)
            assertEquals(!paper, request.has("entry"))
            assertEquals(!paper, request.has("stop"))
            assertEquals(!paper, request.has("target"))
            assertFalse(request.has("riskUsd"))
            assertFalse(request.has("setupId"))
        }
    }

    @Test fun freshCopyConfirmationAndMarkAreRequiredAtBothWalletCheckpoints() {
        val ok = objectOf("ok" to true)
        val proof = ok.copyProof(source, now)
        ticket.requireWalletHandoff(room, now, proof)
        for (invalid in listOf(null, CopyProof("another", now), CopyProof(source.id, now - 20_000L),
            CopyProof(source.id, now + 1L))) {
            assertThrows(IllegalArgumentException::class.java) { ticket.requireWalletHandoff(room, now, invalid) }
        }
        for (invalid in listOf(JSONObject(), objectOf("ok" to false), objectOf("ok" to "true"))) {
            assertThrows(IllegalArgumentException::class.java) { invalid.copyProof(source, now) }
        }
        assertThrows(IllegalArgumentException::class.java) { ok.copyProof(source, now + 120_001L) }
        val refetch = room.copy(market = room.market.copy(markTime = now + 21_000L))
        assertThrows(IllegalArgumentException::class.java) { ticket.requireWalletHandoff(refetch, now + 21_000L, proof) }
        for (bad in listOf(room.copy(stale = true), room.copy(market = room.market.copy(symbol = "ETH")),
            room.copy(market = room.market.copy(markTime = now - 20_000L)),
            room.copy(market = room.market.copy(mark = 53.20)))) {
            assertThrows(IllegalArgumentException::class.java) { ticket.requireWalletHandoff(bad, now, proof) }
        }
    }

    @Test fun copyAlertOnlyNavigatesToItsMarketWithoutConstructingATrade() {
        val alert = objectOf("alerts" to JSONArray().put(objectOf("id" to "event", "symbol" to "SOL",
            "text" to "Exit", "time" to now, "copyExit" to true))).alerts().single()
        assertEquals("SOL", alert.copyMarket())
        assertNull(alert.destination())
        assertNull(alert.copy(symbol = "SOL/../").copyMarket())
        assertNull(alert.copy(positionId = "id").copyMarket())
        assertNull(alert.copy(setupId = "SOL-test", signalId = "sig").copyMarket())
        assertNull(alert.copy(copyExit = false).copyMarket())
    }
}
