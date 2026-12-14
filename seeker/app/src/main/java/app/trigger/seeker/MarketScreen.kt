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
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import kotlin.math.abs

@Composable
fun MarketScreen(model: TriggerModel, room: Room) {
    val market = room.market
    val isCached = !model.fresh
    val haptic = LocalHapticFeedback.current
    var focus by remember(market.symbol, model.range) { mutableStateOf<Int?>(null) }
    val historical = focus?.let { room.chart.getOrNull(it) }
    val price = historical?.value ?: market.price
    val delta = chartChange(model.range, market.change, room.chart, historical)
    val lineColor = changeColor(chartChange(model.range, market.change, room.chart))
    val active = room.strategies.filter { it.triggered }.take(3)
    val watchlist = room.strategies.filterNot { it.triggered }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 14.dp)) {
        Column(Modifier.padding(horizontal = Pad)) {
            Gap(4.dp)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f).clip(RoundedCornerShape(12.dp))
                    .clickable(role = Role.Button, onClickLabel = "Switch market") { model.open(Page.Markets) }
                    .heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    AssetMark(market.symbol)
                    Spacer(Modifier.width(10.dp))
                    Text(market.symbol, fontWeight = Strong, fontSize = 21.sp, letterSpacing = (-.5).sp)
                    Text(" / USD", fontSize = 15.sp, color = Muted)
                    Spacer(Modifier.width(6.dp))
                    Glyph(IconArt.Down, 17.dp, Muted)
                }
                if (isCached) SmallAction("Refresh", IconArt.Refresh) { model.refresh() }
                else SmallAction(if (market.liveEnabled) "Trade" else "Paper", IconArt.Trade) { model.open(Page.Trade(null)) }
            }
            if (market.tokenized) Label("${market.category} · Tokenized reference")
            Gap(3.dp)
            BasicText(
                text = money(price), modifier = Modifier.fillMaxWidth().height(64.dp),
                style = TextStyle(fontWeight = FontWeight.Medium, color = PaperWhite,
                    letterSpacing = (-2.8).sp, fontFeatureSettings = "tnum"),
                autoSize = TextAutoSize.StepBased(minFontSize = 23.sp, maxFontSize = 59.sp, stepSize = 1.sp),
                maxLines = 1,
            )
            Row(Modifier.fillMaxWidth().heightIn(min = 28.dp), verticalAlignment = Alignment.CenterVertically) {
                if (delta.isFinite() && delta != 0.0) {
                    Glyph(if (delta > 0) IconArt.UpRight else IconArt.DownRight, 17.dp, changeColor(delta), 2.1f)
                    Spacer(Modifier.width(4.dp))
                }
                Text(signed(delta), color = changeColor(delta), fontSize = 16.sp, fontWeight = Strong)
                Spacer(Modifier.width(8.dp))
                Text(when {
                    historical != null -> timeLabel(historical.time)
                    model.range == "1W" -> "7 days"
                    model.range == "1M" -> "30 days"
                    else -> "24 hours"
                }, color = Muted, fontSize = 14.sp)
                Spacer(Modifier.weight(1f))
                if (historical == null) {
                    if (model.pendingRange != null) Label("Loading ${model.pendingRange}")
                    else if (isCached) Label("Cached") else Row(
                        Modifier.clickable(onClickLabel = "Refresh") { model.refresh() }.padding(vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(Modifier.size(5.dp).background(PaperWhite, CircleShape))
                        Label(timeLabel(market.updated, "HH:mm:ss"))
                    }
                }
            }
        }
        PriceChart(room.chart, model.range, focus, isCached, lineColor) {
            if (it != null && focus != it) haptic.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
            focus = it
        }
        Column(Modifier.padding(horizontal = Pad)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Choices(ranges, model.range, Modifier.fillMaxWidth(.50f), model::changeRange)
                Spacer(Modifier.weight(1f))
                Source(compact = true)
            }
            Gap(10.dp)
            if (isCached) {
                val quoteTime = market.updated.takeIf { it > 0 }?.let { " from ${timeLabel(it)}" }.orEmpty()
                Body("Cached data$quoteTime. Trading is paused until quotes refresh.")
                LinkRow("Reconnect", model.failure, IconArt.Refresh) { model.refresh() }
            }
            if (market.tokenized) {
                Body("Charts and paper trades use CoinGecko tokenized prices. Phoenix perpetuals give no ownership of the underlying asset.")
                Gap(10.dp)
            }
            if (!market.liveEnabled) {
                Body(market.paperOnlyReason, PaperWhite)
                Gap(10.dp)
            }
            if (model.user?.wallet == true) {
                Rule()
                LinkRow("My live positions", if (model.funds?.pending == true) "Check transaction"
                    else "View and close private Phoenix positions",
                    IconArt.Wallet) { model.openFunds() }
            }
            UpcomingNotice(model, market.symbol, onMarket = true)
            Rule()
            Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                Stat(if (market.tokenized) "Token vol. 24h" else "Volume 24H", compact(market.volume))
                Stat(if (market.tokenized) "Perp OI" else "Open int.", compact(market.interest))
                Stat("Funding", if (market.funding != 0.0) signed(market.funding, places = 4) else "N/A",
                    changeColor(market.funding))
            }
            Rule()
            Gap(12.dp)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Heading("Trade setups", 22, Modifier.weight(1f))
                Row(Modifier.clip(CircleShape).background(Panel).clickable(role = Role.Button) {
                    if (!model.busy) model.home(Tab.Explore)
                }.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Glyph(IconArt.Explore, 16.dp)
                    Text("Opportunities", fontWeight = Strong, fontSize = 13.sp)
                }
            }
            Gap(10.dp)
            if (room.strategies.isEmpty()) {
                Empty("Waiting for data", "Setups appear once there’s enough market history.", IconArt.Clock)
            } else if (active.isEmpty()) {
                Body("No active setups. Watch a strategy below for a trigger alert.")
                Gap(12.dp)
            }
            active.forEach { setup ->
                SetupCard(model, setup)
                Gap(12.dp)
            }
            if (watchlist.isNotEmpty()) {
                Gap(6.dp)
                Heading("Watchlist", 20)
                Gap(3.dp)
            }
            watchlist.forEach { setup ->
                Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { model.open(Page.Strategy(setup)) }
                    .padding(vertical = 15.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    SetupBadge(setup)
                    Column(Modifier.weight(1f)) {
                        Text(setup.name, fontSize = 17.sp, fontWeight = Strong)
                        Gap(3.dp)
                        Text("${setup.side} · ${exactUsd(setup.entry)}", color = direction(setup.side), fontSize = 13.sp)
                    }
                    if (setup.discussion.id in room.watching) Glyph(IconArt.Bell, 16.dp)
                    Label(setup.status)
                    Glyph(IconArt.Next, 15.dp, Muted)
                }
                Scorecard(setup.score)
                Gap(14.dp)
                Rule()
            }
            LinkRow("Market participants", "${room.people.size} traders · ${room.posts.size} theses") {
                model.open(Page.People)
            }
            Rule()
        }
    }
}

