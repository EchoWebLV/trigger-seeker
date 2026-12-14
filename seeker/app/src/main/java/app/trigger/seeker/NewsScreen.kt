package app.trigger.seeker

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay

internal val EventAmber = androidx.compose.ui.graphics.Color(0xFFFFBD66)

// Run only while a reader is on screen. Recheck at UTC midnight even if the
// minute poll would otherwise leave yesterday's date showing after rollover.
@Composable
internal fun NewsChannel.observeTime(quotes: Map<String, Market> = emptyMap()): Long {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val snapshot = feed
    var now by remember(this, snapshot, quotes) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(this, lifecycle, snapshot, quotes) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                refresh()
                now = System.currentTimeMillis()
                delay(newsTickDelay(now, snapshot?.updated ?: 0L, quotes.values, snapshot?.events.orEmpty()))
            }
        }
    }
    return now
}

@Composable
internal fun NewsScreen(model: TriggerModel) {
    val reader = model.news
    val channel = reader.current
    val symbol = reader.selected
    val feed = channel.feed
    val section = reader.section
    val markets = model.markets
    val room = model.room
    val quotes = remember(markets, room) {
        markets.associateBy { it.symbol }.toMutableMap().apply {
            if (room != null && !room.stale) {
                val market = room.market
                put(market.symbol, if (market.fetchedAt == null) market.copy(fetchedAt = room.updated) else market)
            }
        }
    }
    val now = channel.observeTime(quotes)
    Column(Modifier.fillMaxSize()) {
        NewsFilters(reader, model.symbol) { model.open(Page.Markets) }
        Box(Modifier.fillMaxWidth().height(2.dp)) {
            if (channel.loading) LinearProgressIndicator(Modifier.fillMaxSize(), color = PaperWhite, trackColor = Line)
        }
        key(symbol, section) {
            // A new visit from a warning starts at the top, even if a previous
            // visit scrolled deep into one of the event type filters.
            var filter by remember { mutableStateOf<StoryKind?>(null) }
            val list = remember(filter) { LazyListState() }
            LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(horizontal = Pad, vertical = 6.dp)) {
                if (feed == null) {
                    if (channel.failed && !channel.loading) item {
                        Empty("News unavailable", "Check your connection or try refreshing in a moment.", IconArt.News) {
                            Action("Retry news", icon = IconArt.Refresh) { channel.refresh(force = true) }
                        }
                    } else item {
                        Column(Modifier.fillMaxWidth().padding(vertical = 24.dp)) {
                            Label("Checking news and events")
                        }
                    }
                    item { PerpSources(null) }
                    return@LazyColumn
                }
                item { FeedStatus(feed) }
                if (section == NewsSection.Calendar) {
                    val events = feed.dates(symbol, filter, now)
                    val firstMacro = if (symbol != null && filter == null)
                        events.firstOrNull { it.kind == StoryKind.Macro } else null
                    item {
                        Column(Modifier.padding(top = 8.dp, bottom = 16.dp)) {
                            EventTypes(filter) { filter = it }
                            Gap(4.dp)
                            Body("Dates are in UTC and may change. Supply projections are estimates.")
                        }
                    }
                    if (events.isEmpty()) item {
                        Empty("No dates listed", "Coverage varies by market. Check the source before acting.", IconArt.Calendar) {
                            if (symbol != null) Action("All markets") { reader.select(null) }
                        }
                    }
                    items(events, key = { it.id }) { story ->
                        if (story == firstMacro) Column(Modifier.padding(bottom = 14.dp)) {
                            if (story == events.first()) {
                                Body("No $symbol dates listed.")
                                Gap(14.dp)
                            }
                            Rule()
                            Gap(14.dp)
                            Label("Macro · All markets")
                        }
                        CalendarEntry(model, story, feed, now, quotes)
                    }
                    item { PerpSources(feed) }
                } else {
                    val aiOnly = section == NewsSection.AI
                    val stories = feed.items.filter { it.kind == if (aiOnly) StoryKind.Insight else StoryKind.Article }
                    item {
                        Column(Modifier.padding(top = 8.dp, bottom = 12.dp)) {
                            Heading(if (aiOnly) "CoinGecko AI" else "Latest headlines", 24)
                            if (aiOnly) {
                                Gap(4.dp)
                                Body("AI summaries can miss context. Check the source before relying on them.")
                            }
                        }
                        Rule()
                    }
                    if (stories.isEmpty()) item {
                        val tokenized = symbol != null && isTokenized(symbol)
                        Empty(when {
                            tokenized -> "Calendar coverage only"
                            aiOnly -> "No AI summaries"
                            else -> "No headlines"
                        }, when {
                            tokenized -> "CoinGecko’s crypto feed doesn’t cover $symbol. See the calendar for market events."
                            symbol != null -> "Check all markets or see upcoming dates for $symbol."
                            else -> "Refresh to check for new coverage."
                        }, IconArt.News) {
                            if (symbol != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Action("All markets") { reader.select(null) }
                                Action("Calendar", bright = false) { reader.section = NewsSection.Calendar }
                            }
                        }
                    }
                    val split = minOf(stories.size, 2)
                    items(stories.take(split), key = { it.id }) { story ->
                        Headline(model, story, feed, now, quotes)
                    }
                    item { PerpSources(feed) }
                    if (!aiOnly) items(feed.calls, key = { "call-${it.id}" }) { call ->
                        SocialPost(call, now)
                    }
                    items(stories.drop(split), key = { it.id }) { story ->
                        Headline(model, story, feed, now, quotes)
                    }
                }
                item { Spacer(Modifier.height(20.dp)) }
            }
        }
    }
}

