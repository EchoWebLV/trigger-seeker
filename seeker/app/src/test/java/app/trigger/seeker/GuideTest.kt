package app.trigger.seeker

import kotlinx.coroutines.Job
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class GuideTest {
    private val now = 4_000_000L
    private fun guide() = JSONObject("""{"strength":"Moderate","leverage":5,"reason":"1.12× volume · RSI 59",
        "stopPct":1,"cap":null,"expires":4040000}""")
    private fun setup(value: Any? = guide()) = JSONObject("""{"id":"SOL-momentum","signalId":"one","name":"Momentum",
        "side":"Long","entry":100,"limit":99.95,"stop":99,"target":102,"reason":"Trend",
        "status":"Triggered","started":3500000,"expires":4100000}""").put("leverageGuide", value)
    private fun room(plan: JSONObject = setup(), spot: Double = 100.0) = JSONObject("""{
        "market":{"symbol":"SOL","name":"Solana","price":$spot,"updated":4000000,"mark":100,"markTime":4000000},
        "chart":[],"updated":4000000,"strategies":[$plan]}""").room()
    private fun feed(plan: JSONObject = setup(), spot: Double = 100.0) = JSONObject("""{
        "items":[{"symbol":"SOL","price":$spot,"rank":1,"setup":$plan}],
        "updated":4000000,"scanned":1,"total":1}""").opportunities()

    private val initial = room()
    private val market = initial.market
    private val plan = initial.strategies.single()
    private val config = SizingConfig("SOL", now, 2, listOf(LeverageTier(20, 2000)))
    private val exposure = CrossExposure("SOL", now, 100.0, 0.0, 0.0, 0L)
    private val limits = TicketLimits(config, exposure, loading = false, checkingAccount = false)
    private val balance = PhoenixAccount("wallet", now, true, 0.0, 0.01,
        100.0, 100.0, 100.0, 0.5, emptyList(), 0)
    private fun draft(paper: Boolean = false) = TicketDraft(Page.Trade(plan, startPhoenix = !paper), "SOL", market)
    private fun TicketDraft.choice(
        next: Room = initial, caps: TicketLimits = limits, account: PhoenixAccount? = balance, at: Long = now,
    ) = guideChoice(next, caps, market.price, account, "wallet", at)

    @Test fun replayShowsObservedLossesAndWarningsIndependentlyOfTechnicalAlignment() {
        val raw = setup(guide().put("strength", "Very strong").put("leverage", 10).put("stopPct", 0.5))
            .put("stop", 99.5)
        val result = JSONObject("""{"trades":8,"losses":5,"winRate":25,"mean":-0.1,"drawdown":4}""")
        val snapshot = feed(raw.put("score", result))
        val item = snapshot.items.single()
        val score = requireNotNull(item.setup.score)
        assertEquals("Very strong", snapshot.guideFor(item, market, now)?.strength)
        assertEquals("8 trades · 5 losses", score.sampleLabel) // two wins and one flat
        assertEquals(25.0, score.winRate!!, 0.0)
        assertEquals(-0.1, score.mean!!, 0.0)
        assertEquals(4.0, score.drawdown!!, 0.0)
        assertTrue(score.negativeAverage)
        assertTrue(score.smallSample)
        assertTrue(score.copy(trades = 9).smallSample)
        assertFalse(score.copy(trades = 10).smallSample)
        assertFalse(score.copy(mean = 0.0).negativeAverage)
        assertEquals("1 trade · 1 loss", score.copy(trades = 1, losses = 1).sampleLabel)
    }

    @Test fun missingOrMalformedScoresNeverCreateFictitiousResultsOrBreakSetup() {
        val result = JSONObject("""{"trades":3,"winRate":33.33,"mean":0.1}""")
        fun current() = feed(setup().put("score", result)).items.single().setup.score
        assertEquals("3 trades", current()?.sampleLabel)
        for (invalid in listOf("1", 1.5, 4, -1)) {
            result.put("losses", invalid)
            assertNull(current()?.losses)
        }
        result.put("trades", 0)
        val zero = requireNotNull(current())
        assertFalse(zero.smallSample)
        assertFalse(zero.negativeAverage)
        assertNull(zero.winRate)
        assertEquals("No completed trades", zero.sampleLabel)
        result.put("trades", -2)
        assertNull(current())
        result.remove("trades")
        assertNull(current())
    }

    @Test fun ticketUsesReplayFromTheLatestGuideAndRejectsHeldTapAfterReplayChange() {
        val draft = draft()
        val old = draft.choice()!!
        val latest = room(setup().put("score", JSONObject("""{"trades":12,"losses":7,"mean":-0.1}""")))
        val shown = requireNotNull(draft.choice(latest))
        assertEquals(latest.strategies.single().score, shown.replay)
        assertTrue(shown.replay!!.negativeAverage)
        draft.useGuide(old, shown)
        assertEquals("1", draft.leverage)
        draft.useGuide(shown, draft.choice(latest))
        assertEquals("5", draft.leverage)
    }

    @Test fun verySmallReplayResultsKeepADirectionAndAvoidRoundingToZero() {
        assertEquals("-0.0004%", replayPercent(-0.0004, true))
        assertEquals("+0.003%", replayPercent(0.003, true))
        assertEquals("0.001%", replayPercent(0.001))
        assertEquals("0.00%", replayPercent(0.0))
        assertEquals("N/A", replayPercent(null))
    }

    @Test fun independentRefreshPreservesSetupIdentityAndNeverSelectsLeverage() {
        val scan = feed()
        val guide = scan.guideFor(scan.items.single(), market, now)!!
        assertEquals(guide, initial.leverageGuides[plan])
        assertEquals(5, guide.leverage)
        assertTrue(guide.lossText!!.contains("5.00%"))
        val next = room(setup(guide().put("leverage", 6)))
        assertEquals(plan, next.strategies.single())
        assertEquals(plan, room(setup(null)).strategies.single())
        val draft = draft()
        val shown = draft.choice()!!
        assertEquals("1", draft.leverage)
        draft.useGuide(shown, draft.choice(next))
        assertEquals("1", draft.leverage)
        draft.useGuide(shown, draft.choice())
        assertEquals("5", draft.leverage)
        assertEquals("10", draft.amount)
        assertEquals("99", draft.stop)
        assertEquals("102", draft.target)
        assertEquals(20, limits.maximum(10.0, plan.limit, plan.side, false, true))
        draft.leverage = "15"
        assertEquals(6, draft.choice(next)!!.sizing.leverage)
        assertEquals("15", draft.leverage)
    }

    @Test fun invalidOrMissingGuidesKeepTheUnderlyingSignalAndManualTicketUsable() {
        val invalid = listOf(
            "strength" to "Elite", "strength" to "Base", "reason" to "", "reason" to 10,
            "leverage" to 2, "leverage" to 11, "leverage" to 5.2, "leverage" to "5",
            "leverage" to JSONObject.NULL, "cap" to "unknown", "cap" to 1,
            "stopPct" to 0, "stopPct" to 0.9, "stopPct" to "1", "expires" to "4040000",
            "expires" to 4040000.1, "expires" to 4100001,
        ).map { (key, value) -> guide().put(key, value) } + listOf(
            null, "bad", JSONObject.NULL, guide().apply { remove("cap") },
            guide().put("strength", "Strong").put("leverage", 7), // stop impact above 6%
        )
        invalid.forEach { bad ->
            val feed = feed(setup(bad))
            assertEquals(plan, feed.current(now).single().setup)
            assertNull(bad.toString(), feed.guideFor(feed.items.single(), market, now))
            assertNull(draft().choice(room(setup(bad))))
        }
    }

    @Test fun bothEndsOfTheRangeCanBeChosenWithoutChangingTheDefault() {
        for ((strength, multiple) in listOf("Base" to 3, "Very strong" to 10)) {
            val raw = guide().put("strength", strength).put("leverage", multiple).put("stopPct", 0.5)
            val snapshot = room(setup(raw).put("stop", 99.5))
            val draft = TicketDraft(Page.Trade(snapshot.strategies.single()), "SOL", market)
            val choice = draft.choice(snapshot)!!
            assertEquals(multiple, choice.sizing.leverage)
            assertEquals("1", draft.leverage)
            draft.useGuide(choice, draft.choice(snapshot))
            assertEquals(multiple.toString(), draft.leverage)
        }
    }

    @Test fun strengthAndCapsStaySeparateAndUnavailableHasNoShortcut() {
        val short = setup(guide().put("strength", "Very strong").put("cap", "stop").put("leverage", 6))
            .put("side", "Short").put("limit", 100.05).put("stop", 101).put("target", 98)
        val scan = feed(short)
        val guide = scan.guideFor(scan.items.single(), market, now)!!
        assertEquals("Very strong", guide.strength)
        assertTrue(guide.capText!!.contains("stop"))
        assertEquals(6, guide.leverage)
        val noFit = setup(guide().put("leverage", JSONObject.NULL).put("cap", "market")
            .put("reason", "Market size limits at $10"))
        val unavailable = feed(noFit)
        val explanation = unavailable.guideFor(unavailable.items.single(), market, now)!!
        assertNull(explanation.leverage)
        assertNull(explanation.lossText)
        assertNull(draft().choice(room(noFit)))
    }

    @Test fun recurringScansRenewOtherMarketsBeyondTheOriginalCacheWindow() = runBlocking {
        val firstPoll = now - 180_000
        val old = market.copy(updated = firstPoll, fetchedAt = firstPoll)
        var listed = listOf(old)
        var pending: Job? = null
        var refreshes = 0
        for (clock in firstPoll..now step 15_000L) {
            val scan = feed(setup(guide().put("expires", clock + 40_000))).copy(updated = clock)
            val item = scan.items.single()
            pending = startOpportunityScan(pending, {
                refreshes++
                listed = listOf(market.copy(updated = clock, fetchedAt = clock))
            }) {
                assertNotNull(scan.guideFor(item, listed.single(), clock))
            }
            assertSame(pending, startOpportunityScan(pending, { fail("Duplicate quotes") }) { fail("Duplicate scan") })
            pending.join()
        }
        assertEquals(13, refreshes)
        val scan = feed()
        assertNull(scan.guideFor(scan.items.single(), old, now))
        assertEquals(5, scan.guideFor(scan.items.single(), listed.single(), now)?.leverage)
    }

    @Test fun guideUsesFullSpotAndRoundsOnlyTheLargestDistanceBeforeTheSixPercentCheck() {
        fun check(raw: JSONObject, spot: Double, expected: Int?) {
            val scan = feed(raw, spot)
            assertEquals(expected, scan.guideFor(scan.items.single(), market, now)?.leverage)
            val snapshot = room(raw, spot)
            val draft = TicketDraft(Page.Trade(snapshot.strategies.single()), "SOL", snapshot.market)
            draft.chooseExecution("Limit")
            assertEquals(expected, draft.choice(snapshot)?.sizing?.leverage)
        }
        // 100 - 98.8 is 1.2000000000000028 in binary floating point.
        check(setup(guide().put("stopPct", 1.2)).put("stop", 98.8), 100.0, 5)
        check(setup(guide().put("stopPct", 1.20000000002)).put("stop", 98.8), 100.000000000022, 5)
        fun seven(stop: Double, pct: Double) = setup(
            guide().put("strength", "Strong").put("leverage", 7).put("stopPct", pct)
        ).put("entry", 98).put("limit", 97.95).put("stop", stop)
        check(seven(97.16, 0.857142857143), 98.0, 7)
        check(seven(97.15999999, 0.857142867347), 98.0, null)
        val spot = 100.00004 // Rounds to 100 for the setup, but makes 6× exceed 6%.
        val distance = 1.00003959998
        check(setup(guide().put("stopPct", distance)), spot, 5)
        check(setup(guide().put("stopPct", distance).put("leverage", 6)), spot, null)
        check(setup(guide().put("leverage", 6)), spot, null)
        check(setup(guide().put("leverage", 6)), 99.999999, 6)
    }

    @Test fun feedRequiresFreshMatchingLiveMarketAndActiveSignal() {
        val scan = feed()
        val item = scan.items.single()
        assertNotNull(scan.guideFor(item, market, now + 39_999))
        assertNull(scan.guideFor(item, market, now + 40_000))
        assertNull(scan.guideFor(item, market.copy(liveEnabled = false), now))
        assertNull(scan.guideFor(item, market.copy(stale = true), now))
        assertNull(scan.guideFor(item, market.copy(symbol = "BTC"), now))
        assertNull(scan.guideFor(item.copy(price = 101.0), market, now))
        assertNull(scan.copy(updated = 0).guideFor(item, market, now))
        assertNull(scan.copy(updated = now - SCAN_WINDOW - 1).guideFor(item, market, now))
        assertNull(scan.copy(updated = now + 1).guideFor(item, market, now))
        val inactive = feed(setup().put("status", "Watching"))
        assertNull(inactive.guideFor(inactive.items.single(), market, now))
    }

    @Test fun onlyOriginalActiveLevelsAndMatchingDirectionalPlansQualify() {
        val draft = draft()
        assertNull(draft.choice(initial.copy(stale = true)))
        assertNull(draft.choice(initial.copy(market = market.copy(markTime = now - 20_000))))
        assertNull(draft.choice(initial.copy(market = market.copy(liveEnabled = false))))
        assertNull(draft.choice(room(setup().put("signalId", "different"))))
        assertNotNull(draft.choice(room(setup().put("limit", 99.90))))
        draft.chooseExecution("Limit")
        assertNull(draft.choice(room(setup().put("limit", 99.90))))
        assertNull(draft.choice(room(setup().put("target", 103))))
        assertNull(draft.choice(room(setup(guide().put("expires", now)))))
        draft.stop = "99.1"
        assertNull(draft.choice())
        draft.stop = "99"
        draft.target = "102.01"
        assertNull(draft.choice())
        draft.target = "102"
        assertNotNull(draft.choice())
        draft.chooseMode("Dollar risk")
        draft.amount = "10"
        assertNull(draft.choice())
        assertNull(TicketDraft(Page.Trade(null), "SOL", market).choice())
        val source = CopySource("id", "Phoenix", "actor", "SOL", "Long", 100.0, 10.0,
            now - 100, now, "", "", "", "id", "Ada", false)
        assertNull(TicketDraft(Page.Trade(null, source), "SOL", market).choice())
    }

    @Test fun marketGuidanceUsesTheCurrentMarkAndDoesNotApplyAnOldChoice() {
        val draft = draft()
        val displayed = requireNotNull(draft.choice())
        assertEquals(100.0, displayed.marketMark!!, 0.0)
        val moved = initial.copy(market = market.copy(mark = 100.15))
        val next = requireNotNull(draft.choice(moved))
        assertTrue(next.guide.stopPct > displayed.guide.stopPct)
        draft.useGuide(displayed, next)
        assertEquals("1", draft.leverage)
        assertNull(draft.choice(initial.copy(market = market.copy(mark = 100.50))))
        val opposite = exposure.copy(netBaseLots = -5L, netUsd = -5.0, grossUsd = 5.0)
        assertNull(draft.choice(caps = limits.copy(account = opposite)))
        draft.chooseExecution("Limit")
        draft.useGuide(displayed, draft.choice())
        assertEquals("1", draft.leverage)
    }

    @Test fun staleTapCannotSwitchVenueAmountOrBypassLimitsAndFunding() {
        val draft = draft()
        val displayed = draft.choice()!!
        draft.amount = "25"
        draft.useGuide(displayed, draft.choice())
        assertEquals("1", draft.leverage)
        draft.amount = "10"
        val invalid = listOf(
            draft.choice(caps = limits.copy(config = null)),
            draft.choice(caps = limits.copy(config = config.copy(asOf = now - 60_000))),
            draft.choice(caps = limits.copy(account = null)),
            draft.choice(caps = limits.copy(account = exposure.copy(asOf = now - 20_000))),
            draft.choice(caps = limits.copy(account = exposure.copy(collateralUsd = 9.0))),
            draft.choice(caps = limits.copy(account = exposure.copy(netBaseLots = 1999))),
            draft.choice(account = null), draft.choice(account = balance.copy(address = "other")),
            draft.choice(account = balance.copy(availableUsd = 9.0)),
            draft.choice(account = balance.copy(asOf = now - 20_000)),
            draft.choice(room(setup(guide().put("expires", now)))),
        )
        invalid.forEach {
            assertNull(it)
            draft.useGuide(displayed, it)
            assertEquals("1", draft.leverage)
        }
        draft.chooseVenue("Paper", market)
        val paper = draft.choice(caps = limits.copy(account = null), account = null)!!
        draft.useGuide(displayed, paper)
        assertEquals("1", draft.leverage)
        draft.useGuide(paper, draft.choice())
        assertEquals("5", draft.leverage)
        draft.amount = "500"
        assertNull(draft.choice())
        assertEquals("5", draft.leverage)
    }
}
