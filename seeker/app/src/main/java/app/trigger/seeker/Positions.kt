package app.trigger.seeker

import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

fun Position.pnlText() = if (priced) signed(pnl, percent = false) else "N/A"
fun Position.pnlColor() = if (priced) changeColor(pnl) else Muted
internal fun Position.canClosePaper(viewerId: String?, selected: String, fresh: Boolean) =
    paper && open && author.id == viewerId && priced && (symbol != selected || fresh)
fun Position.modeName() = when {
    paper -> "Paper"
    isTokenized(symbol) -> "Phoenix perp"
    else -> "Phoenix"
}

internal const val PHOENIX_SYNC_MS = 180_000L
internal fun Position.recentSync(now: Long) = mode == "phoenix" && verifiedAt > 0L &&
    verifiedAt in (now - PHOENIX_SYNC_MS)..now
internal fun Position.confirmedOpen(now: Long) = open && (paper || recentSync(now))
internal fun Position.delayed(now: Long) = mode == "phoenix" && open && !recentSync(now)

internal fun Profile.currentReputation(now: Long): Reputation? {
    val record = reputation ?: return null
    val confirmed = positions.filter { it.confirmedOpen(now) }
    // The profile contains a limited post history. Its all-time thesis count
    // cannot be reconstructed if a linked share has expired since the last sync.
    return record.copy(
        phoenix = record.phoenix.copy(open = confirmed.count { !it.paper }),
        paper = record.paper.copy(open = confirmed.count { it.paper }),
        openTheses = record.openTheses.takeUnless { positions.any { it.delayed(now) } },
    )
}

// Wake only when a visible verification expires. The state must also advance
// when an offline phone stops receiving profile responses.
@Composable
internal fun positionTime(positions: List<Position>): Long {
    val now by produceState(System.currentTimeMillis(), positions) {
        while (true) {
            val current = System.currentTimeMillis()
            value = current
            val first = positions.asSequence().filter { it.open && it.recentSync(current) }
                .minOfOrNull { it.verifiedAt } ?: break
            delay(first + PHOENIX_SYNC_MS + 1 - current)
        }
    }
    return now
}

@Composable
private fun PositionBadge(p: Position, now: Long) {
    if (p.delayed(now)) Pill("Phoenix · Delayed", color = Down)
    else Pill("${p.modeName()} · ${p.status}")
}

@Composable
private fun PhoenixSyncStatus(position: Position, now: Long) {
    if (position.recentSync(now)) Body("Phoenix verified · ${timeLabel(position.verifiedAt, "HH:mm:ss")}")
    else Body("Phoenix sync is delayed. Check Phoenix for current status.", Down)
}

@Composable
fun PositionsScreen(model: TriggerModel, room: Room) {
    var filter by rememberSaveable { mutableStateOf("Open") }
    val positions = room.positions.filter { when (filter) {
        "Mine" -> it.author.id == model.user?.id
        "Closed" -> !it.open
        else -> it.open
    } }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = Pad, vertical = 12.dp)) {
        item {
            MarketTitle(model, "Positions")
            LinkRow("Phoenix account", if (model.funds?.pending == true) "Check transaction"
                else "Deposit USDC, close live positions and withdraw", IconArt.Wallet) { model.openFunds() }
            Rule()
            Spacer(Modifier.height(14.dp))
            Body(if (room.market.tokenized) "Paper trades simulate tokenized reference prices. Phoenix positions are perpetual contracts. Neither gives ownership of the underlying asset."
                else "Shared by Trigger participants. Paper trades are simulations. Phoenix positions reflect the latest sync.")
            if (!room.market.liveEnabled) Body(room.market.paperOnlyReason)
            Spacer(Modifier.height(18.dp))
            Choices(listOf("Open", "Closed", "Mine"), filter, Modifier.fillMaxWidth()) { filter = it }
            Spacer(Modifier.height(6.dp))
        }
        if (positions.isEmpty()) item {
            Empty(when (filter) {
                "Open" -> "No shared open positions"
                "Closed" -> "No closed positions"
                else -> "No positions shared"
            }, "Paper trade at the current ${quoteName(model.symbol).lowercase()} price or share a verified Phoenix position.", IconArt.Positions)
        }
        items(positions, key = { it.id }) { PositionRow(model, it) }
        item {
            Spacer(Modifier.height(20.dp))
            Action("Trade ${model.symbol}", Modifier.fillMaxWidth(), enabled = model.fresh, icon = IconArt.Trade) {
                model.open(Page.Trade(null))
            }
            if (!model.fresh) LinkRow("Refresh market", "A fresh price is required to trade.", IconArt.Refresh) { model.refresh() }
            Spacer(Modifier.height(12.dp))
            if (model.user?.wallet == true) SyncAction(model, model.symbol)
            else if (model.user != null) LinkRow("Connect a wallet", "Required to share Phoenix trades.") { model.home(Tab.Profile) }
            else LinkRow("Connect a wallet", "Required to share Phoenix trades.") { model.authPrompt = true }
            Rule()
            LinkRow("Market participants", "${room.people.size} profiles") { model.open(Page.People) }
        }
    }
}

