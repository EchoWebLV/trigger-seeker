package app.trigger.seeker

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun StoryTools(reader: NewsReader, busy: Boolean) {
    val ai = reader.section == NewsSection.AI
    val saved = reader.section == NewsSection.Saved
    Column(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 12.dp)) {
        Heading(when {
            saved -> "Saved stories"
            ai -> "CoinGecko AI"
            else -> "Latest headlines"
        }, 24)
        if (ai) {
            Gap(4.dp)
            Body("AI summaries can miss context. Check the source before relying on them.")
        }
        Gap(12.dp)
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (saved) {
                Text("On this device", Modifier.align(Alignment.CenterVertically), fontSize = 13.sp, color = Muted)
            } else Row(Modifier.background(Panel, CircleShape).padding(4.dp)) {
                listOf("All stories", "Trade-ready").forEachIndexed { index, text ->
                    val ready = index == 1
                    val selected = ready == reader.readyOnly
                    Box(Modifier.clip(CircleShape).background(if (selected) PaperWhite else Panel)
                        .selectable(selected, enabled = !busy, role = Role.Tab) { reader.readyOnly = ready }
                        .heightIn(min = 38.dp).padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                        Text(text, fontSize = 13.sp, color = if (selected) CanvasBlack else Muted, fontWeight = Strong)
                    }
                }
            }
            Box {
                var expanded by remember { mutableStateOf(false) }
                Row(Modifier.heightIn(min = 46.dp).clip(CircleShape).border(1.dp, Line, CircleShape)
                    .clickable(!busy, role = Role.Button, onClickLabel = "Choose order size") { expanded = true }
                    .padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text("Order size", color = Muted, fontSize = 13.sp)
                    Text("\$${reader.orderSize}", fontSize = 13.sp, fontWeight = Strong)
                    Glyph(IconArt.Down, 14.dp, Muted)
                }
                DropdownMenu(expanded, onDismissRequest = { expanded = false }, containerColor = Panel) {
                    newsSizes.forEach { size ->
                        DropdownMenuItem(text = { Text("\$$size") }, onClick = {
                            reader.orderSize = size
                            expanded = false
                        }, trailingIcon = { if (size == reader.orderSize) Glyph(IconArt.Check, 16.dp) })
                    }
                }
            }
        }
    }
}

@Composable
internal fun HeadlineCard(model: TriggerModel, card: NewsCard, now: Long) {
    val generation = model.screenGeneration
    val saved = model.bookmarks.any { it.id == card.story.id }
    val shape = RoundedCornerShape(21.dp)
    Column(Modifier.fillMaxWidth().padding(bottom = 16.dp).clip(shape).background(Panel)
        .border(.85.dp, Line, shape).padding(start = 15.dp, end = 15.dp, top = 9.dp, bottom = 15.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { AssetPicker(model, card) }
            card.read?.let { ToneBadge(it.tone) }
            TappableIcon(if (saved) IconArt.Check else IconArt.Bookmark,
                if (saved) "Remove from Saved" else "Save story", if (saved) PaperWhite else Muted) {
                model.bookmark(card.story, generation)
            }
        }
        Gap(6.dp)
        Article(card.story, card.cached, now)
        card.read?.let { read ->
            Gap(9.dp)
            Text("Trigger’s rule-based read · ${read.why}", color = Muted, fontSize = 14.sp, lineHeight = 20.sp)
        }
        val symbol = card.symbol ?: return@Column
        Gap(14.dp)
        val setup = card.opportunity?.setup
        val market = card.market
        if (market != null) {
            PricePanel(model, market, setup)
            Gap(12.dp)
        }
        key(card.actionKey(generation)) {
            if (setup != null) {
                val live = market?.canReviewPhoenix(setup, now) == true
                if (live) {
                    Action("Phoenix ${setup.side.lowercase()} · \$${card.usd}", Modifier.fillMaxWidth(),
                        enabled = !model.busy, icon = IconArt.Trade) {
                        model.reviewNews(card, generation, details = false)
                    }
                    Gap(12.dp)
                }
                Text("Public paper position · 1x · $symbol ${setup.name}", fontSize = 13.sp, color = Muted)
                val estimate = Levels(market?.price ?: setup.entry, setup.stop, setup.target).estimate(card.usd.toDouble())
                Text("Est. stop ${signed(-estimate.loss.toDouble(), false)} · Target ${signed(estimate.gain.toDouble(), false)}",
                    fontSize = 13.sp, color = PaperWhite)
                Gap(8.dp)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Action("Paper ${setup.side.lowercase()} · \$${card.usd}", Modifier.weight(1f),
                        enabled = !model.busy, bright = false, icon = IconArt.Bolt) { model.paperNews(card, generation) }
                    Action("Setup", Modifier.border(1.dp, Line, CircleShape), bright = false,
                        enabled = !model.busy, icon = IconArt.UpRight) { model.reviewNews(card, generation) }
                }
                if (!live) {
                    Gap(8.dp)
                    Action("Review paper size and leverage", Modifier.fillMaxWidth(), enabled = !model.busy) {
                        model.reviewNews(card, generation, details = false)
                    }
                }
            } else {
                card.reason?.let { Text(it, color = Muted, fontSize = 13.sp, lineHeight = 18.sp) }
                Gap(9.dp)
                val watching = card.watchId in model.room?.watching.orEmpty()
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Action(if (watching) "Watching Breakout" else "Watch Breakout",
                        Modifier.weight(1f).border(1.dp, Line, CircleShape), bright = false,
                        enabled = !model.busy && !watching, icon = if (watching) IconArt.Check else IconArt.Bell) {
                        model.watchNews(card, generation)
                    }
                    if (market == null) Action("Chart", enabled = !model.busy, icon = IconArt.Market) {
                        model.chooseMarket(symbol)
                    }
                }
            }
        }
    }
}

