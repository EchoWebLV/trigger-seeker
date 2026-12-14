package app.trigger.seeker

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TicketTest {
    private val plan = Setup(Discussion("SOL-breakout", listOf(), listOf()), "Breakout", "Long",
        100.0, 98.0, 104.0, "test", "Triggered", limit = 99.9,
        signalId = "s", started = 100, expires = 200)

    @Test fun indicativeSpotUsesSevenSignificantDigitsWithoutChangingTheRiskPrice() {
        val spot = .15797294963440112
        assertEquals("$0.1579729", indicativeUsd(spot))
        assertEquals("$100.00", indicativeUsd(100.0))
        assertEquals("$0.15797294963440112", exactUsd(spot))
        assertNotEquals(Levels(.1579729, .1579, .158).riskSize(10.0), Levels(spot, .1579, .158).riskSize(10.0))
    }

    @Test fun onlyFirstGuestActivationOnTheSameTicketCanKeepTheLocalForm() {
        val guest = User("guest", "Guest", "")
        val wallet = User("owner", "Wallet", "address")
        val page = Page.Trade(plan)
        assertTrue(page.keepGuestInputs(null, guest, true))
        assertFalse(page.keepGuestInputs(null, guest, false))
        assertFalse(page.keepGuestInputs(guest, null, true))
        assertFalse(page.keepGuestInputs(null, wallet, true))
        assertFalse(page.keepGuestInputs(guest, wallet, true))
        assertFalse(page.keepGuestInputs(wallet, guest, true))
        assertFalse(page.keepGuestInputs(guest, guest.copy(id = "new"), true))
        assertFalse(Page.Home(Tab.Profile).keepGuestInputs(null, guest, true))
    }

    @Test fun riskSizeFloorsToCentsAndMovesWithStop() {
        val long = Levels(100.0, 97.0, 106.0)
        val short = Levels(100.0, 103.0, 94.0)
        for (levels in listOf(long, short)) {
            assertEquals(33.33, levels.riskSize(1.0)!!, 0.0)
            val estimate = levels.estimate(33.33)
            assertEquals(.9999, estimate.loss.toDouble(), 1e-12)
            assertEquals(1.9998, estimate.gain.toDouble(), 1e-12)
            estimate.checkBudget(1.0)
        }
        assertEquals(50.0, long.copy(stop = 98.0).riskSize(1.0)!!, 0.0)
        assertEquals(502.5, Levels(1.005, 1.003, 1.01).riskSize(1.0)!!, 0.0)
        assertEquals(12.5, Levels(.000125, .000124, .00013).riskSize(.1)!!, 0.0)
        assertNull(long.copy(stop = 100.0).riskSize(1.0))
        listOf(.009, 0.0, 100000.01, Double.NaN, Double.POSITIVE_INFINITY).forEach {
            assertNull(long.riskSize(it))
        }
    }

    @Test fun ordersRejectExcessSizeIncorrectExitsAndMissingSignal() {
        val ticket = Ticket("SOL", "Long", 100.0, true, plan, Levels(100.0, 98.0, 104.0), 2.0)
        val invalid = listOf<() -> Ticket>(
            { ticket.copy(usd = 100.01) },
            { ticket.copy(usd = Double.NaN) },
            { ticket.copy(usd = .99, riskUsd = null) },
            { ticket.copy(usd = 1_000_000.01, riskUsd = null) },
            { ticket.copy(usd = 100_000.01, riskUsd = null, paper = false, levels = Levels(99.9, 97.0, 104.0)) },
            { ticket.copy(side = "Short") },
            { ticket.copy(levels = Levels(99.9, 98.0, 104.0)) },
            { ticket.copy(levels = Levels(100.0, 100.0, 104.0)) },
            { ticket.copy(levels = Levels(100.0, 98.0, 90.0)) },
            { ticket.copy(levels = Levels(100.0, 0.0, 104.0)) },
            { ticket.copy(levels = Levels(100.0, 98.0, Double.POSITIVE_INFINITY)) },
            { ticket.copy(original = plan.copy(signalId = "")) },
            { ticket.copy(original = null) },
            { ticket.copy(paper = false) },
        )
        invalid.forEach { action -> assertThrows(IllegalArgumentException::class.java) { action() } }
        assertTrue(validAmount(1_000_000.0, true))
        assertTrue(validAmount(100_000.0, false))
    }

    @Test fun bothModesPreserveEditedExitsAndOriginalLevelsForTheServer() {
        for (paper in listOf(true, false)) {
            val levels = Levels(if (paper) 100.00003 else 99.9, 97.5, 107.0)
            val usd = levels.riskSize(10.0)!!
            val ticket = Ticket("SOL", "Long", usd, paper, plan, levels, 10.0)
            val doc = objectOf(*ticket.fields())
            assertEquals("s", doc.getString("signalId"))
            assertEquals(100.0, doc.getDouble("originalEntry"), 0.0)
            assertEquals(98.0, doc.getDouble("originalStop"), 0.0)
            assertEquals(104.0, doc.getDouble("originalTarget"), 0.0)
            assertEquals(97.5, doc.getDouble("stop"), 0.0)
            assertEquals(107.0, doc.getDouble("target"), 0.0)
            assertEquals(10.0, doc.getDouble("riskUsd"), 0.0)
            assertEquals(usd, doc.getDouble("usd"), 0.0)
            if (paper) assertFalse(doc.has("entry")) else assertEquals(99.9, doc.getDouble("entry"), 0.0)
        }
    }

    @Test fun roundedPhoenixRiskIsRecheckedAgainstExactPinnedUnits() {
        val doc = JSONObject(requireNotNull(javaClass.getResource("/sol-unsigned.json")).readText())
        val request = plan.copy(entry = 53.21, target = 57.00, stop = 51.00)
        val checked = doc.checkedOrder(doc.getString("address"), "SOL", request, 200.0, doc.getLong("expires") - 1000)
        val exposure = checked.exposure()
        assertEquals(8.2875, exposure.loss.toDouble(), 0.0)
        exposure.checkBudget(8.29)
        exposure.checkBudget(null)
        assertThrows(IllegalArgumentException::class.java) { exposure.checkBudget(8.28) }
    }

    @Test fun liveExitsMustStillBracketAPassiveEntryAfterTickRounding() {
        val long = Levels(99.9, 99.0, 101.0)
        val short = Levels(100.1, 101.0, 99.0)
        val shortPlan = plan.copy(side = "Short", stop = 102.0, target = 96.0, limit = 100.1)
        assertNull(long.phoenixIssue("SOL", plan, 100.0))
        assertNull(short.phoenixIssue("SOL", shortPlan, 100.0))
        assertNotNull(long.copy(stop = 99.899).phoenixIssue("SOL", plan, 100.0))
        assertNotNull(short.copy(target = 100.099).phoenixIssue("SOL", shortPlan, 100.0))
        assertNotNull(long.phoenixIssue("SOL", plan, 99.8))
        assertNotNull(short.phoenixIssue("SOL", shortPlan, 100.2))
        assertNotNull(long.phoenixIssue("SOL", plan, null))
        assertNotNull(long.phoenixIssue("SOL", plan, 0.0))
        assertNotNull(long.phoenixIssue("UNKNOWN", plan, 100.0))
        assertNotNull(long.copy(entry = 97.0, stop = 95.0).phoenixIssue("SOL", plan, 100.0))
    }

    @Test fun handoffRechecksTheReviewedLimitAgainstTheNewMarkInBothDirections() {
        val short = plan.copy(side = "Short", stop = 102.0, target = 96.0, limit = 100.1)
        for (setup in listOf(plan, short)) {
            val long = setup.side == "Long"
            val reviewed = Levels(setup.limit, if (long) 99.0 else 101.0, if (long) 101.0 else 99.0)
            val ticket = Ticket("SOL", setup.side, 100.0, false, setup, reviewed, null)
            assertNull(reviewed.phoenixIssue("SOL", setup, 100.0))
            // The refreshed suggestion remains passive even when our reviewed order would cross.
            val updated = setup.copy(limit = if (long) 99.7 else 100.3)
            fun next(mark: Double) = Room(
                Market("SOL", "Solana", 100.0, 0.0, 0.0, mark, 0.0, 0.0, emptyList(), markTime = 150, updated = 150),
                emptyList(), listOf(updated), emptyList(), emptyList(), emptyList(), 150, false, emptySet(), emptySet(),
            )
            ticket.requireWalletHandoff(next(if (long) 99.95 else 100.05), 150)
            assertEquals(reviewed, ticket.levels)
            for (badMark in listOf(if (long) 99.8 else 100.2, 0.0, Double.NaN)) {
                assertThrows(IllegalArgumentException::class.java) {
                    ticket.requireWalletHandoff(next(badMark), 150)
                }
            }
            assertThrows(IllegalArgumentException::class.java) {
                ticket.requireWalletHandoff(next(100.0).copy(strategies = listOf(updated.copy(signalId = "other"))), 150)
            }
        }
    }

    @Test fun handoffRequiresFreshMarkTimeBeforeAndAfterWalletAuthorization() {
        val now = 50_000L
        val setup = plan.copy(expires = 100_000)
        val ticket = Ticket("SOL", "Long", 100.0, false, setup, Levels(99.9, 99.0, 101.0), null)
        fun next(markTime: Long?): Room {
            val data = objectOf("symbol" to "SOL", "name" to "Solana", "price" to 100.0, "change" to 0.0,
                "volume" to 0.0, "mark" to 100.0, "markTime" to markTime, "updated" to now)
            val market = objectOf("markets" to JSONArray().put(data)).markets().single()
            return Room(market, emptyList(), listOf(setup), emptyList(), emptyList(), emptyList(),
                now, false, emptySet(), emptySet())
        }
        val beforeUnlock = next(now - 19_000)
        ticket.requireWalletHandoff(beforeUnlock, now)
        ticket.requireWalletHandoff(next(now + 19_999), now)
        assertThrows(IllegalArgumentException::class.java) {
            ticket.requireWalletHandoff(beforeUnlock, now + 3_000)
        }
        for (time in listOf(null, 0L, now - 20_000, now + 20_000)) {
            assertThrows(IllegalArgumentException::class.java) { ticket.requireWalletHandoff(next(time), now) }
        }
    }

    @Test fun draggingAtBothEdgesCannotCrossEntryOrBecomeNonPositive() {
        for (entry in listOf(98000.0, 99.9, .000123)) {
            for (long in listOf(true, false)) {
                val levels = Levels(entry, if (long) entry * .98 else entry * 1.02, if (long) entry * 1.04 else entry * .96)
                val axis = PriceAxis.fit(listOf(Point(1, entry * .01)), levels)
                assertTrue(axis.fraction(levels.stop) in 0f..1f)
                for (fraction in listOf(-1f, 0f, .4f, .7f, 1f, 1.5f)) {
                    val stop = axis.dragged(fraction, entry, !long)
                    val target = axis.dragged(fraction, entry, long)
                    assertTrue(Levels(entry, stop, target).valid(if (long) "Long" else "Short"))
                }
            }
        }
    }
}