@Composable
fun PositionRow(model: TriggerModel, position: Position, showAuthor: Boolean = true) {
    val p = position
    val now = positionTime(listOf(p))
    Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Open position details") {
        model.open(Page.Details(p))
    }.padding(vertical = 18.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            if (showAuthor) Author(model, p.author, timeLabel(p.opened), Modifier.weight(1f))
            else Label(timeLabel(p.opened), modifier = Modifier.weight(1f))
            PositionBadge(p, now)
        }
        Gap(15.dp)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Glyph(if (p.side == "Long") IconArt.UpRight else IconArt.DownRight, 19.dp, direction(p.side), 2f)
            Spacer(Modifier.width(6.dp))
            Text("${p.symbol} ${p.side}", Modifier.weight(1f), fontSize = 17.sp, fontWeight = Strong, color = direction(p.side))
            Text(p.pnlText(), fontSize = 19.sp, fontWeight = Strong, color = p.pnlColor())
            Spacer(Modifier.width(6.dp))
            Glyph(IconArt.Next, 14.dp, Muted)
        }
        Gap(6.dp)
        Text("${quantity(p.size)} ${p.symbol} · Entry ${money(p.entry)}", color = Muted, fontSize = 14.sp)
        if (p.paper && p.leverage != null && p.sizingUsd != null)
            Body("Simulated sizing · ${money(p.sizingUsd)} × ${p.leverage}")
        if (p.paper) Source(compact = true)
        if (p.mode == "phoenix" && p.open) {
            Gap(6.dp)
            PhoenixSyncStatus(p, now)
        }
    }
    Rule()
}