@Composable
internal fun SetupCard(model: TriggerModel, setup: Setup, opportunity: Opportunity? = null, now: Long = System.currentTimeMillis()) {
    val tint = direction(setup.side)
    val shape = RoundedCornerShape(20.dp)
    val replies = setup.discussion.comments.size
    val openDetails = {
        if (opportunity != null) model.resolve(opportunity.destination(), details = true)
        else model.open(Page.Strategy(setup))
    }
    val available = if (opportunity != null) setup.active(now) && model.feedError == null else model.current(setup)
    Column(Modifier.fillMaxWidth().clip(shape).background(
        Brush.linearGradient(listOf(lerp(Panel, tint, .065f), Panel, Panel)))
        .border(.8.dp, lerp(Line, tint, .18f), shape).padding(horizontal = 15.dp, vertical = 13.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (opportunity == null) Glyph(setup.icon(), 21.dp, tint, 1.8f)
            else AssetMark(opportunity.symbol, 30.dp)
            Spacer(Modifier.width(8.dp))
            if (opportunity == null) Heading(setup.name, 20, Modifier.weight(1f))
            else Column(Modifier.weight(1f)) {
                Heading("${opportunity.symbol} · ${setup.name}", 18)
                Label("#${opportunity.rank} · ${ageLabel(now, setup.started)}")
            }
            if (setup.discussion.id in model.room?.watching.orEmpty()) {
                Glyph(IconArt.Bell, 15.dp, Muted)
                Spacer(Modifier.width(8.dp))
            }
            Pill(setup.side, color = tint)
        }
        Gap(6.dp)
        if (opportunity != null && isTokenized(opportunity.symbol)) {
            Label("${categoryOf(opportunity.symbol)} · Tokenized reference")
            Gap(4.dp)
        }
        Text(setup.ta.ifBlank { setup.reason }, fontSize = 13.sp, lineHeight = 18.sp, color = Color(0xFFCECECE))
        Gap(10.dp)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Level("Entry", setup.entry, PaperWhite)
            Level("TP", setup.target, Up)
            Level("SL", setup.stop, Down)
        }
        val symbol = opportunity?.symbol ?: model.symbol
        val room = model.room?.takeIf { it.market.symbol == symbol }
        val quote = room?.market ?: model.markets.singleOrNull { it.symbol == symbol }
        if (opportunity != null && available) {
            model.opportunities?.guideFor(opportunity, quote, now)?.let { guide ->
                Gap(12.dp)
                Rule()
                Gap(10.dp)
                GuideSummary(guide)
            }
        }
        Gap(12.dp)
        Rule()
        Gap(10.dp)
        Scorecard(setup.score)
        val timestamp = maxOf(now, positionTime(room?.positions.orEmpty()))
        val scanTime = model.opportunities?.updated?.takeIf { opportunity != null && model.feedError == null }
        setup.currentCounts(room, symbol, timestamp, scanTime)?.let { counts ->
            Gap(10.dp)
            ParticipantCount(counts)
        }
        Gap(13.dp)
        val live = quote?.canReviewPhoenix(setup, now) == true
        val title = when {
            live -> "Phoenix ${setup.side.lowercase()}"
            quote == null && phoenixMarkets[symbol]?.liveEnabled == true -> "Review ${setup.side.lowercase()}"
            else -> "Paper ${setup.side.lowercase()}"
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Action(title, Modifier.weight(1f), enabled = available && !model.busy,
                icon = if (setup.side == "Long") IconArt.UpRight else IconArt.DownRight, accent = tint) {
                if (opportunity == null) model.open(Page.Trade(setup, startPhoenix = live))
                else model.resolve(opportunity.destination(), phoenix = live.takeIf { quote != null })
            }
            Row(Modifier.clip(CircleShape).background(Line).clickable(role = Role.Button, onClick = openDetails)
                .heightIn(min = 50.dp).padding(horizontal = 15.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Glyph(IconArt.Voices, 17.dp)
                Text(if (replies == 0) "Details" else "Details · $replies", fontWeight = Strong, fontSize = 14.sp)
            }
        }
        if (available && live) {
            Gap(8.dp)
            Action("Practice with paper", Modifier.fillMaxWidth(), bright = false, enabled = !model.busy) {
                if (opportunity != null) model.resolve(opportunity.destination(), phoenix = false)
                else model.open(Page.Trade(setup, startPhoenix = false))
            }
        }
    }
}

