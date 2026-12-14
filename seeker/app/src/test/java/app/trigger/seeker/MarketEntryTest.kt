package app.trigger.seeker

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MarketEntryTest {
    private val samples = JSONArray(requireNotNull(javaClass.getResource("/market-wire.json")).readText())
    private val preview = samples.getJSONObject(0).getJSONObject("preview")
    private val address = preview.getString("address")
    private val now = preview.getJSONObject("exposure").getLong("asOf")
    private val tiers = SizingConfig("SOL", now, 2, listOf(LeverageTier(20, 2000)))
    private val account = requireNotNull(preview.getJSONObject("exposure").crossExposure("SOL", now))
    private val levels = Levels(53.214, 51.0, 57.0)
    private val ticket = Ticket("SOL", "Long", 200.0, false, null, levels, null, manualLive = true, tappedMarkTime = now)
    private val quote = Market("SOL", "Solana", 53.0, 0.0, 0.0, 53.214, 0.0, 0.0, emptyList(),
        markTime = now, updated = now)
    private val setup = Setup(Discussion("SOL-momentum", emptyList(), emptyList()), "Momentum", "Long",
        53.0, 50.0, 58.0, "", "Triggered", limit = 0.0, signalId = "active", started = now - 100, expires = now + 60_000)
    private val room = Room(quote, emptyList(), listOf(setup), emptyList(), emptyList(), emptyList(),
        now, false, emptySet(), emptySet())

    private fun rejected(block: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java, block)
    }

    @Test fun minimumBtcMarketOrderUsesOneLotAtTheRoundedReferenceAcrossPreflightAndGuide() {
        val mark = 60_000.50
        val config = SizingConfig("BTC", now, 4, listOf(LeverageTier(3, 1)))
        val exposure = account.copy(symbol = "BTC")
        val plan = setup.copy(discussion = setup.discussion.copy(id = "BTC-momentum"), entry = 60_000.0,
            stop = 59_400.0, target = 62_400.0)
        val order = Ticket("BTC", "Long", 6.00, false, plan, Levels(mark, plan.stop, plan.target), null,
            sizing = LeveragedSize(2.00, 3), tappedMarkTime = now)
        val monitor = TicketMonitor()
        monitor.market(config, now)
        monitor.exposure(exposure, now)
        monitor.begin(order, now)
        order.checkSizing(config, exposure, 60_000.0, now, actualLots = 1)
        rejected { order.checkSizing(config, exposure, 60_000.0, now, actualLots = 2) }
        assertEquals(3, monitor.limits.maximum(2.0, mark, "Long", false, true, market = true))
        assertEquals(1, monitor.limits.maximum(2.0, mark, "Short", false, true, market = true))
        val oneX = order.copy(sizing = null)
        oneX.checkSizing(config, exposure, mark, now)
        rejected { oneX.copy(usd = 5.99).checkSizing(config, exposure, mark, now) }
        // Exactly two lots after rounding down exceeds this one-lot tier.
        val over = order.copy(usd = 12.0, sizing = LeveragedSize(4.0, 3))
        rejected { over.checkSizing(config, exposure, mark, now) }
        assertEquals(2, monitor.limits.maximum(4.0, mark, "Long", false, true, market = true))
        val quote = quote.copy(symbol = "BTC", price = plan.entry, mark = mark)
        val guide = LeverageGuide("Base", 3, "Momentum", 1.0, null, now + 30_000)
        val current = room.copy(market = quote, strategies = listOf(plan), leverageGuides = mapOf(plan to guide))
        val funded = PhoenixAccount(address, now, true, 0.0, .1, 500.0, 500.0, 500.0, 0.0, emptyList(), 0)
        val draft = TicketDraft(Page.Trade(plan), "BTC", quote).apply { amount = "2" }
        val choice = draft.guideChoice(current, monitor.limits, plan.entry, funded, address, now)
        assertEquals(order.sizing, choice?.sizing)
        draft.amount = "4"
        assertNull(draft.guideChoice(current, monitor.limits, plan.entry, funded, address, now))
    }

    @Test fun addUsesASeparateSmallMarketDraftAndRejectsOppositeMissingOrResizedHoldings() {
        for (lots in listOf(250L, -250L)) {
            val position = WalletPosition("SOL", lots, 2.50, 53.0, entryUsd = 50.0)
            val snapshot = PhoenixAccount(address, now, true, 0.0, .1, 200.0, 100.0,
                100.0, 0.0, listOf(position), 0)
            val route = Page.Trade(null)
            val draft = TicketDraft(route, "SOL", quote, addingTo = position.identity)
            draft.chooseVenue("Paper", quote)
            draft.chooseExecution("Limit")
            draft.chooseMode("Dollar risk")
            draft.chooseSide(if (lots > 0) "Short" else "Long")
            assertTrue(draft.isMarket)
            assertEquals(position.side, draft.side)
            assertEquals("10", draft.amount)
            assertEquals("1", draft.leverage)
            assertFalse(draft.byRisk)
            assertFalse(draft.additionMatches(null))
            assertTrue(draft.additionMatches(snapshot))
            assertFalse(draft.additionMatches(snapshot.copy(positions = emptyList())))
            fun updated(holding: WalletPosition) = draft.additionMatches(snapshot.copy(positions = listOf(holding)))
            assertTrue(updated(position.copy(mark = 53.3)))
            assertFalse(updated(position.copy(entryUsd = 50.1)))
            assertFalse(updated(position.copy(entryUsd = null)))
            assertFalse(updated(position.copy(lots = -lots)))
            assertFalse(updated(position.copy(lots = lots + 1)))
            assertFalse(updated(position.copy(symbol = "BTC")))
            draft.seedExits(quote.copy(mark = 100.0), now)
            assertEquals(if (lots > 0) "104" else "96", draft.target)
            assertEquals(if (lots > 0) "98" else "102", draft.stop)
        }
        rejected { TicketDraft(Page.Trade(setup), "SOL", quote, addingTo = HoldingKey("SOL", 1L, 50.0)) }
        rejected { TicketDraft(Page.Trade(null), "SOL", quote, addingTo = HoldingKey("SOL", 0L, 50.0)) }
        rejected { TicketDraft(Page.Trade(null, startPhoenix = false), "SOL", quote, addingTo = HoldingKey("SOL", -1L, 50.0)) }
    }

    @Test fun regularMarketAndCloseHoldTheDisplayedSignedLotsAndCostBasisThroughAccountRefresh() {
        val position = WalletPosition("SOL", 43L, .43, 53.0, entryUsd = 51.2)
        val snapshot = PhoenixAccount(address, now, true, 0.0, .1, 200.0, 100.0,
            100.0, 0.0, listOf(position), 0)
        val displayed = ticket.copy(reviewedHolding = position.identity)
        val close = position.closeRequest()
        val changedPrice = snapshot.copy(positions = listOf(position.copy(mark = 53.1, unrealizedPnlUsd = .35)))
        displayed.requireMarketHolding(changedPrice)
        close.check(changedPrice, address, now)
        rejected { close.check(snapshot.copy(positions = listOf(position.copy(mark = 53.265))), address, now) }
        for (replacement in listOf(position.copy(entryUsd = 51.3), position.copy(entryUsd = null),
            position.copy(lots = -43L), position.copy(lots = 44L), null)) {
            val after = snapshot.copy(positions = listOfNotNull(replacement))
            rejected { displayed.requireMarketHolding(after) }
            rejected { close.check(after, address, now) }
        }
        ticket.requireMarketHolding(snapshot.copy(positions = emptyList()))
        rejected { ticket.requireMarketHolding(snapshot) }
        assertEquals(ticket.fields().toList(), displayed.fields().toList())
        assertTrue(close.fields().none { it.first in setOf("reviewed", "entryUsd", "unrealizedPnlUsd") })
    }

    @Test fun addedSizeStaysPinnedAcrossReceiptCheckAndClearsOnSeparateNewOrder() {
        val visit = TicketVisit()
        val route = Page.Trade(null)
        val previous = Attempt("BTC", "Long", now, market = true)
        visit.open(route, "SOL", quote, reopening = true, addingTo = HoldingKey("SOL", -25L, 50.0))
        val initial = requireNotNull(visit.current(route, "SOL"))
        visit.restart(initial, previous, quote, automatic = true)
        val addition = requireNotNull(visit.current(route, "SOL"))
        assertEquals(HoldingKey("SOL", -25L, 50.0), addition.addingTo)
        assertEquals("Short", addition.side)
        assertEquals("1", addition.leverage)
        visit.restart(addition, previous, quote, automatic = false)
        val next = requireNotNull(visit.current(route, "SOL"))
        assertNull(next.addingTo)
        assertEquals("", next.amount)
    }

    @Test fun protectedSummaryUsesTheSameRoundedExitsAndUnitsAsTheOrder() {
        val prices = requireNotNull(marketEntry("SOL", "Long", quote.mark))
        val market = requireNotNull(phoenixMarkets["SOL"])
        val plan = levels.copy(stop = 51.123456, target = 55.654321)
        val amount = 25.0
        val estimate = requireNotNull(prices.estimate("SOL", amount, plan))
        fun rounded(price: Double) = market.price(market.ticks(price, java.math.RoundingMode.HALF_UP))
        assertEquals(rounded(plan.stop), estimate.stop)
        assertEquals(rounded(plan.target), estimate.target)
        assertEquals(market.units(prices.lots(amount)), estimate.units)
        assertEquals(estimate.units * prices.reference, estimate.notional)
        assertEquals(estimate.units * (prices.reference - rounded(plan.stop)), estimate.exposure?.loss)
        assertNull(prices.estimate("SOL", 0.0, plan))
    }

    @Test fun pausedOrdersAndClosesCannotReopenTheWalletWhenTheAppResumes() = runBlocking {
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
        val loop = owner.lifecycle
        loop.currentState = Lifecycle.State.RESUMED
        var wallets = 0
        loop.withForegroundApproval("Interrupted") { check ->
            check()
            loop.currentState = Lifecycle.State.STARTED
            loop.currentState = Lifecycle.State.RESUMED
            rejected { check(); wallets++ }
        }
        assertEquals(0, wallets)
        assertEquals(0, loop.observerCount)
        loop.withForegroundApproval("Interrupted") { check ->
            check()
            wallets++
            // Foreground loss after the wallet handoff is expected.
            loop.currentState = Lifecycle.State.STARTED
        }
        assertEquals(1, wallets)
        assertEquals(0, loop.observerCount)
    }

    @Test fun marketDraftSeedsEditableExitsOnceAndNeverChangesSizeOnRefreshOrFunding() {
        val route = Page.Trade(null)
        val visit = TicketVisit()
        visit.open(route, "SOL", quote)
        val draft = requireNotNull(visit.current(route, "SOL"))
        assertTrue(draft.isMarket)
        assertEquals("1", draft.leverage)
        assertEquals("", draft.limit)
        draft.seedExits(quote.copy(markTime = now - 20_000), now)
        assertEquals("", draft.stop)
        draft.seedExits(quote.copy(mark = 100.0), now)
        assertEquals("104", draft.target)
        assertEquals("98", draft.stop)
        draft.amount = "25.50"
        draft.leverage = "3"
        draft.target = ""
        draft.stop = "97.5"
        draft.seedExits(quote, now)
        assertEquals("", draft.target)
        assertEquals("97.5", draft.stop)
        val panel = FundsPanel(draft, FundsAction.Deposit)
        draft.chooseSide("Short")
        draft.seedExits(quote.copy(mark = 100.0), now)
        assertEquals("96", draft.target)
        assertEquals("102", draft.stop)
        assertEquals(25.50, panel.sizingUsd!!, 0.0)
        assertEquals("3", draft.leverage)
        assertSame(draft, visit.current(route, "SOL"))
        draft.chooseExecution("Limit")
        assertFalse(draft.isMarket)
        draft.chooseMode("Dollar risk")
        draft.amount = "2"
        assertNull(panel.sizingUsd)
        draft.chooseExecution("Market")
        assertFalse(draft.byRisk)
        assertNotEquals("2", draft.amount)
        assertTrue(draft.isMarket)
        draft.chooseVenue("Paper", quote)
        assertFalse(draft.isMarket)
    }

    @Test fun marketDraftRejectsAStaleTapOrAnUnrequestedChangeOfExecution() {
        val draft = TicketDraft(Page.Trade(null), "SOL", quote)
        draft.stop = "51"
        draft.target = "57"
        draft.amount = "200"
        assertTrue(draft.matchesMarket(ticket))
        draft.leverage = "2"
        assertFalse(draft.matchesMarket(ticket))
        draft.amount = "100"
        assertTrue(draft.matchesMarket(ticket.copy(sizing = LeveragedSize(100.0, 2))))
        draft.chooseExecution("Limit")
        assertFalse(draft.matchesMarket(ticket.copy(sizing = LeveragedSize(100.0, 2))))
        rejected { ticket.copy(paper = true, manualLive = false, levels = null) }
        rejected { ticket.copy(riskUsd = 2.0, usd = levels.riskSize(2.0)!!) }
        rejected { ticket.copy(usd = 1.001) }
        assertFalse(objectOf(*ticket.copy(tappedMarkTime = null).fields()).has("execution"))
        val paper = ticket.copy(paper = true, manualLive = false, levels = null, tappedMarkTime = null)
        assertFalse(objectOf(*paper.fields()).has("execution"))
    }

    @Test fun bothSidesUseTheTappedMarkAndRequireTheProtectedPacketWithFreshExposure() {
        for (i in 0 until samples.length()) {
            val item = samples.getJSONObject(i)
            val requested = item.getJSONObject("request")
            val body = item.getJSONObject("preview")
            val entry = requested.getDouble("entry")
            val side = requested.getString("side")
            val order = ticket.copy(side = side, levels = Levels(entry, requested.getDouble("stop"), requested.getDouble("target")))
            val fields = objectOf(*order.fields())
            assertEquals("market", fields.getString("execution"))
            assertEquals(entry, fields.getDouble("entry"), 0.0)
            assertFalse(fields.has("riskUsd"))
            val checked = body.checkedPreview(address, order, tiers, account, now)
            val displayed = requireNotNull(marketEntry(order.symbol, side, entry))
            assertEquals(checked.order.entry, displayed.reference.toDouble(), 0.0)
            assertEquals(checked.order.limit!!, displayed.cap.toDouble(), 0.0)
            val multiple = order.copy(sizing = LeveragedSize(25.0, 8))
            val boosted = JSONObject(body.toString()).put("sizingUsd", 25).put("leverage", 8)
            assertEquals(8, boosted.checkedPreview(address, multiple, tiers, account, now).ticket.sizing!!.leverage)
            rejected { body.checkedPreview(address, order.copy(tappedMarkTime = null), tiers, account, now) }
            rejected { body.checkedPreview(address, order, null, account, now) }
            rejected { body.checkedPreview(address, order, tiers.copy(asOf = now - 60_000), account, now) }
            for (field in listOf("execution", "exposure")) {
                val missing = JSONObject(body.toString()).apply { remove(field) }
                rejected { missing.checkedPreview(address, order, tiers, account, now) }
            }
            val opposite = if (side == "Long") -1 else 1
            for (change in listOf("asOf" to now - 20_000, "collateralUsd" to 199.99, "netBaseLots" to opposite)) {
                val wrong = JSONObject(body.toString())
                val snapshot = wrong.getJSONObject("exposure").put(change.first, change.second)
                if (change.first == "netBaseLots") snapshot.put("netUsd", opposite).put("grossUsd", 1)
                rejected { wrong.checkedPreview(address, order, tiers, account, now) }
            }
        }
        val passive = JSONObject(requireNotNull(javaClass.getResource("/sol-unsigned.json")).readText())
        rejected { passive.checkedPreview(address, ticket, tiers, account, now) }
    }

    @Test fun marketEstimatesUseOnlyWholeLotsAndRoundedExitsWithoutChangingRequestedSize() {
        val sizing = LeveragedSize(5.0, 2)
        val prices = requireNotNull(marketEntry("BTC", "Long", 60_000.0))
        val exits = Levels(60_000.0, 58_800.4, 62_399.8)
        val estimate = requireNotNull(prices.estimate("BTC", sizing.usd, exits))
        assertEquals(10.0, sizing.usd, 0.0)
        assertEquals(5.0, sizing.sizingUsd, 0.0)
        assertEquals(0.0001, estimate.units.toDouble(), 0.0)
        assertEquals(6.0, estimate.notional.toDouble(), 0.0)
        assertEquals(0.12, requireNotNull(estimate.exposure).loss.toDouble(), 0.0)
        assertEquals(0.24, estimate.exposure.gain.toDouble(), 0.0)
        assertNull(prices.estimate("BTC", 5.99, exits))
    }

    @Test fun marketRejectsCumulativeExposureAtTheTapAndPreviewBaselines() {
        val leveraged = ticket.copy(sizing = LeveragedSize(25.0, 8))
        val atTap = account.copy(grossUsd = 100.0, collateralUsd = 100.0)
        val checked = JSONObject(preview.toString()).put("leverage", 8).put("sizingUsd", 25)
            .checkedPreview(address, leveraged, tiers, account, now)
        fun check(quoted: CrossExposure, latest: CrossExposure, blocked: Boolean) {
            val monitor = TicketMonitor()
            monitor.market(tiers, now)
            monitor.exposure(atTap, now)
            monitor.begin(leveraged, now)
            val bound = checked.copy(account = quoted.copy(asOf = now + 1))
            monitor.bind(bound, now + 1)
            monitor.exposure(latest.copy(asOf = now + 2), now + 2)
            if (blocked) {
                assertEquals(ACCOUNT_CHANGED, monitor.invalidation)
                monitor.exposure(atTap.copy(asOf = now + 3), now + 3)
                rejected { monitor.check(bound, now + 3) }
            } else monitor.check(bound, now + 2)
        }
        check(atTap.copy(grossUsd = 106.0), atTap.copy(grossUsd = 112.0), true)
        check(atTap.copy(grossUsd = 106.0), atTap.copy(grossUsd = 110.0), true)
        check(atTap.copy(grossUsd = 106.0), atTap.copy(grossUsd = 109.99), false)
        check(atTap.copy(grossUsd = 94.0), atTap.copy(grossUsd = 104.0), true)
        // Current leverage stays at 1x. Projected leverage rises in two sub-0.1x steps.
        fun flat(usd: Double) = atTap.copy(grossUsd = usd, collateralUsd = usd)
        check(flat(97.0), flat(94.0), true)
        check(flat(104.0), flat(98.0), true)
    }

    @Test fun oneXApprovalCannotSurviveStaleOrReversedExposureEvenIfTheNextPollRecovers() {
        val checked = preview.checkedPreview(address, ticket, tiers, account, now)
        for (bad in listOf(null, account.copy(asOf = now - 20_000), account.copy(netBaseLots = 1),
            account.copy(netBaseLots = -1), account.copy(collateralUsd = 199.99), account.copy(grossUsd = 50.0))) {
            val monitor = TicketMonitor()
            monitor.market(tiers, now)
            monitor.exposure(account, now)
            monitor.begin(ticket, now)
            monitor.bind(checked, now)
            monitor.check(checked, now)
            monitor.exposure(bad, now + 1)
            monitor.exposure(account.copy(asOf = now + 2), now + 2)
            rejected { monitor.check(checked, now + 2) }
        }
        val expiring = preview.checkedPreview(address, ticket, tiers.copy(asOf = now - 59_999), account, now)
        assertEquals(now + 1, expiring.expires)
        rejected { expiring.checkTime(now + 1) }
        val balance = PhoenixAccount(address, now, true, 0.0, .1, 500.0, 500.0, 500.0, 0.0,
            listOf(WalletPosition("SOL", -1, .01, 53.0)), 0)
        assertEquals(OPPOSITE_POSITION, balance.marketPositionIssue("SOL", "Long", account))
        assertEquals(ACCOUNT_CHANGED, balance.marketPositionIssue("SOL", "Short", account))
    }

    @Test fun privateHandoffQuoteCannotOverrideAMovedRoomOrExtendTheOriginalDeadline() {
        val privateRoom = room.copy(market = quote.copy(mark = 53.22, markTime = now + 15_000))
        val moved = quote.copy(mark = 53.37, markTime = now + 16_000)
        ticket.requireWalletHandoff(privateRoom, now + 16_000)
        rejected { ticket.requireMarketMark(moved, now + 16_000) }
        val refreshed = moved.copy(mark = quote.mark)
        ticket.requireMarketMark(refreshed, now + 19_999)
        rejected { ticket.requireMarketMark(refreshed, now + 20_000) }
        rejected { ticket.requireWalletHandoff(privateRoom, now + 20_000) }
        assertFalse(objectOf(*ticket.fields()).has("tappedMarkTime"))
    }

    @Test fun handoffBlocksMovedMarksRoundedExitCollisionsAndStaleOrRestrictedMarkets() {
        for (long in listOf(true, false)) {
            val order = if (long) ticket else ticket.copy(side = "Short", levels = Levels(53.214, 57.0, 51.0))
            val cap = if (long) 53.36 else 53.07
            fun check(mark: Double) = order.requireWalletHandoff(room.copy(market = quote.copy(mark = mark)), now)
            check(cap)
            rejected { check(cap + if (long) .0001 else -.0001) }
            rejected { check(if (long) 53.0 else 53.50) }
            for (bad in listOf(quote.copy(markTime = now - 20_000), quote.copy(liveEnabled = false),
                quote.copy(mark = Double.NaN), quote.copy(symbol = "BTC"), quote.copy(stale = true))) {
                rejected { order.requireWalletHandoff(room.copy(market = bad), now) }
            }
            val plan = requireNotNull(order.levels)
            for (target in listOf(cap, cap + if (long) .001 else -.001)) {
                rejected { order.copy(levels = plan.copy(target = target)).requireWalletHandoff(room, now) }
            }
            rejected { order.copy(levels = plan.copy(stop = if (long) 53.209 else 53.221)).requireWalletHandoff(room, now) }
        }
    }

    @Test fun signalAndCopyKeepTheirOriginalIdentityAndDoNotNeedAPassivePrice() {
        val strategy = ticket.copy(original = setup, manualLive = false)
        val fields = objectOf(*strategy.fields())
        assertEquals(setup.entry, fields.getDouble("originalEntry"), 0.0)
        assertEquals(setup.stop, fields.getDouble("originalStop"), 0.0)
        assertEquals(setup.target, fields.getDouble("originalTarget"), 0.0)
        assertEquals(setup.signalId, fields.getString("signalId"))
        assertEquals(quote.mark, fields.getDouble("entry"), 0.0)
        strategy.requireWalletHandoff(room, now)
        val draft = TicketDraft(Page.Trade(setup), "SOL", quote)
        draft.seedExits(quote, now)
        assertEquals("50", draft.stop)
        assertEquals("58", draft.target)
        rejected { strategy.requireWalletHandoff(room.copy(strategies = listOf(setup.copy(stop = 49.0))), now) }
        rejected { strategy.copy(tappedMarkTime = null) }
        val source = CopySource("id", "Phoenix", address, "SOL", "Long", 60.0, 1000.0,
            now - 20_000, now, "", "", "", "", "", false)
        val copy = ticket.copy(source = source, manualLive = false)
        assertEquals(source.id, objectOf(*copy.fields()).getString("copyId"))
        copy.requireWalletHandoff(room, now, CopyProof("id", now))
        rejected { copy.requireWalletHandoff(room, now) }
        rejected { copy.requireWalletHandoff(room, now, CopyProof("other", now)) }
        rejected { copy.requireWalletHandoff(room, now, CopyProof("id", now - 20_000)) }
    }

    @Test fun aSecondAttemptCannotOverwriteOrUpgradeADifferentPendingMarker() {
        val pending = Attempt("SOL", "Long", now, market = true)
        val submitted = pending.copy(signature = "receipt")
        assertTrue(pending.canPersistOver(null))
        assertFalse(pending.canPersistOver(pending))
        assertFalse(pending.canPersistOver(submitted))
        assertTrue(submitted.canPersistOver(pending))
        assertFalse(submitted.canPersistOver(pending.copy(market = false)))
        assertFalse(submitted.canPersistOver(pending.copy(time = now + 1)))
        assertFalse(submitted.canPersistOver(null))
    }

    @Test fun marketReceiptPersistsExecutionButNeverGuessesConfirmation() = runBlocking {
        val marker = Attempt("SOL", "Long", now, checkedTxId(ByteArray(64) { 1 }), market = true)
        val restored = Attempt.decode(marker.encode())
        assertTrue(restored.market)
        assertEquals(ReceiptState.Pending, restored.receipt)
        restored.checkReceipt { ReceiptState.Confirmed }
        assertEquals(ReceiptState.Confirmed, restored.receipt)
        assertEquals(ReceiptState.Pending, Attempt.decode(restored.encode()).receipt)
        assertFalse(Attempt.decode(Attempt("SOL", "Long", now).encode()).market)
    }
}