@Composable
private fun NewsFilters(reader: NewsReader, symbol: String, chooseMarket: () -> Unit) {
    var last by rememberSaveable { mutableStateOf(symbol) }
    val selectedMarket = reader.selected ?: last
    Column(Modifier.padding(horizontal = Pad)) {
        Row(Modifier.fillMaxWidth().clip(CircleShape).background(Panel).padding(4.dp)) {
            listOf(null, selectedMarket).forEach { scope ->
                val selected = reader.selected == scope
                val tint = if (selected) CanvasBlack else Muted
                Row(Modifier.weight(1f).clip(CircleShape).background(if (selected) PaperWhite else Panel)
                    .selectable(selected, role = Role.Tab) {
                        last = selectedMarket
                        reader.select(scope)
                    }.heightIn(min = 40.dp).padding(horizontal = 4.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally)) {
                    if (scope != null) AssetMark(scope, 20.dp)
                    Text(scope ?: "All markets", fontSize = 14.sp, color = tint, fontWeight = Strong)
                }
            }
            TappableIcon(IconArt.Down, "Choose news market", onClick = chooseMarket)
        }
        Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
            NewsSection.entries.forEach { section ->
                val active = reader.section == section
                Column(Modifier.weight(1f).selectable(active, role = Role.Tab) { reader.section = section },
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(section.name, color = if (active) PaperWhite else Muted, fontWeight = Strong,
                        fontSize = 15.sp, modifier = Modifier.padding(vertical = 13.dp))
                    Spacer(Modifier.fillMaxWidth().height(2.dp).background(if (active) PaperWhite else Line))
                }
            }
        }
    }
}

@Composable
private fun EventTypes(filter: StoryKind?, choose: (StoryKind?) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val labels = mapOf(null to "All events", StoryKind.Unlock to "Unlocks", StoryKind.Supply to "Supply projections",
        StoryKind.Vote to "Votes", StoryKind.Macro to "Macro", StoryKind.Earnings to "Earnings")
    Row(verticalAlignment = Alignment.CenterVertically) {
        Heading("Calendar", 24, Modifier.weight(1f))
        Box {
            Row(Modifier.clip(CircleShape).background(Panel).clickable(role = Role.Button, onClickLabel = "Event type") {
                expanded = true
            }.padding(horizontal = 12.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(7.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(labels.getValue(filter), fontSize = 13.sp, fontWeight = Strong)
                Glyph(IconArt.Down, 14.dp)
            }
            DropdownMenu(expanded, onDismissRequest = { expanded = false }, containerColor = Panel) {
                labels.forEach { (kind, label) ->
                    DropdownMenuItem(text = { Text(label) }, onClick = { choose(kind); expanded = false },
                        trailingIcon = { if (kind == filter) Glyph(IconArt.Check, 16.dp) })
                }
            }
        }
    }
}

@Composable
private fun FeedStatus(feed: NewsFeed) {
    Column {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Source(compact = true)
            Spacer(Modifier.weight(1f))
            if (feed.updated > 0L) Text("Checked " + timeLabel(feed.updated, "HH:mm"),
                fontSize = 12.sp, color = Muted)
        }
        if (feed.cached.isNotEmpty()) Body("Cached · " + feed.cached.joinToString())
        if (feed.unavailable.isNotEmpty()) Body("Unavailable · " + feed.unavailable.joinToString())
    }
}

@Composable
private fun Headline(model: TriggerModel, story: Story, feed: NewsFeed, now: Long, quotes: Map<String, Market>) {
    val context = LocalContext.current
    val ai = story.kind == StoryKind.Insight
    val cached = story.cached || feed.updated <= 0L || now - feed.updated !in -5_000L until
        (if (ai) 600_000L else 300_000L)
    Column(Modifier.fillMaxWidth().padding(vertical = 16.dp)) {
        Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Open source") {
            context.browse(story.url)
        }) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (ai) Pill("AI summary")
                Text(story.source, Modifier.weight(1f), fontSize = 13.sp, color = Muted,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(articleAge(story.at, now), fontSize = 12.sp, color = Muted)
                Glyph(IconArt.UpRight, 15.dp, Muted)
            }
            Gap(7.dp)
            Heading(story.title, 19)
            if (story.detail.isNotBlank()) {
                Gap(6.dp)
                Body(story.detail)
            }
            if (story.labels.isNotEmpty() || cached) {
                Gap(8.dp)
                Text(listOfNotNull("Cached".takeIf { cached },
                    story.labels.takeIf { it.isNotEmpty() }?.joinToString(" · ", prefix = "Topics · ")
                ).joinToString("   "), color = Muted, fontSize = 12.sp)
            }
        }
        ChartLinks(model, story, quotes, now)
    }
    Rule()
}

