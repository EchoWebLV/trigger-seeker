package app.trigger.seeker

import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.animateContentSize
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

private data class PaperReview(val ticket: Ticket, val openedAt: Long)
private val amountInput = Regex("[0-9]{0,7}(\\.[0-9]{0,2})?")
private val levelInput = Regex("[0-9]{0,12}(\\.[0-9]{0,14})?")

@Composable
fun TradeScreen(model: TriggerModel, page: Page.Trade) {
    val setup = page.setup
    val source = page.source
    val context = LocalContext.current
    val host = LocalActivity.current as ComponentActivity
    val quote = model.room?.market
    val symbol = model.symbol
    val tokenized = isTokenized(symbol)
    val priceType = quoteName(symbol)
    val canUsePhoenix = quote?.liveEnabled == true && quote.symbol == symbol && model.fresh
    val manual = setup == null && source == null
    var venue by remember { mutableStateOf(if (page.startPhoenix) "Phoenix" else "Paper") }
    val paper = venue == "Paper"
    var side by remember { mutableStateOf(source?.side ?: setup?.side ?: "Long") }
    var limit by remember(venue, side) { mutableStateOf(if (source != null && !paper) {
        source.passiveInput(quote)
    } else "") }
    var mode by remember { mutableStateOf("Order size") }
    val byRisk = mode == "Dollar risk" && (setup != null || manual && !paper)
    var leverage by remember(venue, mode) { mutableStateOf("1") }
    var amount by remember(venue, mode) {
        mutableStateOf(if (paper && !manual && !byRisk) (page.newsAmount ?: 100).toString() else "")
    }
    var stop by remember(side) { mutableStateOf(setup?.stop?.let(::priceInput).orEmpty()) }
    var target by remember(side) { mutableStateOf(setup?.target?.let(::priceInput).orEmpty()) }
    var review by remember { mutableStateOf<PaperReview?>(null) }
    var live by remember { mutableStateOf<LivePreview?>(null) }
    val spot = remember(setup) { quote?.price?.takeIf {
        setup != null && kotlin.math.abs(it / setup.entry - 1) < 1e-6
    } ?: setup?.entry }
    val entry = when {
        paper -> spot ?: quote?.price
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
    val issue = if (!paper && levels != null) levels.phoenixIssue(symbol, side, quote?.mark, setup) else null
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
        source != null -> !source.canCopy(model.room, now) || source.symbol != symbol
        setup != null -> !setup.active(now) || !model.current(setup)
        else -> false
    }
    val receipt = model.attempt
    if (receipt != null) {
        OrderStatus(model, receipt) {
            live = null
            amount = ""
            leverage = "1"
            mode = "Order size"
            limit = ""
            stop = setup?.stop?.let(::priceInput).orEmpty()
            target = setup?.target?.let(::priceInput).orEmpty()
            side = source?.side ?: setup?.side ?: "Long"
            review = null
            venue = if (setup != null && canUsePhoenix) "Phoenix" else "Paper"
            model.newOrder()
        }
        return
    }
    // A session can close while the user is editing or reviewing a live order.
    // Discard the live preview and require a deliberate return to paper mode.
    if (!paper && !canUsePhoenix) {
        LaunchedEffect(Unit) { live = null }
        ScrollPage {
            val reason = if (quote != null && !quote.liveEnabled) quote.paperOnlyReason
                else "Refresh the market and review a new quote."
            Empty("Live orders paused", reason, IconArt.Clock) {
                Action("Return to paper", Modifier.fillMaxWidth(), enabled = !model.busy) { venue = "Paper" }
                LinkRow("Refresh market", art = IconArt.Refresh) { model.refresh() }
            }
        }
        return
    }
    val monitor = rememberTicketMonitor(model, !paper, byRisk)
    val limits = monitor.limits.current(symbol, now)
    val preview = live
    if (preview != null) {
        ReviewOrder(model, preview, changed, monitor.invalidation, cancel = { live = null }) {
            live = null
            amount = ""
            leverage = "1"
            model.submit(host, preview, monitor)
        }
        return
    }
    val config = limits.config
    val account = limits.account
    val maximum = remember(limits, budget, entry, side, paper, wallet) {
        limits.maximum(budget, entry ?: 0.0, side, paper, wallet)
    }
    val sizingIssue = when {
        multiplier < 1 -> "Enter a whole number starting at 1x."
        missingEntry -> null
        else -> sizing?.limitIssue(config, account, symbol, side, paper, requireNotNull(entry), now)
    }
    ScrollPage {
        if (canUsePhoenix) {
            Choices(listOf("Paper", "Phoenix"), venue, Modifier.fillMaxWidth()) {
                if (!model.busy && venue != it) {
                    if (manual) mode = "Order size"
                    venue = it
                }
            }
            Gap(15.dp)
        } else if (quote != null && !quote.liveEnabled) {
            Label("Paper only")
            Body(quote.paperOnlyReason, PaperWhite)
            Gap(15.dp)
        }
        Label(if (paper) "Simulation · public" else "Solana mainnet · real funds")
        Gap(4.dp)
        if (tokenized) {
            Body(if (paper) "This simulation uses a CoinGecko tokenized reference price. You receive no ownership of the underlying asset."
                else "This order trades a Phoenix perpetual. Its price can differ from the tokenized chart. You receive no ownership of the underlying asset.")
            Gap(10.dp)
        }
        if (setup == null) {
            if (source != null) {
                CopySummary(source, quote)
                Body(if (paper) "One public simulation at the latest ${priceType.lowercase()} price. Close it manually. No funds move."
                    else "One Phoenix order. Set your own limit and exits. Changes by the source trader never adjust your order.")
            } else {
                Heading(if (paper) "Paper trade" else "Phoenix perpetual", 28)
                Gap(10.dp)
                Body(if (paper) "Your simulated position and result will be public. No funds move."
                    else "Choose your direction, passive limit and conditional exits.")
                Gap(12.dp)
                Choices(listOf("Long", "Short"), side, Modifier.fillMaxWidth()) { if (!model.busy) side = it }
                if (paper) PairRow(priceType, quote?.price?.let(::indicativeUsd) ?: "Unavailable")
            }
            if (!paper) {
                Gap(12.dp)
                PairRow("Phoenix mark", quote?.mark?.takeIf { it > 0 }?.let(::indicativeUsd) ?: "Unavailable")
                Gap(8.dp)
                Fields("Your limit · USD", limit, "Passive entry", {
                    val input = it.replace(',', '.')
                    if (!model.busy && levelInput.matches(input)) limit = input
                }, keyboard = KeyboardType.Decimal)
                TextButton(onClick = { limit = passiveInput(quote, symbol, side) }, enabled = !model.busy && model.fresh) {
                    Text("Use current mark")
                }
                ExitFields(target, stop, model.busy, { target = it }, { stop = it })
                Gap(8.dp)
                if (levels == null) Body(if (side == "Long") "Set a stop below your limit and a target above."
                    else "Set a stop above your limit and a target below.")
                else if (issue != null) Body(issue, Down)
                else {
                    TradeChart(model.room?.chart.orEmpty(), levels, side, !model.busy && !changed) { isTarget, value ->
                        if (isTarget) target = priceInput(value) else stop = priceInput(value)
                    }
                }
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Heading(setup.name, 24, Modifier.weight(1f))
                Pill(side, color = direction(side))
            }
            if (!paper) PairRow("Phoenix mark", quote?.mark?.takeIf { it > 0 }?.let(::indicativeUsd) ?: "Unavailable")
            PairRow(if (paper) "$priceType entry estimate" else "Passive limit",
                if (missingEntry) "Unavailable" else indicativeUsd(requireNotNull(entry)))
            val chart = levels ?: setup.let {
                Levels(if (paper) it.entry else it.limit, it.stop, it.target).takeIf { values -> values.valid(side) }
            }
            if (chart != null) {
                Gap(6.dp)
                TradeChart(model.room?.chart.orEmpty(), chart, side, !model.busy && !changed) { isTarget, value ->
                    if (isTarget) target = priceInput(value) else stop = priceInput(value)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${model.range} ${if (tokenized) "reference" else "spot"} · Drag TP or SL",
                    Modifier.weight(1f), color = Muted, fontSize = 13.sp)
                TextButton(enabled = !model.busy, onClick = {
                    target = priceInput(setup.target)
                    stop = priceInput(setup.stop)
                }) { Text("Reset levels") }
            }
            ExitFields(target, stop, model.busy, { target = it }, { stop = it })
            if (levels == null) {
                Gap(8.dp)
                Body(when {
                    missingEntry -> "No entry is available. Refresh the market or open Phoenix."
                    side == "Long" -> "Set a positive stop below entry and a target above entry."
                    else -> "Set a positive target below entry and a stop above entry."
                }, Down)
            } else if (issue != null) {
                Gap(8.dp)
                Body(issue, Down)
            }
        }
        if (setup != null || manual && !paper) {
            Gap(16.dp)
            Choices(listOf("Order size", "Dollar risk"), mode, Modifier.fillMaxWidth()) { if (!model.busy) mode = it }
        }
        Gap(12.dp)
        Column {
            val amountTitle = when {
                byRisk -> "Risk at stop · USD"
                multiplier > 1 -> "Sizing amount · USD"
                else -> "Order size · USD"
            }
            Fields(amountTitle, amount, "0.00", {
                val input = it.replace(',', '.')
                if (!model.busy && amountInput.matches(input)) amount = input
            }, keyboard = KeyboardType.Decimal)
            Gap(10.dp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                (if (byRisk) listOf("1", "5", "10", "25") else listOf("10", "50", "100", "500")).forEach { size ->
                    Box(Modifier.weight(1f).clip(CircleShape).background(if (size == amount) Line else Panel)
                        .clickable(enabled = !model.busy) { amount = size }.padding(vertical = 11.dp),
                        contentAlignment = Alignment.Center) {
                        Text("\$$size", fontWeight = Strong, fontSize = 14.sp)
                    }
                }
            }
            Gap(12.dp)
            if (!byRisk) {
                LeverageControls(leverage, maximum, limits, paper, wallet, budget, !missingEntry && budget >= 1, model.busy) {
                    leverage = it
                }
                Gap(8.dp)
            } else Body("Dollar risk sizes the position from your stop. No multiplier applies.")
            Column(Modifier.fillMaxWidth().animateContentSize()) {
                if (byRisk && usd > 0) PairRow("Calculated order", money(usd))
                if (!byRisk && usd > 0) PairRow("Position value", money(usd))
                if (!missingEntry && validAmount(usd, paper)) {
                    PairRow("Estimated size", "${quantity(usd / requireNotNull(entry))} $symbol")
                    if (levels != null) ExposureRows(levels.estimate(usd), sizing)
                    else if (!needsLevels) ManualDownside(usd)
                } else if (amount.isNotBlank() && multiplier > 0 && !missingEntry && (!byRisk || levels != null)) {
                    val bounds = if (paper) "$1 to $1,000,000" else "$1 to $100,000"
                    Body(when {
                        byRisk && budget !in 0.01..100_000.0 -> "Enter a risk from $0.01 to $100,000."
                        byRisk -> "Calculated order must be $bounds. Adjust the risk or stop."
                        multiplier > 1 -> "Enter at least $1. Total position must be $bounds."
                        else -> "Enter $bounds."
                    }, Down)
                }
            }
            if (sizingIssue != null && sizingIssue !in listOf(CONFIG_REQUIRED, EXPOSURE_REQUIRED, OVER_COLLATERAL))
                Body(sizingIssue, Down)
            if (!paper && wallet) {
                when {
                    account != null -> CrossRows(account, side, usd.takeIf { validAmount(it, false) })
                    byRisk -> Body(if (limits.checkingAccount) "Checking cross margin." else "Current account leverage unavailable.")
                }
            }
            if (paper) {
                Gap(6.dp)
                Body(PAPER_MODEL)
                if (setup != null) Body("A sampled ${priceType.lowercase()} crossing closes the trade. Gaps can increase loss.")
            } else {
                Gap(8.dp)
                Body("Sizing changes order value. Phoenix uses cross margin. Your entire balance can be at risk.")
            }
            if (needsLevels) {
                if (!paper) Body("Stops may fill at a worse price or fail to execute.")
                Body("Estimates exclude fees and slippage.")
            }
            Source(compact = true)
            UpcomingNotice(model, symbol)
            when {
                source != null && (changed || !model.fresh) -> {
                    Body("Waiting for fresh prices or source confirmation. Return to Copy Trade to refresh.", Down)
                    TextButton(onClick = { model.home(Tab.CopyTrade) }, enabled = !model.busy) { Text("Back to Copy Trade") }
                }
                !model.fresh -> Body("Refresh the market before previewing a trade.")
                changed -> Body("This signal or its levels changed. Review the latest setup.", PaperWhite)
            }
            Gap(12.dp)
            if (paper || wallet) {
                Action(if (paper) "Review paper trade" else "Preview Phoenix order", Modifier.fillMaxWidth(),
                    enabled = !model.busy && valid && model.fresh && !changed && issue == null && sizingIssue == null, loading = model.busy) {
                    model.signedIn {
                        if (source != null && (!model.fresh || !source.canCopy(model.room, System.currentTimeMillis()))) {
                            model.notice(COPY_CHANGED)
                            return@signedIn
                        }
                        val ticket = Ticket(symbol, side, usd, paper, setup, levels, budget.takeIf { byRisk }, source,
                            sizing, manualLive = !paper && manual)
                        if (paper) review = PaperReview(ticket, SystemClock.elapsedRealtime())
                        else model.preview(ticket, monitor) { live = it }
                    }
                }
            } else Action("Connect wallet", Modifier.fillMaxWidth(), icon = IconArt.Wallet, enabled = !model.busy) {
                if (model.user != null) model.home(Tab.Profile) else model.login(host)
            }
        }
        if (canUsePhoenix) {
            Gap(20.dp)
            Rule()
            LinkRow("Open Phoenix", "Registration, margin, live orders and cancellations.", IconArt.UpRight) {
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