@Composable
internal fun RowScope.Level(name: String, value: Double, tint: Color) {
    Column(Modifier.weight(1f)) {
        Label(name)
        BasicText(exactUsd(value), Modifier.fillMaxWidth().heightIn(min = 21.dp),
            style = TextStyle(color = tint, fontWeight = Strong, letterSpacing = (-.3).sp, fontFeatureSettings = "tnum"),
            autoSize = TextAutoSize.StepBased(minFontSize = 10.sp, maxFontSize = 16.sp, stepSize = .5.sp),
            maxLines = 1)
    }
}

@Composable
fun SmallAction(text: String, icon: IconArt, onClick: () -> Unit) {
    Row(Modifier.clip(CircleShape).background(PaperWhite).clickable(role = Role.Button, onClick = onClick)
        .padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        Glyph(icon, 17.dp, CanvasBlack, 2f)
        Text(text, color = CanvasBlack, fontSize = 15.sp, fontWeight = Strong)
    }
}

private fun Setup.icon() = when (name) {
    "Breakout" -> IconArt.Breakout
    "Pullback" -> IconArt.Pullback
    "Momentum" -> IconArt.Momentum
    else -> IconArt.Reversal
}

@Composable
fun SetupBadge(setup: Setup) {
    Box(Modifier.size(43.dp).background(Panel, RoundedCornerShape(13.dp)).border(
        .75.dp, Line, RoundedCornerShape(13.dp)), contentAlignment = Alignment.Center) {
        Glyph(setup.icon(), 25.dp, direction(setup.side))
    }
}

