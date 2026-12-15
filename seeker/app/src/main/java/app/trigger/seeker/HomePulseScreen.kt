package app.trigger.seeker

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun HomePulseScreen(model: TriggerModel) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val pulse = model.pulse
    var order by remember { mutableStateOf(emptyList<String>()) }
    var retry by remember { mutableIntStateOf(0) }
    var now by remember(pulse) { mutableLongStateOf(System.currentTimeMillis()) }
    var help by rememberSaveable { mutableStateOf(false) }
    var listMode by rememberSaveable { mutableStateOf(false) }
    val hasCallouts = pulse?.supportsCallouts == true
    var filter by rememberSaveable(hasCallouts) { mutableStateOf(PulseFilter.All) }
    var selection by rememberSaveable { mutableStateOf<String?>(null) }
    var focus by rememberSaveable { mutableStateOf<Satellite?>(null) }
    val visible = model.page == Page.Home(Tab.Home)
    LaunchedEffect(lifecycle, model.origin, visible, retry) {
        if (visible) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) delay(model.refreshPulse())
        }
    }
    LaunchedEffect(lifecycle, pulse, visible) {
        if (visible && pulse != null) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                now = System.currentTimeMillis()
                delay(pulse.nextChange(now))
            }
        }
    }
    // Keep each symbol in place while browsing. A new visit picks up the latest rank.
    val coins = remember(pulse, order, now) { pulse?.current(now, order).orEmpty() }
    SideEffect { order = coins.map { it.symbol } }
    val pages = coins.chunked(5)
    val pager = rememberPagerState(pageCount = { pages.size.coerceAtLeast(1) })
    val scope = rememberCoroutineScope()
    val selected = coins.find { it.symbol == selection }
    val showCoin: (PulseCoin, Satellite?) -> Unit = { coin, marker ->
        if (!model.busy) {
            focus = marker
            selection = coin.symbol
        }
    }
    LaunchedEffect(selected == null, selection) {
        if (pulse != null && selected == null) selection = null
    }
    Column(Modifier.fillMaxSize()) {
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val stageHeight = maxOf(414.dp, maxHeight - 100.dp)
            val listing = listMode && coins.isNotEmpty()
            Column(Modifier.fillMaxWidth().then(if (listing) Modifier else Modifier.verticalScroll(rememberScrollState()))) {
                PulseHeader(listMode, onSwitch = { listMode = !listMode }, onHelp = { help = true },
                    onExplore = { if (!model.busy) model.home(Tab.Explore) })
                PulseFilters(filter, hasCallouts) { filter = it }
                if (listing) PulseList(coins, filter, showCoin)
                else Box(Modifier.fillMaxWidth().height(stageHeight), contentAlignment = Alignment.Center) {
                    PulseBackdrop()
                    when {
                        coins.isNotEmpty() -> HorizontalPager(pager, Modifier.fillMaxSize()) { page ->
                            PulseStage(pages.getOrNull(page).orEmpty(), filter, showCoin)
                        }
                        model.pulseFailed || pulse != null -> Column(Modifier.padding(horizontal = Pad)) {
                            Empty(if (model.pulseFailed) "Market pulse unavailable" else "Waiting for fresh quotes",
                                "Check your connection or try refreshing in a moment.", IconArt.Market) {
                                Action("Retry", icon = IconArt.Refresh) { retry++ }
                            }
                        }
                        else -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            CircularProgressIndicator(Modifier.size(24.dp), color = PaperWhite, strokeWidth = 2.dp)
                            Gap()
                            Label("Checking markets")
                        }
                    }
                }
            }
        }
        if (pulse != null && pages.isNotEmpty()) {
            PulseFooter(pulse, model.pulseFailed, pager.currentPage, if (listMode) 1 else pages.size,
                onStatus = { if (model.pulseFailed) retry++ else help = true }) {
                scope.launch { pager.scrollToPage(it) }
            }
        }
    }
    if (!visible) return
    if (help) PulseSheet("Market pulse", dismiss = { help = false }) { PulseGuide(pulse) }
    if (selected != null) {
        PulseSheet(selected.symbol, dismiss = { selection = null }, coin = selected) {
            PulseDetails(selected.focused(focus), filter, focus, now, model) { selection = null }
        }
    }
}

