package app.trigger.seeker

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

class PhoenixFundsTest {
    private val now = 1_900_000_000_000L
    private val address = "BVYBagGJWGXpv9Ron41zEmt1vpscXvV9NzE6tEqSz5K"
    private val id = checkedTxId(ByteArray(64) { it.toByte() })
    private val position = WalletPosition("SOL", 56L, 0.56, 60.0)
    private fun row() = objectOf("symbol" to "SOL", "netBaseLots" to 56, "size" to .56, "mark" to 60)
    private fun snapshot() = objectOf(
        "address" to address, "asOf" to now, "registered" to true, "walletUsd" to 10,
        "walletSol" to 0.02, "collateralUsd" to 24, "availableUsd" to 3.456789,
        "withdrawableUsd" to 5.04321, "withdrawFeeUsd" to .5, "openOrders" to 2,
        "positions" to JSONArray().put(row()),
    )
    private val account get() = snapshot().phoenixAccount(address, now)

    @Test fun privatePerformanceUsesReportedPnlAndUnsignedEntryNotionalForBothDirections() {
        fun holding(lots: Int, pnl: Double) = snapshot().put("positions", JSONArray().put(
            row().put("netBaseLots", lots).put("size", .43).put("entryUsd", 50).put("unrealizedPnlUsd", pnl)
        )).phoenixAccount(address, now).positions.single()

        val long = holding(43, .215)
        assertEquals(50.0, long.entryUsd!!, 0.0)
        assertEquals(.215, long.unrealizedPnlUsd!!, 0.0)
        assertEquals("+$0.215", long.pnlText())
        assertEquals("+1.00%", long.pnlPercent())
        val short = holding(-43, -.215)
        assertEquals("−$0.215", short.pnlText())
        assertEquals("−1.00%", short.pnlPercent())
        assertEquals("−$0.000001", holding(-43, -.000001).pnlText())
        assertEquals("+$0.000123", holding(43, .00012306).pnlText())
        assertEquals("$0.00", holding(43, -0.0).pnlText())
        assertEquals("0.00%", holding(43, 0.0).pnlPercent())
        assertEquals("+<0.01%", holding(43, .000001).pnlPercent())
        assertEquals("+<$0.000001", holding(43, .00000001).pnlText())
        val close = long.closeRequest()
        assertNull(close.position?.entryUsd)
        assertNull(close.position?.unrealizedPnlUsd)
        assertEquals(setOf("action", "symbol", "netBaseLots", "mark"),
            objectOf(*close.fields()).keys().asSequence().toSet())
    }

    @Test fun missingOrMalformedDisplayFieldsDoNotInventPerformanceOrPreventClose() {
        fun read(holding: JSONObject) = snapshot().put("positions", JSONArray().put(holding))
            .phoenixAccount(address, now).positions.single()
        for (missing in listOf(null, "4.20", false, JSONObject.NULL, JSONObject())) {
            val value = read(row().put("entryUsd", missing).put("unrealizedPnlUsd", missing))
            assertEquals(position, value)
            assertEquals("Unavailable", value.pnlText())
            assertNull(value.pnlPercent())
            value.closeRequest().check(account, address, now)
        }
        for (invalid in listOf(-1, 0)) {
            val value = read(row().put("entryUsd", invalid).put("unrealizedPnlUsd", -1.23))
            assertNull(value.entryUsd)
            assertEquals("−$1.23", value.pnlText())
            assertNull(value.pnlPercent())
        }
        val entryOnly = read(row().put("entryUsd", .123456))
        assertEquals(.123456, entryOnly.entryUsd!!, 0.0)
        assertEquals("Unavailable", entryOnly.pnlText())
    }

