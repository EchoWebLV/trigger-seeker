package app.trigger.seeker

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

@Composable
internal fun CalloutsScreen(model: TriggerModel, page: Page.Callouts) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val origin = model.origin
    val visible = page == model.page
    var feed by remember(origin) { mutableStateOf<CalloutFeed?>(null) }
    var loading by remember { mutableStateOf(true) }
    var retry by remember { mutableIntStateOf(0) }
    var now by remember(feed) { mutableLongStateOf(System.currentTimeMillis()) }
    // The sample is anonymous and belongs to this visit. A filter change
    // needs no network round trip and never changes the selected trade market.
    LaunchedEffect(origin, page, visible, lifecycle, retry) {
        if (visible) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            val api = Api(origin)
            while (true) {
                loading = true
                feed = try {
                    withContext(Dispatchers.Default) {
                        api.get("callouts").calloutFeed(System.currentTimeMillis())
                    }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    null
                }
                loading = false
                delay(feed?.pollDelay() ?: 30_000L)
            }
        }
    }
    val snapshot = feed
    LaunchedEffect(lifecycle, visible, snapshot) {
        if (visible && snapshot != null) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                now = System.currentTimeMillis()
                delay(snapshot.nextChange(now))
            }
        }
    }
    var market by remember(page) { mutableStateOf(page.symbol) }
    var allPosts by remember(page) { mutableStateOf(false) }
    var query by remember(page) { mutableStateOf("") }
    val list = rememberLazyListState()
    LaunchedEffect(market, allPosts, query) { list.scrollToItem(0) }
    val current = snapshot?.takeIf { it.current(now) }
    val posts = remember(current, market, allPosts, query, now) {
        current?.select(now, market, allPosts, query).orEmpty()
    }
    LazyColumn(Modifier.fillMaxSize(), state = list,
        contentPadding = PaddingValues(start = Pad, end = Pad, top = 6.dp, bottom = 24.dp)) {
        item("filters") {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Pump.fun via Tailgate", fontWeight = Strong)
                        Body("We check the author’s Hyperliquid position now. It may have changed since the post.")
                    }
                    if (loading) Box(Modifier.size(46.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                    } else TappableIcon(IconArt.Refresh, "Refresh callouts") { retry++ }
                }
                Gap(12.dp)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Choices(listOf("Markets", "All posts"), if (allPosts) "All posts" else "Markets",
                        Modifier.weight(1f)) {
                        allPosts = it == "All posts"
                        if (allPosts) market = null
                    }
                    if (!allPosts) MarketPicker(market) {
                        market = it
                        query = ""
                    }
                }
                Gap(8.dp)
                val focus = LocalFocusManager.current
                OutlinedTextField(query, { query = it.take(100) },
                    Modifier.fillMaxWidth().semantics { contentDescription = "Search callouts" },
                    placeholder = { Text("Search author, ticker or post", color = Muted, fontSize = 14.sp) },
                    shape = RoundedCornerShape(14.dp), singleLine = true,
                    trailingIcon = if (query.isBlank()) null else {
                        { TappableIcon(IconArt.Close, "Clear search") { query = "" } }
                    },
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }))
                if (current != null) {
                    val top = remember(current, now) { current.mostDiscussed(now) }
                    if (top.isNotEmpty()) {
                        Gap(12.dp)
                        Label("Most discussed markets")
                        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                            for ((symbol, count) in top) key(symbol) {
                                val active = market == symbol
                                Box(Modifier.heightIn(min = 46.dp).selectable(active, role = Role.Tab) {
                                    market = if (active) null else symbol
                                    allPosts = false
                                    query = ""
                                }, contentAlignment = Alignment.Center) {
                                    Row(Modifier.background(if (active) PaperWhite else Panel, CircleShape)
                                        .padding(vertical = 7.dp, horizontal = 10.dp),
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        verticalAlignment = Alignment.CenterVertically) {
                                        AssetMark(symbol, 18.dp)
                                        Text(symbol, color = if (active) CanvasBlack else PaperWhite,
                                            fontSize = 13.sp, fontWeight = Strong)
                                        Text(count.toString(), color = if (active) CanvasBlack else Muted,
                                            fontFamily = Mono, fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                    Gap(7.dp)
                    val scope = if (allPosts) "All posts" else "${market ?: "Tracked"} perps"
                    Label("$scope · ${posts.size} · Checked ${timeLabel(current.updated, "HH:mm:ss")}")
                }
                Gap(8.dp)
                Rule()
            }
        }
        if (current == null && loading) item {
            Box(Modifier.padding(vertical = 18.dp)) { Label("Checking Pump.fun posts") }
        } else if (current == null) item {
            Empty("Callouts unavailable", "We’ll check again shortly.", IconArt.Callouts) {
                Action("Retry", icon = IconArt.Refresh) { retry++ }
            }
        } else if (posts.isEmpty()) item {
            Empty("No matching callouts", when {
                query.isNotBlank() -> "Try another search or clear the search field."
                market != null -> "No recent $market posts in the current sample."
                !allPosts -> "Try All posts to include tokens outside the markets on Pings."
                else -> "No new Pump.fun posts in the current sample."
            }, IconArt.Callouts)
        }
        items(posts, key = { it.id }) { post ->
            CalloutPost(post, now, origin) { symbol ->
                if (!model.busy && model.page == page && model.origin == origin) model.chooseMarket(symbol)
            }
            Rule()
        }
    }
}

@Composable
private fun MarketPicker(market: String?, choose: (String?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.heightIn(min = 46.dp).clip(CircleShape)
            .clickable(role = Role.Button, onClickLabel = "Choose callout market") { open = true }
            .padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(5.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(market ?: "All", fontSize = 14.sp, fontWeight = Strong)
            Glyph(IconArt.Down, 16.dp, Muted)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(text = { Text("All markets") }, onClick = {
                open = false
                choose(null)
            })
            for ((symbol, info) in phoenixMarkets) if (info.hasHyperliquid) {
                DropdownMenuItem(text = { Text(symbol) }, leadingIcon = { AssetMark(symbol, 22.dp) },
                    onClick = {
                        open = false
                        choose(symbol)
                    })
            }
        }
    }
}

@Composable
internal fun CalloutPost(post: Callout, now: Long, origin: String, openMarket: ((String) -> Unit)? = null) {
    if (!post.current(now)) return
    val context = LocalContext.current
    key(post.url) {
        Column(Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
            if (openMarket != null) {
                val symbol = post.symbol
                if (symbol != null) Row(Modifier.heightIn(min = 44.dp)
                    .clickable(role = Role.Button, onClickLabel = "Open $symbol market") {
                        if (post.current(System.currentTimeMillis())) openMarket(symbol)
                    }, verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AssetMark(symbol, 24.dp)
                    Text(symbol, fontWeight = Strong)
                    Pill("Perp")
                    Glyph(IconArt.Next, 16.dp, Muted)
                } else {
                    Text(post.ticker, fontWeight = Strong)
                    Body(if (post.perp) "Perp · ${post.mint} · Outside Pings"
                        else "Token · ${post.network} · ${shorten(post.mint)}")
                    Gap(6.dp)
                }
            }
            Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Read on Pump.fun") {
                if (post.current(System.currentTimeMillis())) context.browse(post.url)
            }.padding(vertical = 4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CalloutAvatar(origin, post)
                    Text(post.author, Modifier.weight(1f), fontSize = 14.sp, fontWeight = Strong)
                    Text(ageLabel(now, post.at), color = Muted, fontSize = 12.sp)
                    Glyph(IconArt.UpRight, 15.dp, Muted)
                }
                Gap(6.dp)
                Body(post.text, PaperWhite)
            }
            if (post.perp) CalloutFacts(post.forDisplay(now))
        }
    }
}

