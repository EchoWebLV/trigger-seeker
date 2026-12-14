package app.trigger.seeker

import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

private data class PaperReview(val ticket: Ticket, val openedAt: Long)
private val amountInput = Regex("[0-9]{0,7}(\\.[0-9]{0,2})?")
private val levelInput = Regex("[0-9]{0,12}(\\.[0-9]{0,14})?")

@Composable
fun TradeScreen(model: TriggerModel, page: Page.Trade) {
    val draft = model.ticketDraft(page) ?: return
    key(draft) {
        val receipt = model.attempt
        when {
            receipt == null -> draft.EditTicket(model)
            draft.reopening -> {
                ScrollPage { Body("Checking your previous order and Phoenix account…") }
                LaunchedEffect(model.busy, receipt) {
                    if (!model.busy && model.ticketDraft(page) === draft && model.attempt === receipt)
                        model.newOrder(receipt, draft, automatic = true)
                }
            }
            else -> OrderStatus(model, receipt) { model.newOrder(receipt, draft) }
        }
    }
}

@Composable
private fun TicketDraft.EditTicket(model: TriggerModel) {
    val setup = page.setup
    val source = page.source
    val context = LocalContext.current
    val host = LocalActivity.current as ComponentActivity
    val quote = model.room?.market
    val tokenized = isTokenized(symbol)
    val priceType = quoteName(symbol)
    val canUsePhoenix = quote?.liveEnabled == true && quote.symbol == symbol && model.fresh
    val direct = isMarket
    val manual = setup == null && source == null
    var review by remember { mutableStateOf<PaperReview?>(null) }
    var live by remember { mutableStateOf<LivePreview?>(null) }
    val spot = remember(setup) { quote?.price?.takeIf {
        setup != null && kotlin.math.abs(it / setup.entry - 1) < 1e-6
    } ?: setup?.entry }
    val entry = when {
        paper -> spot ?: quote?.price
        direct -> quote?.mark
        setup == null -> limit.toDoubleOrNull()
        else -> setup.limit
    }
    val missingEntry = entry == null || !entry.isFinite() || entry <= 0
    val needsLevels = setup != null || !paper
    val levels = if (needsLevels && !missingEntry) Levels(requireNotNull(entry),
        stop.toDoubleOrNull() ?: 0.0, target.toDoubleOrNull() ?: 0.0).takeIf { it.valid(side) } else null
    val budget = amount.toDoubleOrNull() ?: 0.0
    val multiplier = if (byRisk) 1 else leverage.toIntOrNull() ?: 0
    val usd = if (byRisk) levels?.riskSize(budget) ?: 0.0 else positionValue(budget, multiplier)
    val sizing = if (multiplier > 1 && validAmount(usd, paper)) LeveragedSize(budget, multiplier) else null
    val valid = !missingEntry && validAmount(usd, paper) && (!needsLevels || levels != null)
    val wallet = model.user?.wallet == true
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(setup) {
        while (true) {
            delay(1000)
            now = System.currentTimeMillis()
        }
    }
    val changed = when {
        source != null -> copyRejected || !source.canCopy(model.room, now) || source.symbol != symbol
        setup != null -> !setup.active(now) || !model.current(setup)
        else -> false
    }
    LaunchedEffect(quote, canUsePhoenix, direct, side) {
        if (canUsePhoenix) seedExits(quote, System.currentTimeMillis())
    }
    val prices = if (direct) marketEntry(symbol, side, entry) else null
    val estimate = prices?.estimate(symbol, usd, levels)
    val issue = when {
        paper -> null
        !canUsePhoenix -> quote?.takeUnless { it.liveEnabled }?.paperOnlyReason ?: STALE_MARK
        direct && !quote.freshMark(symbol, now) -> STALE_MARK
        missingEntry -> if (direct) STALE_MARK else "Enter a passive limit or switch to Market."
        levels == null -> if (side == "Long") "Set a stop below entry and a target above."
            else "Set a stop above entry and a target below."
        direct -> levels.marketIssue(symbol, side, quote, now)
        else -> levels.phoenixIssue(symbol, side, quote.mark, setup)
    }
    val funds = model.funds
    if (!paper && funds != null && model.fundsPanel == null) WatchFunds(model, funds)
    val balance = funds?.current(now)
    val holding = balance?.positions?.singleOrNull { it.symbol == symbol }
    val opposite = direct && holding != null && holding.side != side
    val sizingAmount = sizingUsd
    val ready = balance?.funded(sizingAmount) == true && !funds.pending
    val adding = addingTo != null
    if (adding && balance != null && !additionMatches(balance)) {
        ScrollPage {
            Heading("Check your $symbol position", 22)
            Gap()
            Body(HOLDING_CHANGED)
            Gap()
            Action("View positions", Modifier.fillMaxWidth(), enabled = !model.busy) { model.home(Tab.Positions) }
        }
        return
    }
    val monitor = rememberTicketMonitor(model, !paper, byRisk)
    val limits = monitor.limits.current(symbol, now)
    val preview = live
    if (preview != null && !canUsePhoenix) {
        LaunchedEffect(preview) { live = null }
    } else if (preview != null) {
        ReviewOrder(model, preview, changed, monitor.invalidation ?: FUNDS_CHANGED.takeUnless { ready }, cancel = { live = null }) {
            live = null
            amount = ""
            leverage = "1"
            model.submit(host, preview, monitor)
        }
        return
    }
    val config = limits.config
    val account = limits.account
    val marketAccountIssue = if (direct && wallet) {
        marketSizingIssue(config, account, symbol, side, budget, now)
            ?: balance?.marketPositionIssue(symbol, side, account)
    } else null
    val maximum = remember(limits, budget, entry, side, paper, wallet, direct, marketAccountIssue) {
        if (marketAccountIssue != null) 1 else limits.maximum(budget, entry ?: 0.0, side, paper, wallet, market = direct)
    }
    val sizingIssue = when {
        multiplier < 1 -> "Enter a whole number starting at 1x."
        marketAccountIssue != null -> marketAccountIssue
        missingEntry -> null
        direct -> if (prices != null && validAmount(usd, false))
            config?.marketLotIssue(prices, usd, multiplier, side, account?.netBaseLots ?: 0L) else null
        else -> sizing?.limitIssue(config, account, symbol, side, paper, requireNotNull(entry), now)
    }
    fun currentChoice(time: Long): GuideChoice? {
        if (model.busy || !model.fresh || model.ticketDraft(page) !== this || model.attempt != null ||
            model.fundsPanel != null || review != null || live != null) return null
        val account = model.funds?.takeUnless { it.pending }?.current(time)
        return guideChoice(model.room, monitor.limits, spot, account, model.user?.address, time)
    }
    // Capture what was displayed, including mark and side. Never rebuild a different
    // order from mutable fields in a delayed tap or after a login.
    val ticket = if (valid && model.fresh && !changed && issue == null && sizingIssue == null && additionMatches(balance) &&
        (paper || ready && canUsePhoenix)) Ticket(symbol, side, usd, paper, setup, levels,
        budget.takeIf { byRisk }, source, sizing, manualLive = !paper && manual,
        tappedMarkTime = if (direct) requireNotNull(quote).markTime else null,
        reviewedHolding = if (direct) balance?.holding(symbol) else null) else null

    val action: @Composable () -> Unit = {
        val label = when {
            paper -> "Review paper trade"
            direct && model.busy -> if (model.awaitingWallet) "Waiting for wallet" else "Checking Phoenix"
            adding -> "Add to $symbol ${side.lowercase()} on Phoenix"
            direct -> "Open $side on Phoenix"
            else -> "Preview Phoenix order"
        }
        // A price, side, account size or draft change cancels a held tap.
        key(ticket, if (direct) account?.netBaseLots else null) {
            Action(label, Modifier.fillMaxWidth(), enabled = !model.busy && ticket != null, loading = model.busy,
                accent = if (direct) direction(side) else PaperWhite) {
                if (ticket == null || model.busy || model.ticketDraft(page) !== this@EditTicket ||
                    model.fundsPanel != null || model.attempt != null) return@Action
                if (ticket.market) {
                    if (monitor.limits.account?.netBaseLots != account?.netBaseLots) return@Action
                    model.openMarket(host, ticket, monitor)
                } else model.signedIn {
                    if (source != null && (!model.fresh || !source.canCopy(model.room, System.currentTimeMillis()))) {
                        model.notice(COPY_CHANGED)
                        return@signedIn
                    }
                    if (ticket.paper) review = PaperReview(ticket, SystemClock.elapsedRealtime())
                    else model.preview(ticket, monitor) { live = it }
                }
            }
        }
    }
    TicketLayout(direct && ready, footer = {
        if (ticket != null && prices != null && estimate?.exposure != null && balance != null) {
            MarketSummary(ticket, estimate, prices, balance.address)
        } else if (!model.busy) {
            Body(when {
                changed -> "Check the latest setup or source."
                issue != null -> issue
                sizingIssue != null -> sizingIssue
                else -> "Check your order size and exits."
            }, Down)
        }
        Gap(6.dp)
        action()
    }) { pinned ->
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Heading(if (paper) "Paper trade" else "Phoenix Live", 24)
                Label(if (paper) "Public simulation" else "Mainnet · real money", color = if (paper) Muted else EventAmber)
            }
            if (!adding && (canUsePhoenix || !paper)) TextButton(enabled = !model.busy, onClick = {
                chooseVenue(if (paper) "Phoenix" else "Paper", quote)
            }) { Text(if (paper) "Phoenix Live" else "Practice with paper") }
        }
        Gap(10.dp)
        lastOutcome?.let {
            Body(it, PaperWhite)
            Gap(10.dp)
        }
        if (!paper) {
            if (balance != null && holding != null) {
                val position = holding
                TicketHolding(balance, position, !model.busy && !funds.pending) {
                    if (model.ticketDraft(page) === this@EditTicket && model.attempt == null)
                        model.reviewClose(funds, position)
                }
                if (opposite) Body("Close this position before opening the other side.", EventAmber)
                Gap(12.dp)
            }
            if (!adding) Choices(listOf("Market", "Limit"), execution, Modifier.fillMaxWidth()) {
                if (!model.busy) chooseExecution(it)
            }
            Gap(10.dp)
        } else {
            if (quote?.liveEnabled == false) Body(quote.paperOnlyReason)
            Body("Your simulated position and result are public. No funds move.")
            Gap(10.dp)
        }
        when {
            adding -> {
                Heading("Add to $symbol ${side.lowercase()}", 20, color = direction(side))
                Body("Market order. The new exits cover the added size only.")
            }
            manual -> Choices(listOf("Long", "Short"), side, Modifier.fillMaxWidth()) {
                if (!model.busy) chooseSide(it)
            }
            source != null -> {
                CopySummary(source, quote)
                Body(if (paper) "One simulation. Close it manually."
                    else "One Phoenix order. The source trader’s changes never adjust your order.")
            }
            setup != null -> Row(verticalAlignment = Alignment.CenterVertically) {
                Heading(setup.name, 20, Modifier.weight(1f))
                Pill(side, color = direction(side))
            }
        }
        if (changed) {
            Gap(8.dp)
            Body(if (source != null) COPY_CHANGED else "This setup changed or expired. Review the latest levels.", Down)
            if (source != null) TextButton(enabled = !model.busy, onClick = { model.home(Tab.CopyTrade) }) {
                Text("Back to Copy Trade")
            }
        }
        if (!paper && !manual && (changed || source != null || issue != null)) {
            TextButton(enabled = !model.busy, onClick = { model.openManualMarket(this@EditTicket) }) {
                Text("Open manual market ticket")
            }
        }
        if (paper) {
            PairRow("$priceType entry estimate", entry?.takeIf { it.isFinite() && it > 0 }?.let(::indicativeUsd) ?: "Unavailable")
        } else {
            PairRow("Phoenix mark", quote?.mark?.takeIf { it > 0 && it.isFinite() }?.let(::exactUsd) ?: "Unavailable")
            if (!direct) {
                if (setup != null) PairRow("Passive limit", if (missingEntry) "Unavailable" else exactUsd(requireNotNull(entry)))
                else {
                    Gap(8.dp)
                    Fields("Your limit · USD", limit, "Passive entry", {
                        val input = it.replace(',', '.')
                        if (!model.busy && levelInput.matches(input)) limit = input
                    }, keyboard = KeyboardType.Decimal)
                    TextButton(onClick = { limit = passiveInput(quote, symbol, side) }, enabled = !model.busy && canUsePhoenix) {
                        Text("Use current mark")
                    }
                }
            }
        }
        if (tokenized) {
            Body(if (paper) "CoinGecko supplies the tokenized reference price. No ownership of the underlying asset."
                else "Phoenix perpetual. Prices can differ from the chart. No ownership of the underlying asset.")
            Gap(8.dp)
        }
        if (!direct && (setup != null || manual && !paper)) {
            Choices(listOf("Order size", "Dollar risk"), mode, Modifier.fillMaxWidth()) {
                if (!model.busy) chooseMode(it)
            }
            Gap(10.dp)
        }
        Gap(4.dp)
        Fields(if (byRisk) "Risk at stop · USD" else "Amount · USD", amount, "0.00", {
            val input = it.replace(',', '.')
            if (!model.busy && amountInput.matches(input)) amount = input
        }, keyboard = KeyboardType.Decimal)
        Gap(8.dp)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            (if (byRisk) listOf("1", "5", "10", "25") else listOf("10", "25", "50", "100")).forEach { size ->
                Box(Modifier.weight(1f).clip(CircleShape).background(if (size == amount) Line else Panel)
                    .clickable(enabled = !model.busy) { amount = size }.padding(vertical = 10.dp),
                    contentAlignment = Alignment.Center) {
                    Text("\$$size", fontWeight = Strong)
                }
            }
        }
        Gap(12.dp)
        if (!byRisk) {
            LeverageControls(leverage, maximum, limits, balance, paper, wallet, budget, !missingEntry && budget >= 1,
                model.busy, market = direct) { leverage = it }
        } else Body("Dollar risk sizes the position from your stop. No multiplier applies.")
        Gap(8.dp)
        if (usd > 0) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Label(when {
                    direct -> "Requested value"
                    byRisk -> "Calculated order"
                    else -> "Est. notional"
                }, Modifier.weight(1f))
                Heading(money(usd), 25, color = direction(side))
            }
            if (estimate != null) PairRow("Est. after lot rounding", exactUsd(estimate.notional))
        }
        if (!validAmount(usd, paper) && amount.isNotBlank() && multiplier > 0 && (!byRisk || levels != null)) {
            val bounds = if (paper) "$1 to $1,000,000" else "$1 to $100,000"
            Body(when {
                byRisk && budget !in 0.01..100_000.0 -> "Enter a risk from $0.01 to $100,000."
                byRisk -> "Calculated order must be $bounds. Adjust the risk or stop."
                multiplier > 1 -> "Enter at least $1. Total position must be $bounds."
                else -> "Enter $bounds."
            }, Down)
        }
        if (sizingIssue != null && sizingIssue !in listOf(CONFIG_REQUIRED, EXPOSURE_REQUIRED, OVER_COLLATERAL) &&
            (ready || !direct || multiplier < 1)) Body(sizingIssue, Down)
        if (!paper && !ready && (!opposite || funds.pending)) {
            Gap(12.dp)
            TicketFunds(model, balance, sizingAmount)
        }
        val choice = currentChoice(now)
        if (choice != null) {
            key(choice) {
                Gap(12.dp)
                GuideSummary(choice.guide, choice.replay, multiplier) {
                    useGuide(choice, currentChoice(System.currentTimeMillis()))
                }
            }
        } else if (setup != null && !changed) {
            val latest = model.room?.let { SignalTarget(symbol, setup.discussion.id, setup.signalId).match(it, now) }
            if (latest != null && setup.stillTriggered(latest)) {
                Gap(12.dp)
                Scorecard(latest.score)
                Body("Strategy history at 1× across both directions. Custom exits are excluded.")
            }
        }
        if (needsLevels) {
            Gap(14.dp)
            ExitFields(target, stop, model.busy, { target = it }, { stop = it })
            if (setup != null || direct) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Body(if (setup != null) "Edit the setup exits." else "Defaults · TP 4% · SL 2%")
                    }
                    TextButton(enabled = !model.busy && (setup != null || canUsePhoenix && quote.freshMark(symbol, now)),
                        onClick = {
                            if (setup != null) {
                                target = priceInput(setup.target)
                                stop = priceInput(setup.stop)
                            } else seedExits(quote, System.currentTimeMillis(), reset = true)
                        }) { Text("Reset levels") }
                }
            }
            if (issue != null) Body(issue, Down)
            else if (paper && levels == null) Body("Set a stop and target on opposite sides of the entry.", Down)
        }
        if (!model.fresh || !paper && (issue == STALE_MARK || !canUsePhoenix)) {
            if (paper) Body("Refresh the market before reviewing a trade.")
            TextButton(onClick = { model.refresh() }, enabled = !model.busy) { Text("Refresh market") }
        }
        if (direct && prices != null) {
            PairRow(if (side == "Long") "Maximum fill" else "Minimum fill", exactUsd(prices.cap))
            Body("Full fill or cancel. Up to 0.30% against the rounded mark. Lot rounding and the fill price can change the final value.")
            Body("TP uses a limit. SL allows 1% slippage plus tick rounding. Either exit may fail. Estimates exclude fees and slippage.")
        }
        if (direct) estimate?.exposure?.let {
            Label("Estimates for this order only")
            ExposureRows(it, sizing)
        }
        else if (levels != null && validAmount(usd, paper)) ExposureRows(levels.estimate(usd), sizing)
        if (paper) {
            if (!needsLevels && validAmount(usd, true)) ManualDownside(usd)
            Body(PAPER_MODEL)
            if (setup != null) Body("A sampled ${priceType.lowercase()} crossing closes the trade. Gaps can increase loss.")
        } else if (ready) {
            if (direct) {
                Gap(6.dp)
                Body("Real money · Cross margin puts your entire balance at risk. Trading and network fees apply. Setup may require SOL rent.", PaperWhite)
            } else Body("Cross margin can expose your entire balance. Stops may fail. Estimates exclude fees and slippage.")
            PairRow("Wallet · ${shorten(requireNotNull(balance).address)}", "${money(balance.availableUsd)} available")
        }
        if (!pinned && (paper || ready)) {
            Gap(10.dp)
            action()
        }
        if (!paper && ready) LinkRow("Manage funds and positions", "Private Phoenix account", IconArt.Wallet) {
            model.openFunds(inTicket = true)
        }
        if (estimate != null) {
            PairRow("Estimated size", "${estimate.units.stripTrailingZeros().toPlainString()} $symbol")
        } else if (!direct && !missingEntry && validAmount(usd, paper)) {
            PairRow("Estimated size", "${quantity(usd / requireNotNull(entry))} $symbol")
        }
        if (!paper && wallet) {
            val projectedUsd = if (direct) estimate?.notional?.toDouble() else usd.takeIf { validAmount(it, false) }
            when {
                account != null -> CrossRows(account, side, projectedUsd)
                byRisk -> Body(limits.missingExposureText(balance, byRisk = true))
            }
        }
        Gap(12.dp)
        UpcomingNotice(model, symbol)
        if (levels != null) {
            Gap(8.dp)
            Label("${model.range} ${if (tokenized) "reference" else "spot"} · Drag TP or SL")
            TradeChart(model.room?.chart.orEmpty(), levels, side, !model.busy && !changed) { isTarget, value ->
                if (isTarget) target = priceInput(value) else stop = priceInput(value)
            }
        }
        Source(compact = true)
        if (canUsePhoenix) {
            Gap(12.dp)
            Rule()
            LinkRow("Open Phoenix", "Review resting limits and cancellations.", IconArt.UpRight) {
                context.browse(phoenixUrl(symbol))
            }
            if (!paper && wallet) SyncAction(model, symbol)
        }
    }
    review?.let { confirmation ->
        val ticket = confirmation.ticket
        val cancel = { review = null }
        val plan = ticket.levels
        val sizingBlocked = ticket.sizing != null && sizingIssue != null
        AlertDialog(
            onDismissRequest = cancel,
            title = { Heading("Open paper ${ticket.side.lowercase()}?", 22) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    ticket.source?.let { CopySummary(it, quote) }
                    ticket.sizing?.let { SizingRows(it) }
                    PairRow(if (ticket.source != null) "Your order" else "$symbol · ${ticket.side}",
                        money(ticket.usd), direction(ticket.side))
                    if (plan != null) {
                        PairRow("Entry estimate", indicativeUsd(plan.entry))
                        PairRow("Take profit", exactUsd(plan.target), Up)
                        PairRow("Stop loss", exactUsd(plan.stop), Down)
                        Rule()
                        ticket.riskUsd?.let { PairRow("Risk budget", money(it)) }
                        ExposureRows(plan.estimate(ticket.usd), ticket.sizing)
                    } else if (quote != null) {
                        PairRow("Entry estimate", indicativeUsd(quote.price))
                        PairRow("Estimated size", "${quantity(ticket.usd / quote.price)} $symbol")
                        ManualDownside(ticket.usd)
                    }
                    UpcomingNotice(model, ticket.symbol)
                    Gap(8.dp)
                    Body(when {
                        sizingBlocked -> sizingIssue
                        (changed || !model.fresh) && ticket.source != null -> COPY_CHANGED
                        changed || !model.fresh -> "Review expired. Return to the market for fresh prices."
                        plan != null -> "Public simulation at the CoinGecko ${priceType.lowercase()} price. Gaps can increase loss. Estimates exclude fees and slippage."
                        else -> "Public simulation at the latest ${priceType.lowercase()} quote. No funds move."
                    })
                    if (ticket.sizing != null) Body(PAPER_MODEL)
                }
            },
            confirmButton = {
                TextButton(enabled = model.fresh && !changed && !model.busy && !sizingBlocked, onClick = {
                    review = null
                    model.openPaper(ticket, monitor.limits.config, confirmation.openedAt)
                }) { Text("Open paper trade") }
            },
            dismissButton = { TextButton(onClick = cancel) { Text("Cancel", color = Muted) } },
        )
    }
}