@Composable
private fun PulseHeader(listMode: Boolean, onSwitch: () -> Unit, onHelp: () -> Unit, onExplore: () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxWidth().height(52.dp).padding(start = Pad, end = 12.dp)) {
        val scale = LocalDensity.current.fontScale
        val compact = maxWidth < 256.dp * scale + 46.dp
        val showCompass = maxWidth >= 314.dp * scale + 46.dp
        Row(Modifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
            BasicText("Market pulse", Modifier.weight(1f).semantics { heading() }, maxLines = 1,
                style = TextStyle(color = PaperWhite, fontWeight = Strong, letterSpacing = (-.8).sp),
                autoSize = TextAutoSize.StepBased(10.sp, 28.sp, .5.sp))
            if (listMode) TappableIcon(IconArt.Bubbles, "Show bubble map", onClick = onSwitch)
            else TappableIcon(IconArt.ListView, "Show coin list", onClick = onSwitch)
            TappableIcon(IconArt.Info, "How Market pulse works", Muted, onHelp)
            if (compact) TappableIcon(IconArt.Explore, "Explore", onClick = onExplore)
            else Row(Modifier.height(46.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onExplore)
                .padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                if (showCompass) Glyph(IconArt.Explore, 18.dp)
                Text("Explore", fontSize = 14.sp, fontWeight = Strong)
            }
        }
    }
}

@Composable
private fun PulseFilters(filter: PulseFilter, hasCallouts: Boolean, select: (PulseFilter) -> Unit) {
    BoxWithConstraints(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 14.dp)) {
        val scale = LocalDensity.current.fontScale
        val icons = maxWidth >= (if (hasCallouts) 407.dp else 315.dp) * scale
        Row(Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            PulseFilter.entries.filter { hasCallouts || it != PulseFilter.Callouts }.forEach { option ->
                val active = option == filter
                val fill = if (active) PaperWhite else Panel
                val ink = if (active) CanvasBlack else PaperWhite
                val weight = when (option) {
                    PulseFilter.All -> .69f
                    PulseFilter.Callouts -> 1.30f
                    else -> 1.12f
                }
                Box(Modifier.weight(weight)
                    .fillMaxHeight().clip(CircleShape).clickable(role = Role.Tab) { select(option) }
                    .semantics { selected = active }, contentAlignment = Alignment.Center) {
                    Row(Modifier.height(36.dp).fillMaxWidth().background(fill, CircleShape)
                        .padding(horizontal = 4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally),
                        verticalAlignment = Alignment.CenterVertically) {
                        if (icons && option != PulseFilter.All) Glyph(option.icon, 16.dp, ink, 1.8f)
                        BasicText(option.name, maxLines = 1, style = TextStyle(color = ink, fontWeight = Strong),
                            autoSize = TextAutoSize.StepBased(8.sp, 13.sp, .5.sp))
                    }
                }
            }
        }
    }
}