@Composable
fun Stat(name: String, value: String, color: Color = PaperWhite) {
    Column {
        Label(name)
        Gap(4.dp)
        Text(value, fontSize = 15.sp, color = color, fontWeight = FontWeight.Medium, letterSpacing = (-.2).sp)
    }
}

private data class Bounds(val low: Double, val high: Double, val from: Long, val until: Long)

@Composable
private fun PriceChart(
    points: List<Point>, range: String, focus: Int?, cached: Boolean, tint: Color, onFocus: (Int?) -> Unit,
) {
    if (points.size < 2) {
        Box(Modifier.fillMaxWidth().height(200.dp), contentAlignment = Alignment.Center) {
            Body("No chart history yet")
        }
        return
    }
    val bounds = remember(points) {
        Bounds(points.minOf { it.value }, points.maxOf { it.value }, points.first().time, points.last().time)
    }
    val (low, high, from, until) = bounds
    val duration = (until - from).coerceAtLeast(1)
    val reveal = remember { Animatable(0f) }
    LaunchedEffect(range) {
        reveal.snapTo(0f)
        reveal.animateTo(1f, tween(820, easing = FastOutSlowInEasing))
    }
    val pulse by rememberInfiniteTransition(label = "last price").animateFloat(0f, 1f,
        infiniteRepeatable(tween(1900, easing = LinearEasing)), label = "price glow")
    val callback by rememberUpdatedState(onFocus)
    val ticks = remember(points, range) { List(4) { i ->
        timeLabel(from + duration * i / 3, if (range == "1D") "HH:mm" else "MMM d")
    } }
    val chartDescription = "$range chart. Low ${money(low)}, high ${money(high)}. Slide to inspect prices."
    Column {
        Spacer(Modifier.fillMaxWidth().heightIn(min = 148.dp, max = 230.dp).aspectRatio(2.4f)
            .semantics {
                contentDescription = chartDescription
                stateDescription = focus?.let { points.getOrNull(it) }?.let {
                    "${timeLabel(it.time)}, ${money(it.value)}"
                } ?: "Latest price"
                customActions = listOf(
                    CustomAccessibilityAction("Previous point") { onFocus(((focus ?: points.lastIndex) - 1).coerceAtLeast(0)); true },
                    CustomAccessibilityAction("Next point") { onFocus(((focus ?: -1) + 1).coerceAtMost(points.lastIndex)); true },
                    CustomAccessibilityAction("Latest price") { onFocus(null); true },
                )
            }
            .pointerInput(points) {
                val inset = Pad.toPx()
                fun pointAt(x: Float): Int {
                    val time = from + duration * ((x - inset) / (size.width - 2 * inset)).coerceIn(0f, 1f).toDouble()
                    return points.indices.minBy { abs(points[it].time - time) }
                }
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    callback(pointAt(down.position.x))
                    try {
                        do {
                            val event = awaitPointerEvent()
                            val p = event.changes.firstOrNull() ?: break
                            if (!p.pressed || p.isConsumed) break
                            val d = p.position - down.position
                            if (abs(d.y) > viewConfiguration.touchSlop && abs(d.y) > abs(d.x)) break
                            if (abs(d.x) > viewConfiguration.touchSlop) p.consume()
                            callback(pointAt(p.position.x))
                        } while (true)
                    } finally {
                        callback(null)
                    }
                }
            }.drawWithCache {
                val inset = Pad.toPx()
                val top = 17.dp.toPx()
                val available = size.height - top * 2
                val span = size.width - 2 * inset
                fun position(p: Point) = Offset(
                    inset + span * ((p.time - from).toDouble() / duration).toFloat(),
                    top + available * if (high == low) .5f else ((high - p.value) / (high - low)).toFloat(),
                )
                val path = Path()
                val first = position(points.first())
                val last = position(points.last())
                path.moveTo(first.x, first.y)
                for (p in points.drop(1)) position(p).let { path.lineTo(it.x, it.y) }
                val fill = Path().apply {
                    addPath(path)
                    lineTo(last.x, size.height)
                    lineTo(first.x, size.height)
                    close()
                }
                val guide = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 5.dp.toPx()))
                val dimensions = size
                val dots = buildList {
                    val spacing = 5.dp.toPx()
                    var y = top
                    while (y < dimensions.height) {
                        var x = inset
                        while (x <= last.x) {
                            add(Offset(x, y))
                            x += spacing
                        }
                        y += spacing
                    }
                }
                val gradient = Brush.verticalGradient(listOf(tint.copy(alpha = .22f), tint.copy(alpha = 0f)),
                    startY = top, endY = size.height)
                val texture = Brush.verticalGradient(listOf(tint.copy(alpha = .32f), tint.copy(alpha = 0f)),
                    startY = top, endY = size.height)
                onDrawBehind {
                    repeat(4) {
                        val y = top + available * it / 3
                        drawLine(Line, Offset(inset, y), Offset(last.x, y), .65.dp.toPx(), pathEffect = guide)
                    }
                    clipRect(right = size.width * reveal.value) {
                        drawPath(fill, gradient)
                        clipPath(fill) {
                            drawPoints(dots, PointMode.Points, texture, strokeWidth = .85.dp.toPx(), cap = StrokeCap.Round)
                        }
                        drawPath(path, tint.copy(alpha = .065f), style = Stroke(6.dp.toPx(), join = StrokeJoin.Round))
                        drawPath(path, tint, style = Stroke(1.85.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
                        val selected = focus?.let { points.getOrNull(it) }?.let(::position)
                        if (selected != null) {
                            drawRect(CanvasBlack.copy(alpha = .64f), Offset(selected.x, 0f), Size(size.width - selected.x, size.height))
                            drawLine(Muted, Offset(selected.x, 0f), Offset(selected.x, size.height), .8.dp.toPx())
                            drawLine(Muted, Offset(inset, selected.y), Offset(last.x, selected.y), .7.dp.toPx(), pathEffect = guide)
                            drawCircle(tint, 6.dp.toPx(), selected)
                            drawCircle(CanvasBlack, 3.dp.toPx(), selected)
                        } else {
                            if (!cached) drawCircle(tint.copy(alpha = .36f * (1 - pulse)), (5 + pulse * 10).dp.toPx(), last)
                            drawCircle(CanvasBlack, 5.dp.toPx(), last)
                            drawCircle(tint, 3.8.dp.toPx(), last)
                        }
                    }
                }
            })
        Row(Modifier.fillMaxWidth().padding(horizontal = Pad).padding(bottom = 9.dp),
            horizontalArrangement = Arrangement.SpaceBetween) {
            ticks.forEach { Label(it) }
        }
    }
}