@Composable
private fun ColumnScope.CalloutFacts(post: Callout) {
    val position = post.position
    val market = post.context
    if (position == null && market == null && post.postedUsd == null) return
    val open = position as? CallerPosition.Open
    val tint = open?.side?.let(::direction) ?: Muted
    Gap(8.dp)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Panel)
        .background(Brush.verticalGradient(listOf(tint.copy(.085f), tint.copy(0f))))
        .padding(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (open != null) {
                Glyph(if (open.side == "Long") IconArt.UpRight else IconArt.DownRight, 21.dp, tint, 2.5f)
                Heading(open.side, 20, color = tint)
            } else Text(when (position) {
                CallerPosition.Checking -> "Checking position…"
                is CallerPosition.Flat -> "No open position"
                else -> "Position unavailable"
            }, Modifier.weight(1f), fontWeight = Strong, fontSize = 14.sp)
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.End) {
                Text("Hyperliquid", fontSize = 13.sp, fontWeight = Strong)
                if (position is CallerPosition.Observed)
                    Text("Checked ${timeLabel(position.observed, "HH:mm:ss")}", color = Muted, fontSize = 12.sp)
            }
        }
        if (open != null) {
            Gap(12.dp)
            PositionMetrics(open)
        }
        post.postedUsd?.let {
            Gap(7.dp)
            Text("Size at post · ${money(it)}", color = Muted, fontSize = 13.sp)
        }
        if (market != null) {
            Gap(12.dp)
            Rule()
            Gap(10.dp)
            MarketComparison(market, position)
        }
    }
}

@Composable
private fun PositionMetrics(position: CallerPosition.Open) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val stack = maxWidth < 235.dp * LocalDensity.current.fontScale
        val fields: List<@Composable () -> Unit> = listOf(
            { Stat("Size", money(position.usd)) },
            { Stat("Leverage", position.leverage?.let { "$it×" } ?: "N/A") },
            { Stat("Entry", exactUsd(position.entry)) },
            { Stat("Unrealized P&L", position.pnl?.let { signed(it, percent = false) } ?: "N/A",
                position.pnl?.let(::changeColor) ?: Muted) },
        )
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (stack) fields.forEach { it() }
            else for (pair in fields.chunked(2)) Row(Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                for (field in pair) Box(Modifier.weight(1f)) { field() }
            }
        }
    }
}

@Composable
private fun ColumnScope.MarketComparison(market: CalloutContext, position: CallerPosition?) {
    market.comparison(position)?.let {
        Text(it, color = PaperWhite, fontWeight = Strong, fontSize = 14.sp, lineHeight = 19.sp)
        Gap(9.dp)
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Label("Pings setups", Modifier.weight(1f))
        market.alignment(position)?.let { Pill(it) }
    }
    val setups = market.setups
    when {
        setups == null -> Body("Unavailable")
        setups.isEmpty() -> Body("None active")
        else -> setups.forEach { plan ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(plan.name, Modifier.weight(1f), fontSize = 14.sp)
                Text(plan.side, color = direction(plan.side), fontSize = 14.sp, fontWeight = Strong)
            }
        }
    }
    Gap(7.dp)
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("${market.symbol} · 24h", Modifier.weight(1f), fontSize = 14.sp)
        Text(market.change?.let { signed(it) } ?: "N/A", color = market.change?.let(::changeColor) ?: Muted,
            fontSize = 14.sp, fontWeight = Strong)
    }
    Gap(10.dp)
    if (market.split != null) AccountSplitMeter(market.split, detailed = true)
    else Body("Account split unavailable")
}