    @Test fun visiblePositionsShareOneFiveSecondPollAndDisappearOnExpiredOrInvalidReads() = runBlocking {
        var time = now
        var reads = 0
        val session = FundsSession(address, null, {
            when (++reads) {
                1 -> snapshot().put("positions", JSONArray().put(row().put("unrealizedPnlUsd", -3)))
                2 -> snapshot().put("asOf", time).put("positions", JSONArray().put(row().put("unrealizedPnlUsd", 4)))
                3 -> snapshot().put("asOf", time).put("address", "different")
                else -> snapshot().put("asOf", time).put("positions", JSONArray())
            }
        }, { error("Read only") }, { time })
        assertEquals(0L, session.pollDelay())
        session.refresh()
        assertEquals("−$3.00", session.current()!!.positions.single().pnlText())
        assertEquals(5_000L, session.pollDelay())
        time += 4_999L
        assertEquals(1L, session.pollDelay())
        time++
        assertEquals(0L, session.pollDelay())
        session.refresh()
        assertEquals("+$4.00", session.current()!!.positions.single().pnlText())
        time += 20_000
        assertNull(session.current())
        session.refresh()
        assertNull(session.current())
        assertEquals(10_000L, session.pollDelay())
        session.refresh()
        assertEquals(10_000L, session.pollDelay())
        session.orderReturned()
        assertEquals(0L, session.pollDelay())
    }

    @Test fun canceledScreenReadNeverDelaysTheNextVisibleAccountCheck() = runBlocking {
        var first = true
        val session = FundsSession(address, null, fetch = {
            if (first) awaitCancellation()
            snapshot()
        }, persist = { true }, clock = { now })
        val interrupted = launch { session.refresh() }
        yield()
        interrupted.cancelAndJoin()
        first = false
        assertEquals(0L, session.pollDelay())
        assertEquals(account, session.refresh())
    }