@Composable
fun PositionScreen(model: TriggerModel, position: Position) {
    val p = position
    val now = positionTime(listOf(p))
    val owner = p.author.id == model.user?.id
    val context = LocalContext.current
    val canClose = p.canClosePaper(model.user?.id, model.symbol, model.fresh)
    var close by rememberSaveable(p.id, canClose) { mutableStateOf(false) }
    ScrollPage {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Author(model, p.author, timeLabel(p.opened), Modifier.weight(1f))
            PositionBadge(p, now)
        }
        Gap(24.dp)
        Label("${p.symbol} ${p.side} · ${if (p.open) "Estimated" else "Realized"} P&L", color = direction(p.side))
        Heading(p.pnlText(), 42, color = p.pnlColor())
        Gap(12.dp)
        if (p.mode == "phoenix" && p.open) PhoenixSyncStatus(p, now)
        else Body(if (p.paper) "Simulated position. No funds moved." else "This closed position was imported from Phoenix.")
        if (isTokenized(p.symbol)) {
            Body(if (p.paper) "Pricing uses CoinGecko’s tokenized reference."
                else "This perpetual contract gives no ownership of the underlying asset.")
        }
        Gap(18.dp)
        Rule()
        Gap(6.dp)
        PairRow("Size", "${quantity(p.size)} ${p.symbol}")
        if (p.paper && p.leverage != null && p.sizingUsd != null) {
            PairRow("Simulated sizing", "${money(p.sizingUsd)} × ${p.leverage}")
            PairRow("Entry value", money(p.size * p.entry))
            Body("Paper trades simulate neither funding nor liquidation.")
        }
        PairRow("Entry", money(p.entry))
        PairRow(if (p.open) "Mark" else "Exit", if (p.priced) money(p.mark) else "Unavailable")
        if (p.signalId.isNotBlank()) {
            val name = p.setupId.substringAfter('-').replaceFirstChar { it.uppercase() }
            PairRow("Signal", name + if (p.custom) " · Custom exits" else "")
            if (!p.paper) Body("The trader linked this verified position to the signal.")
        }
        if (!p.open && p.closeReason.isNotBlank()) PairRow("Close reason", p.closeReason)
        if (p.paper && p.setupId.isNotBlank() && p.target != null && p.stop != null) {
            PairRow("Take profit · TP", exactUsd(p.target), Up)
            PairRow("Stop loss · SL", exactUsd(p.stop), Down)
            if (p.open) Body("The simulation closes on the first sampled crossing. Gaps can change the exit price.")
        }
        if (p.paper) Source(compact = true)
        PairRow("Opened", timeLabel(p.opened))
        if (!p.open && p.closed > 0) PairRow("Closed", timeLabel(p.closed))
        Gap(6.dp)
        Rule()
        Gap(20.dp)
        Heading("Timeline", 22)
        Gap(10.dp)
        if (p.events.isEmpty()) Body("No recorded updates yet.")
        p.events.sortedByDescending { it.time }.forEach { event ->
            Row(Modifier.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Box(Modifier.padding(top = 5.dp).size(9.dp).background(PaperWhite, CircleShape))
                Column {
                    Label(timeLabel(event.time))
                    Gap(4.dp)
                    Text(event.text, fontSize = 15.sp)
                }
            }
        }
        Gap(18.dp)
        if (p.signature.isNotBlank()) LinkRow("View transaction", shorten(p.signature), IconArt.UpRight) {
            context.browse("https://explorer.solana.com/tx/" + segment(p.signature))
        }
        if (owner && p.paper && p.open) {
            Action(if (canClose) "Close paper position" else "Waiting for fresh prices",
                Modifier.fillMaxWidth(), enabled = canClose && !model.busy) { close = true }
        }
        if (owner && !p.paper) {
            Action("Manage live positions", Modifier.fillMaxWidth(), icon = IconArt.Wallet) { model.openFunds() }
            LinkRow("View orders on Phoenix", art = IconArt.UpRight) { context.browse(phoenixUrl(p.symbol)) }
            Gap(12.dp)
            SyncAction(model, p.symbol)
        }
        if (owner && p.confirmedOpen(now) && p.symbol == model.symbol) {
            LinkRow("Write a thesis", "Select ${p.side} to attach this position.", IconArt.Write) { model.open(Page.Write) }
        }
    }
    if (close && canClose) Confirm("Close paper trade?",
        "The server will close this simulated ${p.symbol} position at the next available ${quoteName(p.symbol).lowercase()} price. The result remains public.",
        "Close trade", { close = false }) {
        close = false
        model.closePaper(p)
    }
}

@Composable
fun SyncAction(model: TriggerModel, symbol: String, stay: Boolean = false) {
    var consent by rememberSaveable { mutableStateOf(false) }
    Action("Sync Phoenix positions", Modifier.fillMaxWidth(), bright = false,
        icon = IconArt.Refresh, enabled = !model.busy, loading = model.busy) { consent = true }
    if (consent) Confirm("Share $symbol positions?",
        "Trigger will import this wallet’s open Phoenix $symbol positions and refresh previously shared ones. Details and future changes will be public under your handle.",
        "Sync and share", { consent = false }) {
        consent = false
        model.sync(symbol, stay)
    }
}
