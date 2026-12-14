package app.trigger.seeker

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TradeSetupTest {
    private val author = """{"id":"u","name":"me","address":""}"""
    private val room = JSONObject("""{
        "market":{"symbol":"SOL","name":"Solana","price":150.1,"change":-1.26,"volume":200000,"updated":2000},
        "chart":[[1000,150.1],[2000,151.2]],"updated":2000,
        "strategies":[{"id":"SOL-momentum","name":"Momentum","side":"Long","entry":150.1,
          "limit":149.98,"stop":149,"target":152.3,"ta":"RSI 14 · 60.1","reason":"test","status":"Triggered",
          "signalId":"active","started":1000,"expires":5000}],
        "positions":[{"id":"p","author":$author,"symbol":"SOL","side":"Long","entry":150.1,
          "size":1.5,"mark":151,"pnl":1.35,"opened":1000,"closed":0,"mode":"paper","status":"Open",
          "setupId":"SOL-momentum","stop":149,"target":152.3}]
    }""").room()
    private val pick = room.strategies.single()

    @Test fun paperCloseRequiresTheOwnerAPricedPositionAndFreshSelectedRoomAtConfirmation() {
        val position = room.positions.single()
        assertTrue(position.canClosePaper("u", "SOL", room.hasFreshQuote(2_000L)))
        assertFalse(position.canClosePaper("u", "SOL", room.hasFreshQuote(152_001L)))
        assertFalse(position.canClosePaper("u", "SOL", room.copy(stale = true).hasFreshQuote(2_000L)))
        assertFalse(position.canClosePaper("other", "SOL", true))
        // A profile may show another market. Its mark still has to be available.
        assertTrue(position.canClosePaper("u", "BTC", false))
        for (mark in listOf(0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            val latest = position.latestDetails(listOf(position.copy(mark = mark)), emptyList())
            assertFalse(latest.canClosePaper("u", "SOL", true))
            assertFalse(latest.canClosePaper("u", "BTC", true))
            assertEquals("N/A", latest.pnlText())
        }
        assertFalse(position.copy(closed = 10L).canClosePaper("u", "SOL", true))
        assertFalse(position.copy(mode = "phoenix").canClosePaper("u", "SOL", true))
    }

    @Test fun roomIncludesTechnicalAnalysisSeparateLimitAndActivePaperExits() {
        assertTrue(pick.triggered)
        assertEquals("RSI 14 · 60.1", pick.ta)
        assertEquals(149.98, pick.limit, 0.0)
        assertEquals(150.1, pick.entry, 0.0)
        val position = room.positions.single()
        assertTrue(position.open)
        assertEquals(pick.discussion.id, position.setupId)
        assertEquals(pick.stop, position.stop!!, 0.0)
        assertEquals(pick.target, position.target!!, 0.0)
    }

    @Test fun paperTicketSendsSetupExitsAndLocksDirectionOnlyForTriggeredPlans() {
        fun paperFields(symbol: String, side: String, usd: Double, setup: Setup?) =
            Ticket(symbol, side, usd, true, setup, setup?.let { Levels(it.entry, it.stop, it.target) }, null).fields()
        val fields = objectOf(*paperFields("SOL", "Long", 100.0, pick))
        assertEquals(10, fields.length())
        assertEquals(pick.signalId, fields.getString("signalId"))
        assertEquals(pick.entry, fields.getDouble("originalEntry"), 0.0)
        assertEquals(pick.stop, fields.getDouble("originalStop"), 0.0)
        assertEquals(pick.target, fields.getDouble("originalTarget"), 0.0)
        assertEquals(100.0, fields.getDouble("usd"), 0.0)
        assertEquals(pick.discussion.id, fields.getString("setupId"))
        assertEquals(pick.stop, fields.getDouble("stop"), 0.0)
        assertEquals(pick.target, fields.getDouble("target"), 0.0)
        val manual = objectOf(*paperFields("SOL", "Short", 10.0, null))
        assertEquals(setOf("symbol", "side", "usd"), manual.keys().asSequence().toSet())
        assertThrows(IllegalArgumentException::class.java) { paperFields("SOL", "Short", 10.0, pick) }
        assertThrows(IllegalArgumentException::class.java) { paperFields("BTC", "Long", 10.0, pick) }
        assertThrows(IllegalArgumentException::class.java) {
            paperFields("SOL", "Long", 10.0, pick.copy(status = "Watching"))
        }
        val short = pick.copy(side = "Short", target = pick.stop, stop = pick.target)
        assertTrue(short.tradable)
        assertEquals("Short", objectOf(*paperFields("SOL", "Short", 10.0, short)).getString("side"))
    }

    @Test fun markChangeDoesNotReplaceReviewedLimitButSignalChangesInvalidateIt() {
        assertTrue(pick.stillTriggered(pick.copy(limit = 149.95)))
        assertFalse(pick.stillTriggered(null))
        listOf(pick.copy(status = "Watching"), pick.copy(side = "Short"), pick.copy(entry = 150.2),
            pick.copy(target = 153.0), pick.copy(stop = 148.0), pick.copy(signalId = "replacement"),
            pick.copy(discussion = pick.discussion.copy(id = "SOL-pullback"))).forEach {
            assertFalse(pick.stillTriggered(it))
        }
        assertFalse(pick.copy(stop = pick.entry).tradable)
        assertFalse(pick.copy(target = Double.NaN).tradable)
    }

    @Test fun chartDirectionUses24hForDailyAndEndpointsForLongerRanges() {
        assertEquals(-1.26, chartChange("1D", room.market.change, room.chart), 0.0)
        for (range in listOf("1W", "1M")) {
            assertTrue(chartChange(range, -2.0, room.chart) > 0)
            assertTrue(chartChange(range, 2.0, room.chart.reversed()) < 0)
            assertEquals(0.0, chartChange(range, 1.0, listOf(Point(1, 150.0))), 0.0)
            assertTrue(chartChange(range, 1.0, emptyList()).isNaN())
        }
        assertEquals(0.0, chartChange("1D", -2.0, room.chart, room.chart.first()), 0.0)
        assertEquals("N/A", signed(Double.NaN))
        assertEquals(Up, changeColor(1.0))
        assertEquals(Down, changeColor(-1.0))
        assertEquals(PaperWhite, changeColor(0.0))
        assertEquals(Muted, changeColor(Double.NaN))
    }
}