@Composable
private fun TicketLayout(
    fundedMarket: Boolean, footer: @Composable ColumnScope.() -> Unit,
    form: @Composable ColumnScope.(pinned: Boolean) -> Unit,
) {
    // Keep a single action. With the keyboard open or larger text, leave it in
    // the scrollable form so it cannot cover inputs or the order disclosures.
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val scale = LocalDensity.current.fontScale
        val pinned = fundedMarket && maxHeight >= 510.dp * scale.coerceAtLeast(1f) &&
            maxWidth >= 330.dp * scale.coerceAtLeast(1f)
        Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f)) { ScrollPage { form(pinned) } }
            if (pinned) {
                Rule()
                Column(Modifier.fillMaxWidth().padding(horizontal = Pad, vertical = 10.dp), content = footer)
            }
        }
    }
}

@Composable
private fun MarketSummary(ticket: Ticket, estimate: MarketEstimate, prices: MarketEntry, address: String) {
    val cap = if (ticket.side == "Long") "max" else "min"
    val size = estimate.units.stripTrailingZeros().toPlainString()
    val exposure = requireNotNull(estimate.exposure)
    val loss = signed(-exposure.loss.toDouble(), percent = false)
    val target = exactUsd(requireNotNull(estimate.target))
    val stop = exactUsd(requireNotNull(estimate.stop))
    Text("${shorten(address)} · ${ticket.sizing?.leverage ?: 1}× · Est. ${exactUsd(estimate.notional)}",
        color = PaperWhite, fontSize = 14.sp, lineHeight = 19.sp, fontWeight = Strong)
    Text("$size ${ticket.symbol} · $cap ${exactUsd(prices.cap)} · Fill or cancel",
        color = PaperWhite, fontSize = 13.sp, lineHeight = 18.sp)
    Text("TP $target · SL $stop · Est. $loss at stop for this order only",
        color = PaperWhite, fontSize = 13.sp, lineHeight = 18.sp)
    if (exposure.exceeds(ticket.sizing)) Body(STOP_WARNING, Down)
    Text("All cross funds at risk. Exits can fail. Fees and slippage apply. Approve in wallet.",
        color = Muted, fontSize = 12.sp, lineHeight = 16.sp)
}

@Composable
private fun ExitFields(target: String, stop: String, busy: Boolean, setTarget: (String) -> Unit, setStop: (String) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Fields("Take profit · TP", target, "Price", {
                val input = it.replace(',', '.')
                if (!busy && levelInput.matches(input)) setTarget(input)
            }, keyboard = KeyboardType.Decimal)
        }
        Column(Modifier.weight(1f)) {
            Fields("Stop loss · SL", stop, "Price", {
                val input = it.replace(',', '.')
                if (!busy && levelInput.matches(input)) setStop(input)
            }, keyboard = KeyboardType.Decimal)
        }
    }
}

@Composable
internal fun ExposureRows(exposure: Exposure, sizing: LeveragedSize? = null) {
    PairRow("Est. gain at target", signed(exposure.gain.toDouble(), percent = false), Up)
    PairRow("Est. loss at stop", signed(-exposure.loss.toDouble(), percent = false), Down)
    if (exposure.exceeds(sizing)) Body(STOP_WARNING, Down)
}
