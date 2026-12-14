package app.trigger.seeker

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

@Composable
internal fun ColumnScope.TechnicalReadout(values: Indicators?) {
    Gap(20.dp)
    Heading("Technical indicators", 21)
    Gap(6.dp)
    if (values == null) Body("Not enough hourly samples for an indicator readout.")
    else {
        Label("CoinGecko · Hourly samples")
        Gap(6.dp)
        PairRow("RSI 14", values.rsi?.let { String.format(Locale.US, "%.1f", it) } ?: "N/A")
        PairRow("EMA 9", values.ema9?.let(::exactUsd) ?: "N/A")
        PairRow("EMA 21", values.ema21?.let(::exactUsd) ?: "N/A")
        PairRow("Support", values.support?.let(::exactUsd) ?: "N/A")
        PairRow("Resistance", values.resistance?.let(::exactUsd) ?: "N/A")
        PairRow("Volatility", percent(values.volatility, 2))
        PairRow("Relative volume", values.volumeRatio?.let { String.format(Locale.US, "%.2f×", it) } ?: "N/A")
        Gap(4.dp)
        Body("Relative volume compares rolling 24-hour USD volume with its recent average. Each sample covers a full day.")
    }
    Gap(18.dp)
    Rule()
}

@Composable
internal fun ColumnScope.SignalTraders(model: TriggerModel, setup: Setup) {
    val room = model.room ?: return
    val now = positionTime(room.positions)
    val participants = room.linked(setup, now)
    val choices = room.linkable(setup, model.user, now)
    var selected by remember(setup.signalId) { mutableStateOf<Position?>(null) }
    var expanded by rememberSaveable(setup.signalId) { mutableStateOf(false) }
    Gap(18.dp)
    Heading("Traders in this signal", 21)
    Gap(9.dp)
    ParticipantCount(participants.countTraders())
    Gap(6.dp)
    Body("Counts unique traders with open positions. Phoenix verifies the position. The trader declares the link.")
    if (participants.isNotEmpty()) Gap(10.dp)
    participants.take(if (expanded) participants.size else 3).forEach { position ->
        Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Author(model, position.author, "${position.modeName()} · ${position.side}", Modifier.weight(1f))
            TextButton(onClick = { model.open(Page.Details(position)) }) { Text("Position") }
        }
    }
    if (participants.size > 3) TextButton(onClick = { expanded = !expanded }) {
        Text(if (expanded) "Show fewer" else "View all positions")
    }
    if (model.user?.wallet == true && model.current(setup)) {
        Gap(12.dp)
        if (choices.isEmpty()) {
            Body("You can link a shared Phoenix ${setup.side.lowercase()} opened since ${timeLabel(setup.started)}.")
            Gap(12.dp)
        } else choices.forEach { p ->
            LinkRow("Link Phoenix ${p.side.lowercase()}", "${quantity(p.size)} ${p.symbol} · ${timeLabel(p.opened)}", IconArt.Plus) {
                if (!model.busy) selected = p
            }
        }
        SyncAction(model, model.symbol, stay = true)
    } else if (model.user?.wallet != true) {
        LinkRow("Connect a wallet", "Share a verified Phoenix position under your handle.", IconArt.Wallet) {
            if (model.user == null) model.authPrompt = true else model.home(Tab.Profile)
        }
    }
    Gap(16.dp)
    Rule()
    selected?.let { p ->
        Confirm("Link this position?",
            "Trigger will recheck your ${quantity(p.size)} ${p.symbol} ${p.side.lowercase()} on Phoenix. Your public profile will permanently link it to the ${setup.name} signal from ${timeLabel(setup.started)}. This does not place an order.",
            "Confirm link", { selected = null }) {
            selected = null
            model.link(setup, p)
        }
    }
}

@Composable
internal fun ColumnScope.SignalHistory(signals: List<Signal>) {
    var showAll by rememberSaveable { mutableStateOf(false) }
    Gap(20.dp)
    Heading("Signal history", 21)
    Gap(6.dp)
    if (signals.isEmpty()) {
        Body("No recorded signals for this strategy yet.")
        return
    }
    Body("Original plans observed by Trigger. These outcomes use spot samples and do not represent executed trades.")
    Gap(10.dp)
    signals.take(if (showAll) signals.size else 3).forEach { signal ->
        var expanded by rememberSaveable(signal.id) { mutableStateOf(false) }
        LinkRow("${signal.side} · ${signal.status}",
            "${timeLabel(signal.started)} · ${exactUsd(signal.entry)}" + (signal.exit?.let { " → ${exactUsd(it)}" } ?: ""),
            if (expanded) IconArt.Down else IconArt.Next) { expanded = !expanded }
        AnimatedVisibility(expanded) {
            Column {
                if (signal.ta.isNotBlank()) Body(signal.ta)
                PairRow("Original TP", exactUsd(signal.target), Up)
                PairRow("Original SL", exactUsd(signal.stop), Down)
                if (signal.ended > 0) PairRow("Ended", timeLabel(signal.ended))
                else PairRow("Expires", timeLabel(signal.expires))
            }
        }
        Rule()
    }
    if (signals.size > 3) TextButton(onClick = { showAll = !showAll }) {
        Text(if (showAll) "Show fewer" else "Show all ${signals.size} signals")
    }
}

@Composable
internal fun SharedRecord(record: Reputation) {
    Column(Modifier.fillMaxWidth().background(Panel, RoundedCornerShape(18.dp)).padding(15.dp)) {
        Heading("Shared track record", 19)
        Gap(5.dp)
        Body("Net P&L covers closed public positions on Trigger.")
        Gap(14.dp)
        Record("Phoenix · Live", record.phoenix)
        Gap(12.dp)
        Rule()
        Gap(12.dp)
        Record("Paper · Simulated", record.paper)
        Gap(12.dp)
        Rule()
        Gap(12.dp)
        Label("Linked theses")
        val open = record.openTheses?.let { "$it open" } ?: "Open count delayed"
        Text("${record.completedTheses} completed · $open", fontSize = 14.sp)
    }
}

@Composable
private fun ColumnScope.Record(label: String, stats: RecordStats) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), fontSize = 15.sp, fontWeight = Strong)
        val pnl = stats.netPnl?.takeIf { stats.closed > 0 }
        if (pnl != null) Text(signed(pnl, percent = false), fontWeight = Strong, color = changeColor(pnl))
    }
    Gap(4.dp)
    val wins = if (stats.wins == 1) "1 win" else "${stats.wins} wins"
    Body(if (stats.closed == 0) "${stats.open} open · No closed positions"
        else "${stats.open} open · ${stats.closed} closed · $wins (${percent(stats.winRate)})")
}