private fun articleAge(at: Long, now: Long) =
    if (now - at < 3_600_000L) ageLabel(now, at) else timeLabel(at)

@Composable
private fun CalendarEntry(model: TriggerModel, story: Story, feed: NewsFeed, now: Long, quotes: Map<String, Market>) {
    val context = LocalContext.current
    val delayed = !feed.currentEvent(story, now)
    val color = if (!delayed && story.inWeek(now)) EventAmber else PaperWhite
    val date = calendarDate(story.at)
    Row(Modifier.fillMaxWidth().drawBehind {
        val x = 25.dp.toPx()
        drawLine(Line, Offset(x, 0f), Offset(x, size.height), 1.dp.toPx())
    }, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Column(Modifier.width(50.dp).background(Panel, RoundedCornerShape(14.dp))
            .border(.75.dp, color.copy(alpha = .17f), RoundedCornerShape(14.dp)).padding(vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally) {
            Label(date.substringBefore(' '), color = color)
            Heading(date.substringAfter(' '), 21, color = color)
        }
        Column(Modifier.weight(1f)) {
            Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Open event details") {
                context.browse(story.url)
            }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Label(story.eventLabel + if (delayed) " · Cached" else "", Modifier.weight(1f), color)
                    Glyph(IconArt.UpRight, 15.dp, Muted)
                }
                Gap(5.dp)
                Heading(story.title, 18)
                if (story.detail.isNotEmpty()) {
                    Gap(4.dp)
                    Body(story.detail)
                }
            }
            ChartLinks(model, story, quotes, now)
            EventAttribution(story)
            Gap(16.dp)
        }
    }
}

@Composable
private fun ChartLinks(model: TriggerModel, story: Story, quotes: Map<String, Market>, now: Long) {
    val markets = story.symbols.mapNotNull { quotes[it] }
    if (markets.isEmpty()) return
    FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        markets.forEach { market ->
            Row(Modifier.heightIn(min = 44.dp).clip(CircleShape)
                .clickable(!model.busy, role = Role.Button, onClickLabel = "Open ${market.symbol} chart") {
                    model.chooseMarket(market.symbol)
                }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                AssetMark(market.symbol, 20.dp)
                Text(market.symbol, fontWeight = Strong, fontSize = 13.sp)
                if (market.quoteLifetime(now) > 0) {
                    Text(money(market.price), color = Muted, fontSize = 13.sp, maxLines = 1)
                    if (market.change.isFinite()) Text(signed(market.change), color = changeColor(market.change),
                        fontSize = 13.sp, maxLines = 1)
                }
                Glyph(IconArt.Next, 13.dp, Muted)
            }
        }
    }
}

@Composable
internal fun EventAttribution(story: Story) {
    ExternalSource(story.source, if (story.source == PATTERN_CREDIT) PATTERN_HOME else story.url)
}

@Composable
private fun ExternalSource(label: String, url: String) {
    val context = LocalContext.current
    Row(Modifier.heightIn(min = 42.dp).clickable(role = Role.Button, onClickLabel = "Open $label") { context.browse(url) },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, fontSize = 12.sp, color = Muted, fontWeight = Strong)
        Glyph(IconArt.UpRight, 13.dp, Muted)
    }
}

@Composable
private fun PerpSources(feed: NewsFeed?) {
    Column(Modifier.fillMaxWidth().padding(vertical = 12.dp).clip(RoundedCornerShape(16.dp))
        .background(Panel).padding(horizontal = 14.dp, vertical = 12.dp)) {
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalArrangement = Arrangement.Center) {
            Text("Perps posts", Modifier.align(Alignment.CenterVertically), fontSize = 15.sp, fontWeight = Strong)
            ExternalSource("Pump.fun", "https://pump.fun/")
            ExternalSource("FOMO", "https://fomo.family/")
        }
        Text(when {
            feed?.pumpStatus == "unavailable" -> "Pump.fun posts unavailable. Open either site directly."
            feed?.pumpStatus != "ready" -> "External links only. Posts are unverified."
            feed.calls.isEmpty() -> "No matching Pump.fun posts. FOMO opens externally."
            else -> "Unverified Pump.fun posts. FOMO opens externally."
        }, color = Muted, fontSize = 13.sp, lineHeight = 18.sp)
    }
}

@Composable
private fun SocialPost(call: PerpPost, now: Long) {
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Open Pump.fun post") {
        context.browse(call.url)
    }.padding(vertical = 14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(call.symbol, fontWeight = Strong)
            Pill(call.side, color = direction(call.side))
            Spacer(Modifier.weight(1f))
            Text(articleAge(call.at, now), color = Muted, fontSize = 12.sp)
            Glyph(IconArt.UpRight, 15.dp, Muted)
        }
        Gap(8.dp)
        Body("${call.author} · Unverified post")
        if (call.text.isNotBlank()) Body(call.text, PaperWhite)
        call.entry?.let { Body("Estimated entry · ${money(it)}") }
    }
    Rule()
}