@Composable
private fun AssetPicker(model: TriggerModel, card: NewsCard) {
    val symbol = card.symbol
    if (symbol == null) {
        Label("Market news")
        return
    }
    val choices = card.story.newsMarkets
    val canChoose = !card.readyOnly && card.scope == null && choices.size > 1
    var expanded by remember { mutableStateOf(false) }
    Row(Modifier.heightIn(min = 44.dp).then(if (canChoose) Modifier.clickable(!model.busy,
        role = Role.Button, onClickLabel = "Choose story market") { expanded = true } else Modifier),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        AssetMark(symbol, 28.dp)
        Text(symbol, fontWeight = Strong, fontSize = 17.sp, letterSpacing = (-.3).sp)
        if (canChoose) Glyph(IconArt.Down, 17.dp, Muted)
        else card.market?.let {
            Text(it.name, Modifier.weight(1f).padding(end = 4.dp), fontSize = 12.sp, color = Muted,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
    DropdownMenu(expanded, onDismissRequest = { expanded = false }, containerColor = Panel) {
        choices.forEach { choice ->
            DropdownMenuItem(text = { Text(choice) }, onClick = {
                model.news.assets[card.story.id] = choice
                expanded = false
            }, leadingIcon = { AssetMark(choice, 23.dp) },
                trailingIcon = { if (choice == symbol) Glyph(IconArt.Check, 16.dp) })
        }
    }
}

@Composable
private fun ToneBadge(tone: NewsTone) {
    val color = tone.side?.let(::direction) ?: Muted
    Row(Modifier.background(color.copy(alpha = .09f), RoundedCornerShape(9.dp))
        .padding(horizontal = 9.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        if (tone != NewsTone.Mixed) Glyph(if (tone == NewsTone.Bullish) IconArt.UpRight else IconArt.DownRight,
            size = 14.dp, color = color)
        Text(tone.name, color = color, fontSize = 12.sp, fontWeight = Strong)
    }
}

@Composable
private fun Article(story: Story, cached: Boolean, now: Long) {
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Open source") {
        context.browse(story.url)
    }) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (story.kind == StoryKind.Insight) Pill("AI summary")
            Text(story.source, Modifier.weight(1f), fontSize = 13.sp, color = Muted,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(articleAge(story.at, now), fontSize = 12.sp, color = Muted)
            Glyph(IconArt.UpRight, 15.dp, Muted)
        }
        Gap(7.dp)
        Heading(story.title, 20)
        if (story.detail.isNotBlank()) {
            Gap(6.dp)
            Body(story.detail)
        }
        if (story.labels.isNotEmpty() || cached) {
            Gap(7.dp)
            Text(listOfNotNull("Cached".takeIf { cached },
                story.labels.takeIf { it.isNotEmpty() }?.joinToString(" · ", prefix = "Topics · ")
            ).joinToString("   "), color = Muted, fontSize = 12.sp)
        }
    }
}

@Composable
private fun PricePanel(model: TriggerModel, market: Market, setup: Setup?) {
    val shape = RoundedCornerShape(15.dp)
    val color = changeColor(market.change)
    Column(Modifier.fillMaxWidth().clip(shape).background(CanvasBlack).border(.75.dp, Line, shape)
        .clickable(!model.busy, role = Role.Button, onClickLabel = "Open ${market.symbol} chart") {
            model.chooseMarket(market.symbol)
        }.padding(horizontal = 12.dp, vertical = 13.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            Column(Modifier.weight(1f)) {
                BasicText(money(market.price), style = TextStyle(color = PaperWhite, fontWeight = Strong,
                    letterSpacing = (-.55).sp, fontFeatureSettings = "tnum"),
                    autoSize = TextAutoSize.StepBased(13.sp, 24.sp, .5.sp), maxLines = 1)
                if (market.change.isFinite()) {
                    Gap(4.dp)
                    Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        Text(signed(market.change), color = color, fontSize = 13.sp, fontWeight = Strong)
                        Text("24h", color = Muted, fontSize = 13.sp)
                    }
                }
            }
            if (market.spark.size > 1)
                MiniChart(market.spark.takeLast(24), color, Modifier.weight(.86f).height(42.dp), highlight = true)
            Glyph(IconArt.Next, 14.dp, Muted)
        }
        if (setup != null) {
            Gap(12.dp)
            Rule()
            Gap(11.dp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                Level("Entry", setup.entry, PaperWhite)
                Level("Take profit", setup.target, Up)
                Level("Stop loss", setup.stop, Down)
            }
        }
    }
}