@Composable
internal fun MarketFilters(filter: String, onChange: (String) -> Unit) {
    val haptic = LocalHapticFeedback.current
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        marketFilters.forEach { category ->
            val active = category == filter
            Box(Modifier.clip(CircleShape).background(if (active) PaperWhite else Panel)
                .clickable(role = Role.Tab) {
                    haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    onChange(category)
                }.semantics { selected = active }
                .heightIn(min = 40.dp).padding(horizontal = 10.dp, vertical = 7.dp),
                contentAlignment = Alignment.Center) {
                Text(category, color = if (active) CanvasBlack else PaperWhite, fontSize = 13.sp, fontWeight = Strong)
            }
        }
    }
}

@Composable
fun MarketsScreen(model: TriggerModel) {
    var search by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf("All") }
    val filtered = model.markets.filter { it.matches(filter, search.trim()) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = Pad, vertical = 12.dp)) {
        item {
            Fields("Find a market", search, "Symbol or name", { search = it })
            Spacer(Modifier.height(14.dp))
            MarketFilters(filter) { filter = it }
            Spacer(Modifier.height(16.dp))
            val priceType = when (filter) {
                "Crypto" -> "Spot price"
                "All" -> "USD price"
                else -> "Tokenized reference"
            }
            Label("$priceType · 24h change")
        }
        if (filtered.isEmpty()) item {
            if (model.markets.isEmpty()) {
                Empty("Markets unavailable", "Check your network and try again.", IconArt.Refresh) {
                    Action("Retry") { model.refresh() }
                }
            } else Empty("No results", "Try another category, name or symbol.", IconArt.Market) {
                Action("Show all markets") { filter = "All"; search = "" }
            }
        }
        items(filtered, key = { it.symbol }) { market ->
            Row(Modifier.fillMaxWidth().clickable { model.selectMarket(market.symbol) }
                .padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                AssetMark(market.symbol)
                Column(Modifier.weight(1f)) {
                    Text(market.symbol, fontWeight = Strong, fontSize = 17.sp)
                    Text(market.name, fontSize = 13.sp, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (filter == "All" && market.tokenized) Label("${market.category} · Ref.")
                }
                MiniChart(market.spark, changeColor(market.change), Modifier.width(58.dp).height(28.dp))
                Column(horizontalAlignment = Alignment.End) {
                    Text(money(market.price), fontWeight = Strong)
                    Text(signed(market.change), fontSize = 13.sp, color = changeColor(market.change))
                    if (market.quoteLifetime(System.currentTimeMillis()) == 0L) Label("Cached")
                    else if (!market.liveEnabled) Label("Paper only")
                }
            }
            Rule()
        }
        item { Source() }
    }
}

