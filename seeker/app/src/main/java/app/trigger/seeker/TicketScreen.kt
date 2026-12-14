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
fun TradeScreen(model: TriggerModel, setup: Setup?, source: CopySource? = null) {
    val context = LocalContext.current
    val host = LocalActivity.current as ComponentActivity
    val quote = model.room?.market
    val symbol = model.symbol
    val tokenized = isTokenized(symbol)
    val priceType = quoteName(symbol)
    val canUsePhoenix = quote?.liveEnabled == true && quote.symbol == symbol && model.fresh
    var venue by remember { mutableStateOf("Paper") }
    val paper = venue == "Paper"
    var side by remember { mutableStateOf(source?.side ?: setup?.side ?: "Long") }
    var limit by remember(venue) { mutableStateOf(if (source != null && !paper) {
        source.passiveInput(quote)
    } else "") }
    var mode by remember { mutableStateOf("Order size") }
    val byRisk = mode == "Dollar risk"
    var amount by remember(venue, mode) { mutableStateOf(if (paper && (setup != null || source != null) && !byRisk) "100" else "") }
    var stop by remember { mutableStateOf(setup?.stop?.let(::priceInput).orEmpty()) }
    var target by remember { mutableStateOf(setup?.target?.let(::priceInput).orEmpty()) }
    var review by remember { mutableStateOf<PaperReview?>(null) }
    var live by remember { mutableStateOf<Pair<Ticket, Order>?>(null) }
    val spot = remember(setup) { quote?.price?.takeIf {
        setup != null && kotlin.math.abs(it / setup.entry - 1) < 1e-6
    } ?: setup?.entry }
    val entry = when {
        paper -> spot ?: quote?.price
        source != null -> limit.toDoubleOrNull()
        else -> setup?.limit
    }
    val missingEntry = entry == null || !entry.isFinite() || entry <= 0
    val needsLevels = setup != null || source != null && !paper
    val levels = if (needsLevels && !missingEntry) Levels(requireNotNull(entry),
        stop.toDoubleOrNull() ?: 0.0, target.toDoubleOrNull() ?: 0.0).takeIf { it.valid(side) } else null
    val budget = amount.toDoubleOrNull() ?: 0.0
    val usd = if (byRisk) levels?.riskSize(budget) ?: 0.0 else budget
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
    val preview = live
    if (preview != null && needsLevels) {
        ReviewOrder(model, preview.second, preview.first.riskUsd, changed, source, cancel = { live = null }) {
            live = null
            amount = ""
            model.submit(host, preview.second, preview.first)
        }
        return
    }
    ScrollPage {
        if (canUsePhoenix) {
            Choices(listOf("Paper", "Phoenix"), venue, Modifier.fillMaxWidth()) {
                if (!model.busy) venue = it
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
        if (source != null) {
            CopySummary(source, quote)
            Body(if (paper) "One public simulation at the latest ${priceType.lowercase()} price. Close it manually. No funds move."
                else "One Phoenix order. Set your own limit and exits. Changes by the source trader never adjust your order.")
            if (!paper) {
                Gap(12.dp)
                PairRow("Phoenix mark", quote?.mark?.takeIf { it > 0 }?.let(::indicativeUsd) ?: "Unavailable")
                Gap(8.dp)
                Fields("Your limit · USD", limit, "Passive entry", {
                    val input = it.replace(',', '.')
                    if (!model.busy && levelInput.matches(input)) limit = input
                }, keyboard = KeyboardType.Decimal)
                TextButton(onClick = { limit = source.passiveInput(quote) }, enabled = !model.busy && model.fresh) {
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
        } else if (setup == null) {
            Heading(if (paper) "Paper trade" else "Phoenix perpetual", 28)
            Gap(10.dp)
            Body(if (paper) "Your simulated position and result will be public. No funds move."
                else "Choose a setup for a limit order or open Phoenix to manage your account and trade directly.")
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
            Gap(16.dp)
            Choices(listOf("Order size", "Dollar risk"), mode, Modifier.fillMaxWidth()) { if (!model.busy) mode = it }
        }
        Gap(12.dp)
        if (paper || setup != null || source != null) {
            if (setup == null && source == null) {
                Choices(listOf("Long", "Short"), side, Modifier.fillMaxWidth()) { if (!model.busy) side = it }
                Gap(12.dp)
                PairRow(priceType, quote?.price?.let(::indicativeUsd) ?: "Unavailable")
            }
            Fields(if (byRisk) "Risk at stop · USD" else "Order size · USD", amount, "0.00", {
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
            Column(Modifier.fillMaxWidth().animateContentSize()) {
                if (byRisk && usd > 0) PairRow("Calculated order", money(usd))
                if (valid) {
                    PairRow("Estimated size", "${quantity(usd / requireNotNull(entry))} $symbol")
                    if (levels != null) ExposureRows(levels.estimate(usd))
                } else if (amount.isNotBlank() && (setup == null || levels != null)) {
                    val bounds = if (paper) "$1 to $1,000,000" else "$1 to $100,000"
                    Body(when {
                        byRisk && budget !in 0.01..100_000.0 -> "Enter a risk from $0.01 to $100,000."
                        byRisk -> "Calculated order must be $bounds. Adjust the risk or stop."
                        else -> "Enter $bounds."
                    }, Down)
                }
            }
            if (setup != null) {
                Gap(6.dp)
                Body(if (paper) "Public simulation. A sampled ${priceType.lowercase()} crossing closes the trade. Gaps can increase loss."
                    else "Cross margin with conditional exits. Your wallet must approve. Fills can differ or fail.")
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
                    enabled = !model.busy && valid && model.fresh && !changed && issue == null, loading = model.busy) {
                    model.signedIn {
                        if (source != null && (!model.fresh || !source.canCopy(model.room, System.currentTimeMillis()))) {
                            model.notice(COPY_CHANGED)
                            return@signedIn
                        }
                        val ticket = Ticket(symbol, side, usd, paper, setup, levels, budget.takeIf { byRisk }, source)
                        if (paper) review = PaperReview(ticket, SystemClock.elapsedRealtime())
                        else model.preview(ticket) { live = ticket to it }
                    }
                }
            } else Action("Connect wallet", Modifier.fillMaxWidth(), icon = IconArt.Wallet, enabled = !model.busy) {
                if (model.user != null) model.home(Tab.Profile) else model.login(host)
            }
        } else {
            model.room?.strategies?.filter { it.triggered }?.forEach { s ->
                Rule()
                LinkRow(s.name, "${s.side} · ${money(s.entry)}") { model.open(Page.Strategy(s)) }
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
        val submit = {
            review = null
            when {
                !model.fresh -> model.notice("Price unavailable. Refresh before trading.")
                ticket.source != null && (!ticket.source.canCopy(model.room, System.currentTimeMillis()) ||
                    (model.page as? Page.Trade)?.source != ticket.source) -> model.notice(COPY_CHANGED)
                ticket.symbol != model.symbol || (ticket.original != null && !model.current(ticket.original)) ||
                    SystemClock.elapsedRealtime() - confirmation.openedAt > 60_000L ->
                    model.notice("Review expired. Check the latest setup and try again.")
                else -> model.write("paper", *ticket.fields()) {
                    amount = ""
                    model.home(Tab.Positions)
                    model.notice("Paper position opened")
                }
            }
        }
        val plan = ticket.levels
        if (ticket.source != null) AlertDialog(
            onDismissRequest = cancel,
            title = { Heading("Open paper ${ticket.side.lowercase()}?", 22) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    CopySummary(ticket.source, quote)
                    PairRow("Your order", money(ticket.usd))
                    UpcomingNotice(model, ticket.symbol)
                    Gap(8.dp)
                    Body(if (changed || !model.fresh) COPY_CHANGED
                        else "Public simulation at the latest ${priceType.lowercase()} price. You must close it yourself. Following a trader never changes your order.")
                }
            },
            confirmButton = { TextButton(onClick = submit, enabled = model.fresh && !changed && !model.busy) {
                Text("Open paper trade")
            } },
            dismissButton = { TextButton(onClick = cancel) { Text("Cancel", color = Muted) } },
        )
        else if (plan == null && quote != null) AlertDialog(
            onDismissRequest = cancel,
            title = { Heading("Open paper ${ticket.side.lowercase()}?", 22) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Body("${money(ticket.usd)} of $symbol at the latest ${priceType.lowercase()} quote. Estimated ${quantity(ticket.usd / quote.price)} $symbol at ${money(quote.price)}. No automatic exits. This simulation will be public.")
                    UpcomingNotice(model, ticket.symbol)
                }
            },
            confirmButton = { TextButton(onClick = submit) { Text("Open paper trade") } },
            dismissButton = { TextButton(onClick = cancel) { Text("Cancel", color = Muted) } },
        )
        else if (plan != null) AlertDialog(
            onDismissRequest = cancel,
            title = { Heading("Open paper ${ticket.side.lowercase()}?", 22) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    PairRow("$symbol · ${ticket.side}", money(ticket.usd), direction(ticket.side))
                    PairRow("Entry estimate", indicativeUsd(plan.entry))
                    PairRow("Take profit", exactUsd(plan.target), Up)
                    PairRow("Stop loss", exactUsd(plan.stop), Down)
                    Rule()
                    ticket.riskUsd?.let { PairRow("Risk budget", money(it)) }
                    ExposureRows(plan.estimate(ticket.usd))
                    UpcomingNotice(model, ticket.symbol)
                    Gap(8.dp)
                    Body(if (changed || !model.fresh) "Setup changed. Return to the market for fresh levels."
                        else "Public simulation at the CoinGecko ${priceType.lowercase()} price. Sampled exits may differ. Estimates exclude fees and slippage. No funds move.")
                }
            },
            confirmButton = { TextButton(onClick = submit, enabled = model.fresh && !changed && !model.busy) {
                Text("Open paper trade")
            } },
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
internal fun ExposureRows(exposure: Exposure) {
    PairRow("Est. gain at target", signed(exposure.gain.toDouble(), percent = false), Up)
    PairRow("Est. loss at stop", signed(-exposure.loss.toDouble(), percent = false), Down)
}
