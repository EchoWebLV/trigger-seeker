package app.trigger.seeker

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

@Composable
internal fun CopyTradeScreen(model: TriggerModel) {
    val venues = copyVenuesFor(model.symbol)
    var venue by rememberSaveable(model.symbol) { mutableStateOf("All") }
    val feed = model.copies?.takeIf { it.symbol == model.symbol }
    val error = model.copyError
    val now by produceState(System.currentTimeMillis()) {
        while (true) {
            delay(1_000)
            value = System.currentTimeMillis()
        }
    }
    val rows = feed?.visible(venue, now).orEmpty()
    val room = model.room?.takeIf { it.market.symbol == model.symbol }
    val quote = room?.market
    val unavailable = feed?.unavailable.orEmpty().filter { it in venues }
    val tokenized = isTokenized(model.symbol)
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = Pad, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        item {
            Column {
                MarketTitle(model, "Copy Trade")
                Gap(8.dp)
                Body(if (tokenized) "Follow a perpetual position for exit alerts or copy its direction once. You receive no ownership of the underlying asset."
                    else "Follow a position for exit alerts or copy its direction once with your own size.")
                Gap(14.dp)
                if (venues.size == 1) {
                    Label("Phoenix only · No matching Hyperliquid market")
                    Gap(8.dp)
                }
                Choices(listOf("All") + venues, venue, Modifier.fillMaxWidth()) { venue = it }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val name = quoteName(model.symbol)
                    Label(if (quote != null && model.fresh) "${model.symbol} $name   ${indicativeUsd(quote.price)}"
                        else "${model.symbol} · $name unavailable", Modifier.weight(1f))
                    when {
                        model.loadingCopies -> CircularProgressIndicator(Modifier.padding(12.dp).size(20.dp),
                            color = PaperWhite, strokeWidth = 2.dp)
                        else -> TappableIcon(IconArt.Refresh, "Refresh Copy Trade", Muted) { model.refresh() }
                    }
                }
                if (error != null) Body(error, Down)
                else if (model.failure != null || room != null && !model.fresh)
                    Body("Waiting for a fresh quote. Copying is paused.", Down)
                if (quote != null && !quote.liveEnabled) Body(quote.paperOnlyReason)
                if (unavailable.isNotEmpty())
                    Body("${unavailable.joinToString(" and ")} data delayed. Check again shortly.")
                if (rows.isNotEmpty()) Label("${rows.size} tracked · ${timeLabel(requireNotNull(feed).updated, "HH:mm:ss")}")
            }
        }
        if (rows.isEmpty()) item {
            when {
                model.loadingCopies -> Empty("Checking open positions", "Reading public positions for ${model.symbol}.", IconArt.Copy)
                error != null || venue in unavailable || unavailable.size == venues.size ->
                    Empty("Feed unavailable", if (venues.size == 1) "Refresh the market to retry Phoenix."
                        else "Try another venue or refresh the market.", IconArt.Clock) {
                        Action("Try again") { model.refresh() }
                    }
                else -> Empty("No current positions", "No tracked ${model.symbol} positions match this view. Try another market.",
                    IconArt.Copy) { Action("Choose market") { model.open(Page.Markets) } }
            }
        }
        items(rows, key = { it.id }) { source ->
            CopyCard(model, source, now, room)
        }
        item {
            Column {
                Body("Coverage is partial. A public position may be hedged elsewhere." +
                    (if ("Hyperliquid" in venues) " Hyperliquid is read-only." else "") +
                    (if (quote?.liveEnabled == true) " Live orders use Phoenix." else ""))
                Source()
            }
        }
    }
}