@Composable
private fun PulseFooter(
    pulse: HomePulse, failed: Boolean, page: Int, pages: Int, onStatus: () -> Unit, go: (Int) -> Unit,
) {
    Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(start = Pad, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        val status = when {
            failed -> "Retry signals"
            pulse.partial == setOf("whales") -> "Sampled"
            pulse.partial.isNotEmpty() -> "Partial"
            else -> timeLabel(pulse.updated, "HH:mm:ss")
        }
        Column(Modifier.weight(1f)) {
            Row(Modifier.heightIn(min = 22.dp).clickable(role = Role.Button, onClick = onStatus),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                if (failed) Glyph(IconArt.Refresh, 15.dp, Muted)
                else Box(Modifier.size(6.dp).background(if (pulse.partial.isNotEmpty()) Muted else Up, CircleShape))
                BasicText("24H  ·  $status", style = TextStyle(color = Muted, fontFamily = Mono), maxLines = 1,
                    autoSize = TextAutoSize.StepBased(7.sp, 12.sp, .5.sp))
            }
            Source(compact = true)
        }
        if (pages > 1) {
            TappableIcon(IconArt.Back, "Previous coins") { go((page + pages - 1) % pages) }
            Row(Modifier.semantics { contentDescription = "Page ${page + 1} of $pages" },
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                repeat(pages) { index ->
                    Box(Modifier.height(6.dp).width(if (page == index) 18.dp else 6.dp)
                        .background(if (page == index) PaperWhite else Line, CircleShape))
                }
            }
            TappableIcon(IconArt.Next, "Next coins") { go((page + 1) % pages) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PulseSheet(
    title: String, dismiss: () -> Unit, coin: PulseCoin? = null, body: @Composable ColumnScope.() -> Unit,
) {
    ModalBottomSheet(onDismissRequest = dismiss, containerColor = CanvasBlack, contentColor = PaperWhite,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = Pad)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (coin != null) AssetMark(coin.symbol, 38.dp)
                Heading(title, 26, Modifier.weight(1f))
                TappableIcon(IconArt.Close, "Close", onClick = dismiss)
            }
            Gap(12.dp)
            body()
            Source(compact = true)
            Gap(28.dp)
        }
    }
}

@Composable
private fun ColumnScope.PulseGuide(pulse: HomePulse?) {
    Body("Each page shows up to five coins. Swipe for more coins or tap a bubble for details. Use the list button to compare all coins at once.")
    Gap()
    Heading("How coins rank", 18)
    Gap(6.dp)
    Body("We rank crypto markets by the size of their 24-hour price move in either direction and by 24-hour USD volume. Each percentile counts equally. Ties go in ticker order. Coins keep their places while you browse.")
    Gap()
    Heading("Reading the bubbles", 18)
    Gap(6.dp)
    Body("The ring shows the share of sampled accounts that are long (green L) or short (red S). Each account counts once per exchange, regardless of position size. A split needs 3 or more accounts observed within 5 minutes. Coverage is limited.")
    Gap(8.dp)
    Body("The signed percentage shows the 24-hour move. The small bubbles show signals. An upward arrow means long or bullish, a downward arrow means short or bearish. Mixed news has no arrow.")
    Gap()
    for (kind in PulseFilter.entries.drop(1)) {
        if (kind == PulseFilter.Callouts && pulse?.supportsCallouts != true) continue
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Glyph(kind.icon, 20.dp)
            Heading(kind.name, 16)
        }
        Gap(5.dp)
        Body(when (kind) {
            PulseFilter.Whales -> "Largest sampled long and short per coin at $25,000 or more on Phoenix or Hyperliquid. Observations expire after two minutes. Coverage is limited."
            PulseFilter.News -> "Ticker-specific readings from the last 24 hours. Headlines and AI summaries can disagree."
            PulseFilter.Callouts -> "The megaphone counts recent Pump.fun posts via Tailgate. Account checks show the author’s current Hyperliquid position. It may have changed since the post."
            else -> "Tap a setup to review its entry, target and stop. The Trade button opens a separate manual ticket."
        })
        Gap()
    }
    if (pulse != null) {
        Rule()
        Gap()
        Body("Updated ${timeLabel(pulse.updated)}")
        if (pulse.partial.isNotEmpty()) Body("Partial coverage · ${pulse.partial.joinToString()}")
    }
}

@Composable
private fun ColumnScope.PulseDetails(
    coin: PulseCoin, filter: PulseFilter, focus: Satellite?, now: Long, model: TriggerModel, dismiss: () -> Unit,
) {
    val symbol = coin.symbol
    Heading(money(coin.price), 31)
    Text((coin.change?.let { signed(it) } ?: "N/A") + " · 24h",
        color = coin.change?.let(::changeColor) ?: Muted, fontSize = 16.sp, fontWeight = Strong)
    coin.volume?.let { Body("24h volume · " + if (it == 0.0) "$0" else compact(it)) }
    coin.split?.let {
        Gap(12.dp)
        AccountSplitMeter(it, detailed = true)
    }
    coin.sampleStatus?.let { Body("Long / short · ${it.description}") }
    Gap()
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val scale = LocalDensity.current.fontScale
        val stack = maxWidth < (215 + symbol.length * 11).dp * scale
        val buttons: @Composable (Modifier, Modifier) -> Unit = { chart, trade ->
            Action("Chart", chart, bright = false, icon = IconArt.Market, enabled = !model.busy) {
                dismiss()
                model.chooseMarket(symbol)
            }
            Action("Trade $symbol", trade, enabled = !model.busy,
                icon = IconArt.Trade.takeIf { stack || symbol.length <= 4 && scale <= 1.15f }) {
                dismiss()
                model.openPulseTicket(symbol)
            }
        }
        if (stack) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            buttons(Modifier.fillMaxWidth(), Modifier.fillMaxWidth())
        } else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            buttons(Modifier.weight(1f), Modifier.weight(1.38f))
        }
    }
    LinkRow("View $symbol positions", art = IconArt.Positions) {
        if (!model.busy) {
            dismiss()
            model.chooseMarket(symbol, Tab.Positions)
        }
    }
    val sections = coin.sections(filter, focus)
    val unavailable = coin.unavailable(filter, model.pulse?.partial.orEmpty())
    if (sections.isEmpty() && (unavailable.isEmpty() || model.pulseFailed)) Body(when {
        model.pulseFailed -> "Signal updates are unavailable. Retry from Market pulse."
        filter == PulseFilter.Whales -> "No fresh $25,000+ positions in the sample."
        filter == PulseFilter.News -> "No fresh news for $symbol in the last 24 hours."
        filter == PulseFilter.Setups -> "No active setups for $symbol right now."
        filter == PulseFilter.Callouts -> "No recent $symbol callouts in this sample."
        else -> "No fresh signals for $symbol right now."
    })
    for (section in sections) key(section) {
        Rule()
        Gap(12.dp)
        when (section) {
            PulseFilter.Whales -> PulseWhales(coin, now) {
                if (!model.busy) {
                    dismiss()
                    model.chooseMarket(symbol, Tab.CopyTrade)
                }
            }
            PulseFilter.News -> PulseNews(coin, now) {
                if (!model.busy) {
                    dismiss()
                    model.openNews(symbol)
                }
            }
            PulseFilter.Setups -> PulseSetups(coin, model.busy) { target ->
                dismiss()
                model.resolve(target, details = true)
            }
            PulseFilter.Callouts -> {
                Label("Pump.fun · Unverified posts")
                CalloutPost(coin.callouts.first(), now, model.origin)
                LinkRow("All $symbol callouts (${coin.calloutCount})") {
                    if (!model.busy) {
                        dismiss()
                        model.open(Page.Callouts(symbol))
                    }
                }
            }
            PulseFilter.All -> Unit
        }
    }
    if (unavailable.isNotEmpty() && !model.pulseFailed) {
        Body("Data unavailable · ${unavailable.joinToString { it.name }}")
    }
}