    private fun rejected(block: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java, block)
    }

    @Test fun liveFirstForManualSetupNewsAndCopyButNeverOverridePracticeOrIsolatedMarkets() {
        val market = Market("SOL", "Solana", 60.0, 0.0, 0.0, 60.0, 0.0, 0.0, emptyList(), updated = now)
        val plan = Setup(Discussion("SOL-breakout", listOf(), listOf()), "Breakout", "Long",
            60.0, 55.0, 65.0, "Trend", "Triggered", limit = 59.0,
            signalId = "active", started = now - 1_000L, expires = now + 60_000L)
        val source = CopySource("id", "Phoenix", address, "SOL", "Long", 60.0, 1000.0,
            now - 20_000, now, "", "", "", "", "", false)
        for (page in listOf(Page.Trade(null), Page.Trade(plan), Page.Trade(null, source))) {
            assertEquals("Phoenix", page.firstVenue("SOL", market))
            assertEquals("Paper", page.copy(startPhoenix = false).firstVenue("SOL", market))
            assertEquals("Paper", page.firstVenue("SOL", market.copy(liveEnabled = false)))
        }
        assertEquals("Paper", Page.Trade(null).firstVenue("GOLD", null))
        assertEquals("Phoenix", Page.Trade(plan.copy(limit = 0.0)).firstVenue("SOL", market))
        assertEquals("Paper", Page.Trade(plan, startPhoenix = false, newsAmount = 100).firstVenue("SOL", market))
        assertEquals("Phoenix", Page.Trade(plan, newsAmount = 100).firstVenue("SOL", market))
        rejected { Page.Trade(plan, newsAmount = 99) }
        rejected { Page.Trade(null, newsAmount = 100) }
        val trader = User("wallet", "user", address)
        val page = Page.Trade(null)
        assertTrue(page.keepLiveDraft(null, trader, true))
        assertTrue(page.keepLiveDraft(User("guest", "user", ""), trader, true))
        assertFalse(page.keepLiveDraft(trader, trader, true))
        assertFalse(page.keepLiveDraft(null, trader, false))
    }

    @Test fun recreatingTheTradeScreenDuringFundingKeepsTheSameEditedTicketAndSuggestion() {
        val market = Market("SOL", "Solana", 60.0, 0.0, 0.0, 60.0, 0.0, 0.0, emptyList(), updated = now)
        val route = Page.Trade(null)
        val visit = TicketVisit()
        visit.open(route, "SOL", market)
        // Each screen reads the retained ViewModel visit. A new composition does not re-open the route.
        fun screen() = requireNotNull(visit.current(route, "SOL"))
        val before = screen()
        before.chooseSide("Short")
        before.limit = "62.30"
        before.stop = "65.10"
        before.target = "58.80"
        before.amount = "75"
        before.leverage = "3"
        val panel = FundsPanel(before, FundsAction.Deposit)
        val empty = account.copy(availableUsd = 0.0)
        assertEquals("75", empty.shortfall(panel.sizingUsd))

        val recreated = screen()
        assertSame(before, recreated)
        assertEquals("Phoenix", recreated.venue)
        assertEquals("Short", recreated.side)
        assertEquals("Order size", recreated.mode)
        assertEquals("75", recreated.amount)
        assertEquals("3", recreated.leverage)
        assertEquals("62.30", recreated.limit)
        assertEquals("65.10", recreated.stop)
        assertEquals("58.80", recreated.target)
        assertEquals(recreated.sizingUsd, panel.sizingUsd)
        assertEquals("75", empty.shortfall(recreated.sizingUsd))

        recreated.chooseMode("Dollar risk")
        recreated.amount = "7.25"
        assertEquals("Dollar risk", screen().mode)
        assertEquals("7.25", screen().amount)
        assertNull(screen().sizingUsd)
        assertNull(panel.sizingUsd)
    }

    @Test fun draftResetsOnNavigationMarketOrAccountChangeButSurvivesFirstSignIn() {
        val route = Page.Trade(null)
        val visit = TicketVisit()
        visit.open(route, "SOL", null)
        val first = requireNotNull(visit.current(route, "SOL"))
        first.amount = "75"
        val trader = User("wallet", "user", address)
        fun signIn(before: User?, after: User?) {
            if (!route.keepLiveDraft(before, after, true) && !route.keepGuestInputs(before, after, true)) {
                visit.open(route, "SOL", null)
            }
        }
        signIn(null, trader)
        assertSame(first, visit.current(route, "SOL"))
        signIn(trader, trader.copy(id = "different"))
        val next = requireNotNull(visit.current(route, "SOL"))
        assertNotSame(first, next)
        assertEquals("10", next.amount)
        assertNull(visit.current(route, "BTC"))
        assertNull(visit.current(route.copy(), "SOL"))
        next.chooseVenue("Paper", null)
        assertEquals("Paper", visit.current(route, "SOL")?.venue)
        visit.open(Page.Home(Tab.Market), "SOL", null)
        assertNull(visit.current(route, "SOL"))
        visit.open(route, "SOL", null)
        assertEquals("Phoenix", visit.current(route, "SOL")?.venue)
        assertEquals("1", visit.current(route, "SOL")?.leverage)
    }

    @Test fun accountAgeIdentityAndNumericIntegrityAreRequiredEvenWhenUnregistered() {
        assertEquals(position, account.positions.single())
        assertTrue(account.current(address, now - 5_000))
        assertTrue(account.current(address, now + 19_999))
        for (time in listOf(now - 5_001, now + 20_000)) rejected { snapshot().phoenixAccount(address, time) }
        for ((key, bad) in listOf("address" to "other", "asOf" to now.toString(), "registered" to "true",
            "walletUsd" to -1, "walletSol" to "0", "withdrawFeeUsd" to -.01, "openOrders" to 1.5,
            "withdrawableUsd" to JSONObject.NULL, "registered" to false,
            "positions" to JSONArray().put(row()).put(row()))) {
            rejected { snapshot().put(key, bad).phoenixAccount(address, now) }
        }
        for ((key, bad) in listOf("netBaseLots" to 0, "netBaseLots" to .5, "netBaseLots" to 9_007_199_254_740_992,
            "size" to .57, "mark" to "60", "symbol" to "")) {
            rejected { snapshot().put("positions", JSONArray().put(row().put(key, bad))).phoenixAccount(address, now) }
        }
        val readOnly = snapshot().put("positions", JSONArray().put(row().put("symbol", "OTHER")))
            .phoenixAccount(address, now).positions.single()
        assertNull(readOnly.market)
        rejected { FundsRequest(FundsAction.Close, position = readOnly) }
        val missing = snapshot().put("positions", JSONArray()).put("registered", false).put("openOrders", 0)
            .put("collateralUsd", 0).put("availableUsd", 0).put("withdrawableUsd", 0).phoenixAccount(address, now)
        assertEquals(10.0, missing.walletUsd, 0.0)
        FundsRequest(FundsAction.Register).check(missing, address, now)
        rejected { FundsRequest(FundsAction.Register).check(account, address, now) }
        rejected { FundsRequest(FundsAction.Deposit, 10.0).check(missing, address, now) }
    }

    @Test fun leverageCopyDistinguishesUnregisteredAndEmptyAccountsFromUnavailableExposure() {
        val limits = TicketLimits(checkingAccount = false)
        val empty = account.copy(collateralUsd = 0.0, availableUsd = 0.0, withdrawableUsd = 0.0,
            positions = emptyList(), openOrders = 0)
        assertEquals("Set up and fund your Phoenix account to adjust leverage.",
            limits.missingExposureText(empty.copy(registered = false)))
        assertEquals("Deposit USDC to adjust leverage.", limits.missingExposureText(empty))
        assertEquals("Deposit USDC to see your account leverage.", limits.missingExposureText(empty, byRisk = true))
        assertEquals(EXPOSURE_REQUIRED, limits.missingExposureText(null))
        assertEquals(EXPOSURE_REQUIRED, limits.missingExposureText(account))
        assertEquals(EXPOSURE_REQUIRED, limits.missingExposureText(empty.copy(positions = listOf(position))))
        assertEquals("Checking cross margin.", TicketLimits().missingExposureText(null))
    }

    @Test fun topUpUsesOnlyMissingSizingAmountAndTransfersNeverRoundTheTypedValue() {
        assertEquals("6.543211", account.shortfall(10.0))
        assertEquals("10", account.copy(availableUsd = 0.0).shortfall(10.0))
        assertEquals("", account.shortfall(null))
        assertEquals("", account.shortfall(1.0))
        assertTrue(account.funded(3.0))
        assertFalse(account.funded(10.0))
        assertFalse(account.copy(availableUsd = 0.0).funded(null))
        assertFalse(account.copy(walletSol = 0.0).funded(1.0))
        for (bad in listOf("0", "", "1e2", ".0000001", "1.1234567", "-10", "9,99", "9007199254.740992"))
            assertNull(parseUsdc(bad))
        assertEquals(.000001, parseUsdc(".000001")!!, 0.0)
        assertEquals("4.54321", account.maxWithdrawal)
        FundsRequest(FundsAction.Withdraw, 4.54321).check(account, address, now, .5)
        rejected { FundsRequest(FundsAction.Withdraw, 4.543211).check(account, address, now) }
        rejected { FundsRequest(FundsAction.Withdraw, 4.5).check(account, address, now, .51) }
        rejected { FundsRequest(FundsAction.Deposit, 10.000001).check(account, address, now) }
        rejected { FundsRequest(FundsAction.Register, 1.0) }
        rejected { FundsRequest(FundsAction.Deposit, position = position) }
        rejected { FundsRequest(FundsAction.Deposit, 1.0).check(account.copy(walletSol = 0.0), address, now) }
    }

    @Test fun suggestedDepositTracksSizingAndShortfallUntilHandoffButManualInputIsIndependent() = runBlocking {
        val samples = JSONArray(requireNotNull(javaClass.getResource("/funds-wire.json")).readText())
        val wire = (0 until samples.length()).map { samples.getJSONObject(it).getJSONObject("preview") }
            .first { it.getString("action") == "deposit" }
        val ticket = TicketDraft(Page.Trade(null), "SOL", null)
        val panel = FundsPanel(ticket, FundsAction.Deposit)
        val empty = account.copy(availableUsd = 0.0)
        val changed = account.copy(availableUsd = 9.0)
        fun suggested() = requireNotNull(panel.transfer(FundsAction.Deposit, null, empty))
        val review = FundsPreview.from(wire, suggested(), empty, now)
        review.check(empty, now)
        assertEquals(10.0, review.request.amount!!, 0.0)
        assertEquals(setOf("action", "amountUsd"), objectOf(*review.request.fields()).keys().asSequence().toSet())
        rejected { review.check(changed, now) }
        rejected { review.check(empty, now) }
        rejected { runBlocking { FundsPreview.from(wire, suggested(), changed, now) } }
        assertEquals(1.0, panel.transfer(FundsAction.Deposit, null, changed)!!.amount!!, 0.0)
        assertNull(panel.transfer(FundsAction.Deposit, null, changed.copy(availableUsd = 10.0)))
        val sized = FundsPreview.from(wire, suggested(), empty, now)
        ticket.amount = "19"
        rejected { sized.check(changed, now) } // Same gap, different ticket sizing amount.
        val manual = requireNotNull(panel.transfer(FundsAction.Deposit, "10.00", changed))
        val explicit = FundsPreview.from(wire, manual, changed, now)
        ticket.amount = "1"
        explicit.check(empty, now)
        assertEquals(10.0, explicit.request.amount!!, 0.0)
        assertNull(panel.transfer(FundsAction.Deposit, "", empty))
    }

    @Test fun unknownOrderClearNeedsCooldownFreshAccountAndSameAttemptAfterRefresh() {
        val pending = Attempt("SOL", "Long", now - 90_000L)
        var current = pending
        var checks = 0
        fun verify(at: Long = now, fresh: PhoenixAccount? = account, during: () -> Unit = {}) = runBlocking {
            pending.checkClear(address, { current }, { checks++; during(); fresh }, { at })
        }
        rejected { verify(now - 1) }
        assertEquals(0, checks)
        rejected { verify(fresh = null) }
        rejected { verify(fresh = account.copy(asOf = now - 20_000)) }
        rejected { verify(fresh = account.copy(address = "different")) }
        rejected { verify { current = pending.copy() } }
        current = pending
        rejected { verify { current = pending.copy(signature = id) } }
        current = pending
        verify()
        assertTrue(pending.canClear(now))
    }

    @Test fun signedOrderStillNeedsCooldownAndFreshAccountWhenRpcIsPendingOrUnavailable() {
        for (unavailable in listOf(false, true)) {
            val sent = Attempt("SOL", "Long", now - UNKNOWN_WAIT_MS, id)
            assertFalse(sent.canClear(sent.time))
            runBlocking {
                sent.checkReceipt { signature ->
                    assertEquals(id, signature)
                    pollReceipt({
                        if (unavailable) throw IOException()
                        objectOf("state" to "pending")
                    }, {})
                }
            }
            assertEquals(ReceiptState.Pending, sent.receipt)
            assertFalse(sent.canClear(now - 1))
            var reads = 0
            fun verify(at: Long = now, fresh: PhoenixAccount? = account) = runBlocking {
                sent.checkClear(address, { sent }, { reads++; fresh }, { at })
            }
            rejected { verify(now - 1) }
            assertEquals(0, reads)
            rejected { verify(fresh = null) }
            rejected { verify(fresh = account.copy(asOf = now - 20_000)) }
            rejected { verify(fresh = account.copy(address = "different")) }
            assertTrue(sent.canClear(now))
            verify()
            assertEquals(4, reads)
        }
    }

    @Test fun onlyTerminalRpcReceiptsAllowImmediateOrderClearanceAndDoNotSurviveRestart() = runBlocking {
        for (outcome in listOf(ReceiptState.Confirmed, ReceiptState.Failed)) {
            val sent = Attempt("SOL", "Long", now, id)
            sent.checkReceipt { pollReceipt({ objectOf("state" to outcome.name.lowercase()) }) }
            assertTrue(sent.canClear(now))
            sent.checkClear(address, { sent }, { error("Terminal receipt needs no cooldown check") }, { now })
            assertFalse(Attempt.decode(sent.encode()).canClear(now))
        }
    }

    @Test fun onlyAnAlreadySeenTerminalMarketReceiptCanReopenOnANewVisitInTheSameSession() = runBlocking {
        for (outcome in listOf(ReceiptState.Confirmed, ReceiptState.Failed)) {
            val marker = Attempt("SOL", "Long", now, id, market = true)
            fun session() = FundsSession(address, null, { snapshot() }, { error("No handoff") }, { now })
            val session = session()
            val visit = TicketVisit()
            val page = Page.Trade(null)
            visit.open(page, "SOL", null)
            val first = visit.current(page, "SOL")!!
            first.amount = "200"
            first.leverage = "3"
            session.markOutcomeSeen(marker)
            assertFalse(session.canReopen(marker))
            marker.checkReceipt { outcome }
            assertFalse(session.canReopen(marker))
            session.markOutcomeSeen(marker)
            assertTrue(session.canReopen(marker))
            assertFalse(first.reopening)
            assertFalse(session().canReopen(marker))
            val replacement = marker.copy().also { it.checkReceipt { outcome } }
            assertFalse(session.canReopen(replacement))
            session.markOutcomeSeen(replacement)
            assertTrue(session.canReopen(replacement))
            assertFalse(session.canReopen(marker))
            session.markOutcomeSeen(marker)
            assertFalse(session.canReopen(Attempt.decode(marker.encode())))
            visit.open(Page.Home(Tab.Positions), "SOL", null)
            visit.open(page, "SOL", null, session.canReopen(marker))
            val returning = visit.current(page, "SOL")!!
            assertTrue(returning.reopening)
            assertNotSame(first, returning)
            visit.restart(returning, marker, null, automatic = true)
            val next = visit.current(page, "SOL")!!
            assertNotSame(returning, next)
            assertFalse(next.reopening)
            assertTrue(next.lastOutcome!!.contains(if (outcome == ReceiptState.Confirmed) "filled" else "failed"))
            assertEquals("10", next.amount)
            assertEquals("1", next.leverage)
            next.amount = "50"
            visit.restart(returning, marker, null, automatic = true)
            assertSame(next, visit.current(page, "SOL"))
            assertEquals("50", next.amount)
        }
    }

    @Test fun paperNewsTicketKeepsItsVenueAndLabelsThePreviousOrderAsLive() = runBlocking {
        val setup = Setup(Discussion("SOL-breakout", listOf(), listOf()), "Breakout", "Long",
            60.0, 55.0, 65.0, "Trend", "Triggered", limit = 59.0)
        val page = Page.Trade(setup, startPhoenix = false, newsAmount = 100)
        val marker = Attempt("BTC", "Short", now, id, market = true)
        marker.checkReceipt { ReceiptState.Confirmed }
        val visit = TicketVisit()
        visit.open(page, "SOL", null, reopening = true)
        visit.restart(visit.current(page, "SOL")!!, marker, null, automatic = true)
        val paper = visit.current(page, "SOL")!!
        assertTrue(paper.paper)
        assertFalse(paper.isMarket)
        assertEquals("100", paper.amount)
        assertEquals("Last Phoenix Live order · BTC short filled · ${timeLabel(now)}", paper.lastOutcome)
    }

    @Test fun unresolvedLimitsAndUnsavedReceiptsNeverAutoReopen() = runBlocking {
        val session = FundsSession(address, null, { snapshot() }, { true }, { now })
        val market = Attempt("SOL", "Short", now - UNKNOWN_WAIT_MS, id, market = true)
        val invalid = Attempt.decode(JSONObject(market.encode()).put("signature", "bad").toString())
        for (marker in listOf(market, invalid, market.unsigned(), market.copy(market = false),
            market.copy().also { it.receiptSaveFailed = true })) {
            marker.checkReceipt { if (marker === market) ReceiptState.Pending else ReceiptState.Failed }
            session.markOutcomeSeen(marker)
            assertFalse(session.canReopen(marker))
        }
        val draft = TicketVisit()
        val page = Page.Trade(null)
        draft.open(page, "SOL", null)
        draft.restart(draft.current(page, "SOL")!!, market, null, automatic = false)
        assertEquals("", draft.current(page, "SOL")!!.amount)
        assertTrue(draft.current(page, "SOL")!!.lastOutcome!!.contains("unconfirmed"))
    }

    @Test fun terminalMarketRequiresFreshMatchingAccountAndUnchangedReceiptBeforeClearing() = runBlocking {
        val marker = Attempt("SOL", "Long", now, id, market = true)
        marker.checkReceipt { ReceiptState.Confirmed }
        var current: Attempt? = marker
        var reads = 0
        suspend fun verify(result: PhoenixAccount?, during: () -> Unit = {}) {
            marker.checkClear(address, { current }, { reads++; during(); result }, { now })
        }
        for (result in listOf(null, account.copy(address = "different"), account.copy(asOf = now - 20_000))) {
            rejected { runBlocking { verify(result) } }
        }
        rejected { runBlocking { verify(account) { current = marker.copy() } } }
        current = marker
        rejected { runBlocking { verify(account) { current = null } } }
        current = marker
        verify(account)
        assertEquals(6, reads)
        assertFalse(marker.canClearSaved(marker.unsigned()))
        assertTrue(marker.canClearSaved(marker))
        assertFalse(marker.canClearSaved(marker.copy(time = now + 1)))
        assertFalse(marker.canClearSaved(null))
        marker.receiptSaveFailed = true
        assertTrue(marker.canClearSaved(marker.unsigned()))
    }

    @Test fun lateResolutionWhileAcknowledgingUnknownOrderKeepsTheNewOutcomeVisible() {
        val marker = Attempt("SOL", "Long", now - UNKNOWN_WAIT_MS, id, market = true)
        rejected {
            runBlocking {
                marker.checkClear(address, { marker }, {
                    marker.checkReceipt { ReceiptState.Confirmed }
                    account
                }, { now })
            }
        }
        assertEquals(ReceiptState.Confirmed, marker.receipt)
    }

    @Test fun latePendingPollCannotUndoAnAlreadyViewedOutcomeOrUnlockAPendingTransfer() = runBlocking {
        val transfer = FundsAttempt(FundsAction.Withdraw, now)
        val session = FundsSession(address, transfer, { snapshot() }, { true }, { now })
        val marker = Attempt("SOL", "Long", now - UNKNOWN_WAIT_MS, id, market = true)
        val late = CompletableDeferred<ReceiptState>()
        val earlier = launch { marker.checkReceipt { late.await() } }
        yield()
        marker.checkReceipt { ReceiptState.Confirmed }
        session.markOutcomeSeen(marker)
        late.complete(ReceiptState.Pending)
        earlier.join()
        assertEquals(ReceiptState.Confirmed, marker.receipt)
        assertFalse(session.canReopen(marker))
        assertTrue(session.pending)
    }

    @Test fun onlyDefinitePreSigningValidationFailuresClearAnInterruptionMarker() = runBlocking {
        var saved: FundsAttempt? = null
        val session = FundsSession(address, null, { snapshot() }, { saved = it; true }, { now })
        for (inWallet in listOf(false, true)) {
            session.refresh()
            rejected {
                runBlocking {
                    session.dispatch(FundsAction.Deposit) { gate ->
                        gate.check(signing = inWallet) { require(false) { "Expired or wrong network" } }
                        error("no signing request expected")
                    }
                }
            }
            assertNull(saved)
            assertFalse(session.pending)
        }
        session.refresh()
        rejected {
            runBlocking {
                session.dispatch(FundsAction.Deposit) { gate ->
                    gate.check(signing = true) { }
                    gate.check(signing = true) { error("must not dispatch twice") }
                    id
                }
            }
        }
        assertTrue(session.pending)
        assertNotNull(saved)
    }

    @Test fun privateHoldingsAreManageableWithAnUnknownOrderAndCloseRefreshesBeforeReview() = runBlocking {
        val unknown = Attempt.decode("""{"symbol":"SOL","side":"Long","time":$now,"execution":"market"}""")
        var available = false
        var reads = 0
        val session = FundsSession(address, null, fetch = {
            reads++
            if (available) snapshot() else snapshot().put("positions", JSONArray())
        }, persist = { error("Reading positions or preparing a review must not submit funds") }, clock = { now })
        session.refresh()
        assertTrue(session.current()!!.positions.isEmpty())
        session.orderReturned()
        assertNull(session.current())
        available = true
        session.refresh()
        val holding = session.current()!!.positions.single()
        assertEquals(position, holding)
        val close = FundsRequest(FundsAction.Close, position = holding)
        session.checkForReview(close)
        assertEquals(3, reads)
        available = false
        rejected { runBlocking { session.checkForReview(close) } }
        assertTrue(session.current()!!.positions.isEmpty())
        assertEquals(ReceiptState.Pending, unknown.receipt)
        assertFalse(unknown.canClear(now))
        assertEquals(4, reads)
    }

    @Test fun closeBindsTheExactWholePositionAndRejectsChangedQuantityDirectionOrMark() {
        val close = FundsRequest(FundsAction.Close, position = position)
        close.check(account, address, now)
        val body = objectOf(*close.fields())
        assertEquals(setOf("action", "symbol", "netBaseLots", "mark"), body.keys().asSequence().toSet())
        assertEquals(56L, body.getLong("netBaseLots"))
        for (changed in listOf(position.copy(lots = -56), position.copy(lots = 55), position.copy(mark = 60.7))) {
            rejected { close.check(account.copy(positions = listOf(changed)), address, now) }
        }
        rejected { close.check(account.copy(positions = emptyList()), address, now) }
        rejected { close.check(account, address, now + 20_000) }
    }

    @Test fun onlyValidatedWireCanBeReviewedAndApprovalIsSingleUse() = runBlocking {
        val samples = JSONArray(requireNotNull(javaClass.getResource("/funds-wire.json")).readText())
        val deposit = (0 until samples.length()).map { samples.getJSONObject(it).getJSONObject("preview") }
            .first { it.getString("action") == "deposit" }
        val request = FundsRequest(FundsAction.Deposit, 10.0)
        assertEquals(setOf("action", "amountUsd"), objectOf(*request.fields()).keys().asSequence().toSet())
        val review = FundsPreview.from(deposit, request, account, now)
        val original = review.bytes()
        review.bytes()[0] = 0
        assertArrayEquals(original, review.bytes())
        review.claim()
        rejected { review.claim() }
        rejected { review.check(account.copy(walletSol = .000000001), now) }
        rejected { review.check(account.copy(walletUsd = 9.0), now) }
        rejected { review.check(account.copy(asOf = review.expires), review.expires) }
        rejected { runBlocking { FundsPreview.from(deposit, request.copy(amount = 9.0), account, now) } }
    }

    @Test fun lateReadsCannotRestoreStaleOrFailedPrivateAccountData() = runBlocking {
        val slow = CompletableDeferred<JSONObject>()
        var next = 0
        val session = FundsSession(address, null, fetch = {
            when (++next) {
                1 -> slow.await()
                2 -> snapshot()
                3 -> snapshot().put("asOf", now - 1L)
                else -> throw IOException()
            }
        }, persist = { true }, clock = { now })
        val first = async { session.refresh() }
        yield()
        assertEquals(account, session.refresh())
        slow.complete(snapshot().put("walletUsd", 1000))
        assertNull(first.await())
        assertEquals(account, session.current())
        assertNull(session.refresh())
        assertNull(session.current())
        assertNull(session.refresh())
        assertTrue(session.unavailable)
        rejected { session.requireReady() }
    }

    @Test fun interruptedHandoffBlocksRetriesAcrossRestartsUntilExplicitAcknowledgment() = runBlocking {
        var time = now
        var saved: FundsAttempt? = null
        fun restore() = FundsSession(address, saved,
            fetch = { snapshot().put("asOf", time) }, persist = { saved = it; true }, clock = { time })
        val session = restore()
        session.refresh()
        val job = launch {
            session.dispatch(FundsAction.Deposit) {
                assertEquals(saved, session.attempt)
                awaitCancellation()
            }
        }
        yield()
        job.cancelAndJoin()
        val marker = requireNotNull(saved)
        assertEquals(marker, FundsAttempt.decode(marker.encode()))
        assertEquals(setOf("time", "action"), JSONObject(marker.encode()).keys().asSequence().toSet())
        val restarted = restore()
        restarted.refresh()
        rejected { runBlocking { restarted.dispatch(FundsAction.Deposit) { error("duplicate") } } }
        rejected { runBlocking { restarted.acknowledge(marker) } }
        time += 90_000
        rejected { runBlocking { restarted.acknowledge(marker) } }
        restarted.refresh()
        restarted.acknowledge(marker)
        assertNull(saved)
        assertFalse(restarted.pending)
    }

    @Test fun boundedReceiptCheckNeverResubmitsAndOnlyTerminalAnswersUnlockFunds() = runBlocking {
        var polls = 0
        assertEquals(ReceiptState.Pending, pollReceipt({ polls++; objectOf("state" to "pending") }, {}))
        assertEquals(8, polls)
        assertEquals(ReceiptState.Pending, pollReceipt({ objectOf("state" to "success") }, {}))
        assertEquals(ReceiptState.Pending, pollReceipt({ throw IOException() }, {}))
        var sent = 0
        var saved: FundsAttempt? = null
        for (outcome in listOf(ReceiptState.Confirmed, ReceiptState.Failed)) {
            val session = FundsSession(address, saved, { snapshot() }, { saved = it; true }, { now })
            session.refresh()
            session.dispatch(FundsAction.Withdraw) { sent++; id }
            assertEquals(id, saved?.signature)
            session.checkReceipt { ReceiptState.Pending }
            assertTrue(session.pending)
            session.checkReceipt { pollReceipt({ objectOf("state" to outcome.name.lowercase()) }) }
            assertEquals(outcome, session.state)
            assertFalse(session.pending)
            assertNull(saved)
        }
        assertEquals(2, sent)
        val failed = FundsSession(address, null, { snapshot() }, { false }, { now })
        failed.refresh()
        rejected { runBlocking { failed.dispatch(FundsAction.Deposit) { error("no storage") } } }
        rejected { checkedTxId(ByteArray(64)) }
        rejected { checkedTxId("bogus") }
    }
}
