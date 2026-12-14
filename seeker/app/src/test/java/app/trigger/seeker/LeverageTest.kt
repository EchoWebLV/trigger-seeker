package app.trigger.seeker

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LeverageTest {
    private val fixture = JSONObject(requireNotNull(javaClass.getResource("/sol-unsigned.json")).readText())
    private val now = fixture.getLong("expires") - 30_000L
    private val address = fixture.getString("address")
    private val levels = Levels(53.21, 51.00, 57.00)
    private val amount = LeveragedSize(25.0, 8)
    private val live = Ticket("SOL", "Long", 200.0, false, null, levels, null,
        sizing = amount, manualLive = true)
    private val plan = Setup(Discussion("SOL-breakout", listOf(), listOf()), "Breakout", "Long",
        53.21, 51.00, 57.00, "Trend", "Triggered", limit = 53.21,
        signalId = "active", started = now - 1_000L, expires = now + 60_000L)

    private fun tier(leverage: Any, lots: Any) = objectOf("maxLeverage" to leverage, "maxSizeBaseLots" to lots)
    private fun market(vararg tiers: JSONObject) = objectOf(
        "symbol" to "SOL", "asOf" to now, "baseLotsDecimals" to 2,
        "tiers" to JSONArray(if (tiers.isEmpty()) arrayOf(tier(20, 400), tier(5, 800)) else tiers),
    )
    private val config = market().sizingConfig("SOL", now)!!
    private fun account() = objectOf("symbol" to "SOL", "asOf" to now, "collateralUsd" to 50.0,
        "grossUsd" to 150.0, "netUsd" to -100, "netBaseLots" to -200)
    private fun echo() = JSONObject(fixture.toString()).put("leverage", 8).put("sizingUsd", 25).put("exposure", account())

    @Test fun sizingUsesExactCentsAndOnlyTheRequestedTotalChangesProfitAndLoss() {
        val size = LeveragedSize(1.11, 17)
        assertEquals(18.87, size.usd, 0.0)
        val paper = Ticket("SOL", "Long", size.usd, true, null, null, null, sizing = size)
        val fields = objectOf(*paper.fields())
        assertEquals(5, fields.length())
        assertEquals(17, fields.getInt("leverage"))
        assertEquals(1.11, fields.getDouble("sizingUsd"), 0.0)
        assertEquals(18.87, fields.getDouble("usd"), 0.0)
        assertEquals(-0.1887, adverseMove(paper.usd), 1e-12)
        val projection = Levels(100.0, 90.0, 120.0).estimate(size.usd)
        assertEquals(1.887, projection.loss.toDouble(), 0.0)
        assertEquals(3.774, projection.gain.toDouble(), 0.0)
        assertTrue(projection.exceeds(size))
        assertFalse(projection.exceeds(null))
        assertFalse(Levels(100.0, 95.0, 120.0).estimate(200.0).exceeds(amount))
        val response = objectOf("id" to "p", "leverage" to 17, "sizingUsd" to 1.11)
        assertTrue(paper.confirmedBy(response))
        assertFalse(paper.confirmedBy(response.put("leverage", "17")))
        assertFalse(paper.confirmedBy(objectOf("id" to "p")))
    }

    @Test fun malformedSizingCannotBypassLegacyCapsRiskOrSourceChecks() {
        val risk = levels.riskSize(2.0)!!
        val original = Ticket("SOL", "Long", risk, true, plan, levels, 2.0)
        val serialized = objectOf(*original.fields())
        assertTrue(serialized.has("riskUsd"))
        assertFalse(serialized.has("leverage"))
        assertFalse(serialized.has("sizingUsd"))
        listOf<() -> Any>(
            { LeveragedSize(1.234, 2) }, { LeveragedSize(0.99, 2) }, { LeveragedSize(1.0, 1) },
            { LeveragedSize(Double.NaN, 2) }, { LeveragedSize(1.0, -1) },
            { original.copy(sizing = amount, usd = amount.usd) },
            { live.copy(usd = 199.99) }, { live.copy(manualLive = false) },
            { live.copy(levels = null) }, { live.copy(symbol = "SILVER") },
            { live.copy(original = plan) }, { live.copy(side = "Short") },
            { live.copy(sizing = LeveragedSize(25_000.01, 4), usd = 100_000.04) },
            { original.copy(sizing = LeveragedSize(100_000.01, 10), usd = 1_000_000.10, riskUsd = null) },
        ).forEach { invalid -> assertThrows(IllegalArgumentException::class.java) { invalid() } }
        for (paper in listOf(true, false)) {
            val strategy = live.copy(paper = paper, original = plan, manualLive = false)
            val fields = objectOf(*strategy.fields())
            assertEquals(plan.signalId, fields.getString("signalId"))
            assertEquals(8, fields.getInt("leverage"))
            assertEquals(200.0, fields.getDouble("usd"), 0.0)
            assertFalse(fields.has("riskUsd"))
        }
    }

    @Test fun tierInterpolationAndNettingDetermineEachSelectedMultiplierAndMaximum() {
        val limits = market(tier(25, 1000), tier(5, 2000)).sizingConfig("SOL", now)!!
        assertEquals(25L, limits.leverageAtLots(0))
        assertEquals(25L, limits.leverageAtLots(1000))
        assertEquals(24L, limits.leverageAtLots(1001))
        assertEquals(15L, limits.leverageAtLots(1500))
        assertEquals(5L, limits.leverageAtLots(2000))
        assertEquals(1L, limits.leverageAtLots(2001))
        // At $100 per SOL and 100 lots per SOL, $100 × 15 equals 1,500 lots.
        assertEquals(15, limits.maxLeverage(100.0, 100.0, "Long", false))
        assertEquals(25, limits.maxLeverage(100.0, 100.0, "Long", true, -1500))
        assertEquals(1, limits.maxLeverage(100.0, 100.0, "Short", true, -2000))
        assertFalse(limits.allowed(100.0, 9, 100.0, "Long", true, -3000))
        assertTrue(limits.allowed(100.0, 25, 100.0, "Long", true, -3000))
        assertEquals(2, limits.maxLeverage(50_000.0, 100_000.0, "Long", true))
        assertEquals(1, limits.maxLeverage(50_000.01, 100_000.0, "Long", true))
        assertEquals(2, limits.maxLeverage(500_000.0, 100_000.0, "Long", false))
        val tight = market(tier(10, 100)).sizingConfig("SOL", now)!!
        assertFalse(tight.allowed(10.01, 10, 100.0, "Long", false))
        assertTrue(tight.allowed(10.01, 10, 100.0, "Long", true))
        assertFalse(tight.allowed(10.01, 10, 100.0, "Long", true, 1))
        val pump = market(tier(30, 20)).put("symbol", "PUMP").put("baseLotsDecimals", -2)
            .sizingConfig("PUMP", now)!!
        assertEquals(20, pump.maxLeverage(1.0, .01, "Short", false))
    }

    @Test fun unusableTiersAndExposureFailClosedAndExpireIndependently() {
        val invalidTiers = listOf(
            market(tier(20, 100), tier(21, 200)), market(tier(20, 100), tier(20, 100)),
            market(tier(0, 100)), market(tier(5.5, 100)), market(tier(10, -1)),
            market(tier("10", 100)), market(tier(10, "100")), market(tier(10, 9_007_199_254_740_992L)),
            market().put("tiers", JSONArray()), market().put("baseLotsDecimals", 0), market().put("symbol", "BTC"),
            market().put("asOf", now + 5_001), market().put("asOf", now - 60_000),
        )
        invalidTiers.forEach { assertNull(it.sizingConfig("SOL", now)) }
        assertTrue(config.current("SOL", now + 59_999))
        assertFalse(config.current("SOL", now + 60_000))
        assertFalse(config.current("BTC", now))
        val exposure = account().crossExposure("SOL", now)!!
        assertTrue(exposure.current("SOL", now + 19_999))
        assertFalse(exposure.current("SOL", now + 20_000))
        assertFalse(exposure.current("BTC", now))
        assertEquals(3.0, exposure.currentRatio, 0.0)
        assertEquals(1.5, exposure.afterFill("Long", 75.0), 0.0)
        assertEquals(2.0, exposure.afterFill("Long", 150.0), 0.0)
        assertEquals(4.5, exposure.afterFill("Short", 75.0), 0.0)
        for ((key, bad) in listOf("symbol" to "ETH", "grossUsd" to -1, "netUsd" to -151,
            "collateralUsd" to 0, "netBaseLots" to -1.2, "netBaseLots" to "-200", "netBaseLots" to 100,
            "asOf" to now + 5_001, "asOf" to now - 20_000, "asOf" to now.toString(), "netUsd" to "0")) {
            assertNull(key, account().put(key, bad).crossExposure("SOL", now))
        }
        account().keys().asSequence().toList().forEach { key ->
            assertNull(key, account().also { it.remove(key) }.crossExposure("SOL", now))
        }
    }

    @Test fun previewRequiresExactMetadataAndRoundedLotsBeforeWalletAndRiskChecks() {
        fun checked(doc: JSONObject, caps: SizingConfig? = config, ticket: Ticket = live) =
            doc.checkedPreview(address, ticket, caps, null, now)
        val preview = checked(echo())
        assertEquals(199.5375, preview.notional.toDouble(), 0.0)
        assertEquals(8.2875, preview.order.exposure().loss.toDouble(), 0.0)
        assertEquals(2.99075, preview.account!!.afterFill("Long", preview.notional.toDouble()), 1e-12)
        preview.checkTime(now + 19_999)
        assertThrows(IllegalArgumentException::class.java) { preview.checkTime(now + 20_000) }
        val single = checked(fixture, caps = null, ticket = live.copy(sizing = null))
        assertNull(single.account)
        single.checkTime(now + 25_000)
        val wrong = listOf(fixture, echo().put("sizingUsd", 25.01), echo().put("sizingUsd", "25"),
            echo().put("leverage", 7), echo().put("leverage", 8.5), echo().put("exposure", JSONObject.NULL),
            echo().put("exposure", account().put("collateralUsd", 24.99)),
            echo().put("exposure", account().put("asOf", now - 20_000)),
            echo().put("exposure", account().put("netBaseLots", -10_000)),
            echo().put("baseLots", "374"), echo().put("entryTicks", "5320"))
        wrong.forEach { doc -> assertThrows(IllegalArgumentException::class.java) { checked(doc) } }
        assertThrows(IllegalArgumentException::class.java) { checked(echo(), null) }
        val atLimit = market(tier(8, 175)).sizingConfig("SOL", now)
        checked(echo(), atLimit)
        val overLimit = market(tier(8, 174)).sizingConfig("SOL", now)
        assertThrows(IllegalArgumentException::class.java) { checked(echo(), overLimit) }
    }

    @Test fun marketDataCannotAuthorizeAnotherSymbolAndStaleLimitsLeaveLegacyOrdersUsable() {
        val paper = live.copy(paper = true, levels = null, manualLive = false)
        val legacy = paper.copy(sizing = null)
        legacy.checkSizing(null, null, 53.21, now)
        paper.checkSizing(config, null, 53.21, now)
        assertThrows(IllegalArgumentException::class.java) { paper.checkSizing(config, null, 53.21, now + 60_000) }
        assertThrows(IllegalArgumentException::class.java) { paper.checkSizing(null, null, 53.21, now) }
        assertThrows(IllegalArgumentException::class.java) { live.checkSizing(config, null, 53.21, now) }
        val cross = account().crossExposure("SOL", now)!!
        live.checkSizing(config, cross, 53.21, now)
        assertThrows(IllegalArgumentException::class.java) { live.checkSizing(config, cross, 53.21, now + 20_000) }
        assertThrows(IllegalArgumentException::class.java) {
            live.checkSizing(config, cross.copy(symbol = "BTC"), 53.21, now)
        }
        val small = cross.copy(collateralUsd = 15.0)
        assertEquals(OVER_COLLATERAL, amount.limitIssue(config, small, "SOL", "Long", false, 53.21, now))
        val reduced = market(tier(4, 500)).sizingConfig("SOL", now)
        assertEquals(OVER_TIER, amount.limitIssue(reduced, cross, "SOL", "Long", false, 53.21, now))
        val old = config.copy(asOf = now - 59_000)
        val preview = echo().checkedPreview(address, live, old, cross, now)
        assertEquals(now + 1_000, preview.expires)
        assertThrows(IllegalArgumentException::class.java) { preview.checkTime(now + 1_000) }
    }

    @Test fun manualLiveRequiresItsOwnPassiveLimitAndFreshQuotesAndBothExits() {
        val quote = Market("SOL", "Solana", 53.21, .5, 1.0, 53.219, 0.0, 0.0, listOf(),
            markTime = now, updated = now)
        val room = Room(quote, emptyList(), emptyList(), emptyList(), emptyList(), emptyList(),
            now, false, emptySet(), emptySet())
        val fields = objectOf(*live.fields())
        assertEquals(setOf("entry", "stop", "target", "symbol", "side", "usd", "leverage", "sizingUsd"),
            fields.keys().asSequence().toSet())
        live.requireWalletHandoff(room, now)
        assertEquals("53.21", passiveInput(quote, "SOL", "Long"))
        assertEquals("53.22", passiveInput(quote, "SOL", "Short"))
        for (blocked in listOf(quote.copy(mark = 53.20), quote.copy(liveEnabled = false),
            quote.copy(symbol = "ETH"), quote.copy(markTime = now - 20_000))) {
            assertThrows(IllegalArgumentException::class.java) { live.requireWalletHandoff(room.copy(market = blocked), now) }
        }
        assertTrue(quote.canReviewPhoenix(plan, now))
        assertFalse(quote.copy(liveEnabled = false).canReviewPhoenix(plan, now))
        assertFalse(quote.copy(stale = true).canReviewPhoenix(plan, now))
        assertFalse(quote.copy(symbol = "BTC").canReviewPhoenix(plan, now))
        assertTrue(quote.canReviewPhoenix(plan.copy(limit = 0.0), now))
        assertFalse(Page.Trade(plan, startPhoenix = false, newsAmount = 25).startPhoenix)
        assertTrue(Page.Trade(plan, newsAmount = 25).startPhoenix)
        assertTrue(Page.Trade(null).startPhoenix)
    }

    @Test fun aPublicPaperPositionShowsOnlyItsOwnSizingAndNeverMultipliesPnlAgain() {
        val author = objectOf("id" to "u", "name" to "name")
        val data = objectOf("id" to "p", "symbol" to "SOL", "mode" to "paper", "author" to author,
            "entry" to 50.0, "side" to "Long", "size" to 4, "mark" to 52, "pnl" to 8, "opened" to 1,
            "closed" to 0, "status" to "Open", "leverage" to 8, "sizingUsd" to 25)
        fun parsed() = objectOf("user" to author, "positions" to JSONArray().put(data)).profile().positions.single()
        val position = parsed()
        assertEquals(8, position.leverage)
        assertEquals(25.0, position.sizingUsd!!, 0.0)
        assertEquals(4.0, position.size, 0.0)
        assertEquals(8.0, position.pnl, 0.0)
        data.put("mode", "phoenix")
        assertNull(parsed().leverage)
        assertNull(parsed().sizingUsd)
        data.put("mode", "paper").put("sizingUsd", 0.0001)
        assertNull(parsed().leverage)
        assertNull(parsed().sizingUsd)
    }

    private val currentAccount = account().crossExposure("SOL", now)!!
    private fun monitor() = TicketMonitor().apply {
        market(config, now)
        exposure(currentAccount, now)
        begin(live, now)
    }

    private fun quote() = echo().checkedPreview(address, live, config, currentAccount, now)

    @Test fun aPendingPreviewCannotReplaceANewerMarketOrAccountPoll() {
        val old = quote()
        val lower = market(tier(4, 800)).put("asOf", now + 100).sizingConfig("SOL", now + 100)
        val cap = monitor()
        cap.market(lower, now + 100)
        assertEquals(OVER_TIER, cap.invalidation)
        assertThrows(IllegalArgumentException::class.java) { cap.bind(old, now + 101) }
        // Even a later recovery cannot revive the invalidated approval.
        cap.market(config.copy(asOf = now + 102), now + 102)
        val recovered = old.copy(config = cap.limits.config)
        assertThrows(IllegalArgumentException::class.java) { cap.bind(recovered, now + 102) }

        val exposurePoll = monitor()
        exposurePoll.exposure(currentAccount.copy(asOf = now + 50), now + 50)
        assertThrows(IllegalArgumentException::class.java) { exposurePoll.bind(old, now + 51) }
        assertEquals(now + 50, exposurePoll.limits.account?.asOf)
        val changedNet = monitor()
        changedNet.exposure(currentAccount.copy(netBaseLots = -201), now)
        assertThrows(IllegalArgumentException::class.java) { changedNet.bind(old, now) }
        assertEquals(-201L, changedNet.limits.account?.netBaseLots)
    }

    @Test fun passiveLimitStillUsesItsSeparateReviewAsTheApprovalBaseline() {
        val monitor = monitor()
        val preview = quote().copy(account = currentAccount.copy(grossUsd = 153.0, asOf = now + 1))
        monitor.bind(preview, now + 1)
        monitor.exposure(currentAccount.copy(grossUsd = 156.0, asOf = now + 2), now + 2)
        monitor.check(preview, now + 2)
        assertNull(monitor.invalidation)
        monitor.exposure(currentAccount.copy(grossUsd = 158.0, asOf = now + 3), now + 3)
        assertEquals(ACCOUNT_CHANGED, monitor.invalidation)
    }

    @Test fun invalidatedApprovalsStayBlockedAtEveryWalletCheckpoint() {
        val preview = quote()
        for (next in listOf(
            null, currentAccount.copy(collateralUsd = 24.99), currentAccount.copy(netBaseLots = -201),
            currentAccount.copy(grossUsd = 155.0), // Another market raised current account leverage by 0.1x.
            currentAccount.copy(netUsd = -97.5), // Current is unchanged. Projected leverage rose by 0.1x.
            currentAccount.copy(asOf = now - 1),
        )) {
            val monitor = monitor()
            monitor.bind(preview, now)
            monitor.check(preview, now)
            monitor.exposure(next, now + 1)
            assertNotNull(monitor.invalidation)
            monitor.exposure(currentAccount.copy(asOf = now + 2), now + 2)
            assertThrows(IllegalArgumentException::class.java) { monitor.check(preview, now + 2) }
        }
        val stale = monitor()
        stale.bind(preview, now)
        stale.market(null, now + 1)
        assertThrows(IllegalArgumentException::class.java) { stale.check(preview, now + 2) }

        val compatible = monitor()
        compatible.bind(preview, now)
        compatible.market(config.copy(asOf = now + 2), now + 2)
        compatible.exposure(currentAccount.copy(grossUsd = 154.99, asOf = now + 2), now + 2)
        compatible.check(preview, now + 3)
        assertThrows(IllegalArgumentException::class.java) { compatible.check(preview, now + 20_000) }
    }

    @Test fun authenticatedMaxNeedsFreshExposureAndEnoughCollateralButPaperAndOneXRemainIndependent() {
        fun maximum(account: CrossExposure?, paper: Boolean = false, wallet: Boolean = true) =
            TicketLimits(config, account).current("SOL", now).maximum(25.0, 53.21, "Long", paper, wallet)
        assertEquals(1, maximum(null))
        assertEquals(1, maximum(currentAccount.copy(asOf = now - 20_000)))
        assertEquals(1, maximum(currentAccount.copy(collateralUsd = 10.0)))
        assertTrue(maximum(currentAccount.copy(collateralUsd = 25.0)) > 1)
        assertTrue(maximum(null, wallet = false) > 1)
        assertTrue(maximum(null, paper = true) > 1)
        val legacy = live.copy(sizing = null)
        val single = fixture.checkedPreview(address, legacy, null, null, now)
        val monitor = TicketMonitor()
        monitor.begin(legacy, now)
        monitor.bind(single, now)
        monitor.check(single, now)
    }

    @Test fun malformedPaperSuccessIsAmbiguousAndNeverReposted() = runBlocking<Unit> {
        for (body in listOf("", "{", "{\"id\":", "[]", "not-json")) {
            var requests = 0
            val receipt = paperReceipt {
                requests++
                JSONObject(body)
            }
            assertEquals(1, requests)
            assertNull(receipt)
        }
        assertNull(paperReceipt { throw java.io.IOException() })
        assertNotNull(paperReceipt { JSONObject("{\"id\":\"p\"}") })
        assertThrows(ServerError::class.java) {
            runBlocking { paperReceipt { throw ServerError(409, "Signal changed") } }
        }
    }
}