@Composable
private fun PulseWhales(coin: PulseCoin, now: Long, open: () -> Unit) {
    Label("Whales · $25,000+ sample")
    coin.whales.forEach { position ->
        Row(Modifier.fillMaxWidth().padding(vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically) {
            Glyph(IconArt.Whale, 24.dp, direction(position.side))
            Column(Modifier.weight(1f)) {
                Text("${position.side} · ${money(position.usd)}", fontWeight = Strong,
                    color = direction(position.side))
                Body("${position.venue} · ${ageLabel(now, position.observed)}")
            }
        }
    }
    LinkRow("View ${coin.symbol} in Copy Trade", onClick = open)
}

@Composable
private fun PulseNews(coin: PulseCoin, now: Long, open: () -> Unit) {
    val context = LocalContext.current
    var expanded by rememberSaveable(coin.symbol) { mutableStateOf(false) }
    Label("News · 24 hours")
    val headlines = if (expanded) coin.news else coin.news.take(1)
    for (story in headlines) key(story.id, story.url) {
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Read source") {
            context.browse(story.url)
        }.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(story.tone.name + if (story.insight) " · AI summary" else "",
                    color = story.tone.side?.let(::direction) ?: Muted, fontWeight = Strong, fontSize = 13.sp)
                Text(story.title, fontWeight = Strong, fontSize = 16.sp, lineHeight = 21.sp)
                Body("${story.source} · ${ageLabel(now, story.at)}")
            }
            Glyph(IconArt.UpRight, 18.dp, Muted)
        }
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        if (coin.news.size > 1) {
            Text(if (expanded) "Show less" else "Show ${coin.news.size - 1} more",
                Modifier.weight(1f).clickable(role = Role.Button) { expanded = !expanded }.padding(vertical = 15.dp),
                fontSize = 14.sp, fontWeight = Strong)
        }
        Row(Modifier.weight(1.3f).clickable(role = Role.Button, onClick = open).padding(vertical = 15.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp, if (coin.news.size > 1) Alignment.End else Alignment.Start)) {
            Text("All ${coin.symbol} news", Modifier.weight(1f, fill = false), fontSize = 14.sp, fontWeight = Strong)
            Glyph(IconArt.Next, 16.dp, Muted)
        }
    }
}

@Composable
private fun PulseSetups(coin: PulseCoin, busy: Boolean, open: (SignalTarget) -> Unit) {
    Label("Available setups")
    for (item in coin.setups) key(item.destination) {
        Row(Modifier.fillMaxWidth().clickable(enabled = !busy, role = Role.Button,
            onClickLabel = "View setup details") { open(item.destination) }.padding(vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Column(Modifier.weight(1f)) {
                Text("${item.side} · ${item.name}", fontWeight = Strong, color = direction(item.side))
                val levels = item.levels
                Body("Entry $${priceInput(levels.entry)} · Target $${priceInput(levels.target)} · Stop $${priceInput(levels.stop)}", PaperWhite)
                Body("Expires ${timeLabel(item.expires)}")
            }
            Glyph(IconArt.Next, 18.dp, Muted)
        }
    }
}