@Composable
private fun CopyCard(model: TriggerModel, source: CopySource, now: Long, room: Room?) {
    val tracked = source.following
    val delayed = !source.recent(now) || model.copyError != null || source.venue in model.copies?.unavailable.orEmpty()
    val canCopy = !model.busy && !delayed && model.fresh && source.canCopy(room, now)
    val color = direction(source.side)
    var expanded by rememberSaveable(source.id) { mutableStateOf(false) }
    val trader = User(source.authorId.ifBlank { source.wallet }, source.authorName, source.wallet)
    val shape = RoundedCornerShape(20.dp)
    Column(Modifier.fillMaxWidth().border(1.dp, Line, shape).padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Avatar(trader, 34.dp)
            Column(Modifier.weight(1f)) {
                Text(source.venue, fontWeight = Strong, fontSize = 15.sp)
                Text(shorten(source.wallet), color = Muted, fontSize = 12.sp, fontFamily = Mono)
            }
            Pill(if (delayed) "Delayed" else source.side, color = if (delayed) Down else color)
        }
        Gap(15.dp)
        Label("${source.symbol} ${source.side} · Perpetual value")
        Gap(3.dp)
        Heading(compact(source.usd), 28, color = color)
        Gap(6.dp)
        PairRow("Average entry", indicativeUsd(source.entry))
        if (room != null && model.fresh && room.market.price.isFinite() && room.market.price > 0) {
            val gap = (room.market.price / source.entry - 1) * 100
            PairRow(if (room.market.tokenized) "Reference vs. average" else "Spot vs. average", signed(gap), changeColor(gap))
        }
        if (source.change.isNotBlank()) {
            Gap(4.dp)
            Body(source.change, PaperWhite)
        }
        Gap(9.dp)
        Rule()
        Gap(12.dp)
        Label("Market context · CoinGecko")
        Gap(5.dp)
        Body(source.context.ifBlank { "Market context unavailable." }, PaperWhite)
        if (source.thesis.isNotBlank()) {
            Gap(12.dp)
            Label(if (source.authorName.isBlank()) "Trader’s thesis" else "Thesis · @${source.authorName}")
            Gap(4.dp)
            Body(source.thesis)
        }
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { expanded = !expanded }.padding(vertical = 13.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(if (expanded) "Hide details" else "Source details", color = Muted,
                fontSize = 13.sp, fontWeight = Strong, modifier = Modifier.weight(1f))
            Glyph(if (expanded) IconArt.Close else IconArt.Down, 15.dp, Muted)
        }
        if (expanded) {
            SelectionContainer { Text(source.wallet, fontFamily = Mono, fontSize = 13.sp, lineHeight = 18.sp) }
            Gap(8.dp)
            if (source.opened > 0) PairRow("Opened", timeLabel(source.opened))
            PairRow("Observed", timeLabel(source.observed, "MMM d, HH:mm:ss"))
            if (source.thesis.isBlank()) Body("No trader thesis shared. Market context describes price and volume only.")
            if (source.authorId.isNotBlank() && source.authorName.isNotBlank()) {
                TextButton(onClick = { model.open(Page.Trader(trader)) }) {
                    Text("View @${source.authorName}", maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            Source(compact = true)
            Gap(8.dp)
        }
        if (delayed) {
            Body("Status unconfirmed. This position cannot be copied.", Down)
            Gap(8.dp)
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Action(if (tracked) "Unfollow" else "Follow exit", Modifier.weight(1f), bright = false,
                enabled = !model.busy && (tracked || canCopy)) { model.watchCopy(source) }
            Action(if (room?.market?.liveEnabled == true) "Copy on Phoenix" else "Paper copy",
                Modifier.weight(1f), enabled = canCopy) { model.openCopy(source) }
        }
        if (tracked) {
            Gap(10.dp)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Glyph(IconArt.Bell, 14.dp, Muted)
                Text("Following this exit", color = Muted, fontSize = 13.sp)
            }
        }
    }
}

@Composable
internal fun ColumnScope.CopySummary(source: CopySource, market: Market?) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Heading("${source.symbol} · Copy once", 22, Modifier.weight(1f))
        Pill(source.side, color = direction(source.side))
    }
    Gap(10.dp)
    PairRow(source.venue, shorten(source.wallet))
    PairRow("Perpetual average entry", indicativeUsd(source.entry))
    PairRow(quoteName(source.symbol), market?.price?.takeIf { it > 0 && it.isFinite() }?.let(::indicativeUsd) ?: "Unavailable")
    Gap(8.dp)
}