@Composable
internal fun MiniChart(
    values: List<Double>, tint: Color, modifier: Modifier,
    highlight: Boolean = false,
) {
    Canvas(modifier) {
        if (values.size < 2) return@Canvas
        val peak = values.max()
        val spread = peak - values.min()
        val path = Path()
        values.forEachIndexed { i, value ->
            val x = i.toFloat() / values.lastIndex * size.width
            val y = if (spread > 0) ((peak - value) / spread).toFloat() * size.height else size.height / 2
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(path, tint, style = Stroke(1.25.dp.toPx(), join = StrokeJoin.Round))
        if (highlight) {
            val base = if (spread > 0) ((peak - values.first()) / spread).toFloat() * size.height else size.height / 2
            drawLine(tint.copy(alpha = .22f), Offset(0f, base), Offset(size.width, base), .8.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 3.dp.toPx())))
            val y = if (spread > 0) ((peak - values.last()) / spread).toFloat() * size.height else size.height / 2
            drawCircle(tint.copy(alpha = .18f), 4.dp.toPx(), Offset(size.width, y))
            drawCircle(tint, 2.dp.toPx(), Offset(size.width, y))
            path.lineTo(size.width, size.height)
            path.lineTo(0f, size.height)
            path.close()
            drawPath(path, Brush.verticalGradient(listOf(tint.copy(alpha = .16f), Color.Transparent)))
        }
    }
}
