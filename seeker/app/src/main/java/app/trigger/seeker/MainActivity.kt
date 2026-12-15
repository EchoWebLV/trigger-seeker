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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.graphics.graphicsLayer
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.solanamobile.seekerconnect.compose.SeekerConnectDialogs
import kotlinx.coroutines.delay

class MainActivity : ComponentActivity() {
    private val model by viewModels<TriggerModel>()
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            SystemBarStyle.dark(android.graphics.Color.TRANSPARENT))
        if (savedInstanceState == null) handleShortcut(intent)
        setContent { TriggerTheme { App(model) } }
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShortcut(intent)
    }

    private fun handleShortcut(intent: Intent) {
        if (intent.action == OPEN_ALERT) {
            model.openNotification(intent.getStringExtra("generation"), intent.getStringExtra("alertId"))
        } else if (intent.action == OPEN_SHORTCUT) {
            model.openShortcut(intent.getStringExtra("generation"), intent.getStringExtra("symbol"),
                intent.getStringExtra("setup"), intent.getStringExtra("signal"))
        }
    }
}

@Composable
private fun App(model: TriggerModel) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val notices = remember { SnackbarHostState() }
    var intro by rememberSaveable { mutableStateOf(true) }
    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            model.refresh()
            while (true) {
                delay(15_000)
                model.refresh(periodic = true)
            }
        }
    }
    LaunchedEffect(Unit) {
        model.messages.collect {
            notices.currentSnackbarData?.dismiss()
            notices.showSnackbar(it, duration = SnackbarDuration.Short)
        }
    }
    LaunchedEffect(Unit) {
        if (intro) {
            delay(1_120)
            intro = false
        }
    }
    BackHandler(enabled = model.canBack) { model.back() }
    Box(Modifier.fillMaxSize().background(CanvasBlack).windowInsetsPadding(WindowInsets.safeDrawing).imePadding()) {
        Column(Modifier.align(Alignment.TopCenter).widthIn(max = 680.dp).fillMaxSize()) {
            TopBar(model)
            key(model.origin, model.screenGeneration) {
                // Saved navigation and social drafts always belong to exactly one account.
                // The transient ticket below is held outside their state holder.
                val holder = key(model.user?.id, model.user?.address) { rememberSaveableStateHolder() }
                Box(Modifier.weight(1f)) {
                    AnimatedContent(model.page, transitionSpec = {
                        (fadeIn(tween(190)) + slideInHorizontally { it / 22 }) togetherWith fadeOut(tween(120))
                    }, label = "navigation") { page ->
                        // A trade form is scoped to one visit. Only the account-scoped attempt
                        // survives navigation or process death, never an old preview or its amount.
                        if (page is Page.Trade) {
                            if (!intro) Content(model, page)
                            return@AnimatedContent
                        }
                        val key = when (page) {
                            is Page.Home -> when (page.tab) {
                                Tab.Home -> page.tab.name
                                Tab.Profile -> page.tab.name + model.user?.id
                                else -> page.tab.name + model.symbol
                            }
                            is Page.Trader -> "user-" + page.user.id
                            is Page.Thesis -> "post-" + page.post.discussion.id
                            is Page.Strategy -> "setup-" + page.setup.discussion.id +
                                if (page.pinSignal) "-${page.setup.signalId}" else ""
                            is Page.History -> "history-" + page.setup.discussion.id
                            is Page.Details -> "position-" + page.position.id
                            is Page.Exit -> "exit-" + page.alert.id
                            is Page.Callouts -> "callouts-" + page.symbol
                            else -> page.javaClass.name + model.symbol
                        }
                        holder.SaveableStateProvider(key) {
                            Box(Modifier.fillMaxSize().background(CanvasBlack)) {
                                if (!intro || page == Page.Home(Tab.Home)) Content(model, page)
                            }
                        }
                    }
                }
            }
            val page = model.page
            if (page is Page.Home) Tabs(page.tab) { if (!model.busy) model.home(it) }
        }
        if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp), color = PaperWhite, trackColor = Line)
        SnackbarHost(notices, Modifier.align(Alignment.BottomCenter).padding(bottom = 78.dp))
        if (model.authPrompt) AuthDialog(model)
        model.fundsPanel?.let { FundsDialog(model, it) }
        SeekerConnectDialogs(model.dialogs)
        AnimatedVisibility(intro, exit = fadeOut(tween(300)), modifier = Modifier.fillMaxSize()) { Intro() }
    }
}

@Composable
private fun Content(model: TriggerModel, page: Page) {
    val room = model.room
    when (page) {
        Page.Settings -> SettingsScreen(model)
        Page.Markets -> MarketsScreen(model)
        Page.News -> NewsScreen(model)
        is Page.Callouts -> CalloutsScreen(model, page)
        Page.Inbox -> AlertsScreen(model)
        is Page.Exit -> ExitScreen(model, page.alert)
        Page.Write -> WriteScreen(model)
        Page.People -> PeopleScreen(model)
        is Page.History -> ReplayScreen(model, page.setup)
        is Page.Trader -> ProfileScreen(model, page.user)
        is Page.Strategy -> ThreadScreen(model, setup = page.displaySetup(room, System.currentTimeMillis()))
        is Page.Thesis -> {
            val id = page.post.discussion.id
            val post = room?.takeIf { it.market.symbol == page.post.symbol }?.posts?.find { it.discussion.id == id }
                ?: model.profiles[page.post.author.id]?.posts?.find { it.discussion.id == id } ?: page.post
            ThreadScreen(model, post = post)
        }
        is Page.Details -> {
            val p = page.position
            PositionScreen(model, p.latestDetails(room?.positions.orEmpty(), model.profiles[p.author.id]?.positions.orEmpty()))
        }
        is Page.Trade -> TradeScreen(model, page)
        is Page.Home -> when {
            page.tab == Tab.Home && model.origin.isBlank() -> SettingsScreen(model, onboarding = true)
            page.tab == Tab.Home -> HomePulseScreen(model)
            page.tab == Tab.Profile -> ProfileScreen(model, model.user)
            page.tab == Tab.Explore -> OpportunitiesScreen(model)
            page.tab == Tab.CopyTrade -> CopyTradeScreen(model)
            room == null && model.failure == null -> Loading()
            room == null -> SettingsScreen(model, onboarding = true)
            page.tab == Tab.Market -> MarketScreen(model, room)
            page.tab == Tab.Theses -> ThesesScreen(model, room)
            else -> PositionsScreen(model, room)
        }
    }
}

@Composable
private fun TopBar(model: TriggerModel) {
    val page = model.page
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(start = if (page is Page.Home) Pad else 6.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        if (page is Page.Home) {
            // Drop captions before compromising touch targets. Old servers
            // keep their original layout without the Callouts destination.
            BoxWithConstraints(Modifier.weight(1f)) {
                val scale = LocalDensity.current.fontScale
                val callouts = model.pulse?.supportsCallouts == true
                val width = if (callouts) maxWidth - (16.dp + 56.dp * scale) else maxWidth
                val full = width >= 106.dp + 155.dp * scale
                val wordmark = width >= 104.dp + 110.dp * scale
                val compact = callouts && width < 93.dp + 40.dp * scale
                val icons = when {
                    !callouts -> if (full) width >= 129.dp + 155.dp * scale
                        else !wordmark || width >= 127.dp + 110.dp * scale
                    full -> width >= 152.dp + 155.dp * scale
                    wordmark -> width >= 150.dp + 110.dp * scale
                    else -> width >= 139.dp + 40.dp * scale
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    if (wordmark) Brand() else Mark()
                    Spacer(Modifier.weight(1f))
                    FeedButton("News", IconArt.News, compact, icons, !model.busy) { model.openNews() }
                    if (callouts) FeedButton("Callouts", IconArt.Callouts, compact, icons, !model.busy) {
                        model.open(Page.Callouts())
                    }
                    ProfileButton(model, page.tab == Tab.Profile, full)
                }
            }
            Box {
                TappableIcon(IconArt.Bell, "Alerts") { model.open(Page.Inbox) }
                if (model.hasUnread) Box(Modifier.align(Alignment.TopEnd).padding(10.dp).size(7.dp)
                    .background(PaperWhite, CircleShape))
            }
            TappableIcon(IconArt.Settings, "Settings") { model.open(Page.Settings) }
        } else {
            TappableIcon(IconArt.Back, "Back") { model.back() }
            val title = when (page) {
                Page.Settings -> "Settings"
                Page.Markets -> "Markets"
                Page.News -> "News"
                is Page.Callouts -> "Callouts"
                Page.Inbox -> "Alerts"
                is Page.Exit -> "${page.alert.symbol} exit"
                Page.People -> "Participants"
                is Page.History -> "30-day replay"
                Page.Write -> "New thesis"
                is Page.Trader -> "Profile"
                is Page.Strategy -> "${model.symbol} setup"
                is Page.Thesis -> "${page.post.symbol} thesis"
                is Page.Details -> "${page.position.symbol} position"
                is Page.Trade -> if (page.source == null) "Trade ${model.symbol}" else "Copy ${model.symbol} · ${page.source.side}"
            }
            Text(title, Modifier.weight(1f), fontSize = 19.sp, fontWeight = Strong)
            if (page == Page.News) {
                TappableIcon(IconArt.Positions, "Positions", Muted) {
                    if (!model.busy) model.chooseMarket(model.news.selected ?: model.symbol, Tab.Positions)
                }
                TappableIcon(IconArt.Refresh, "Refresh news", Muted) { model.refreshNews(force = true) }
            } else if (page !is Page.Callouts && page != Page.Settings && page !is Page.Trade && page != Page.Write)
                TappableIcon(IconArt.Refresh, "Refresh", Muted) { model.refresh() }
        }
    }
}

@Composable
private fun FeedButton(title: String, icon: IconArt, compact: Boolean, icons: Boolean, enabled: Boolean,
    open: () -> Unit) {
    Row(Modifier.sizeIn(minWidth = 46.dp, minHeight = 46.dp).clip(CircleShape)
        .clickable(enabled = enabled, role = Role.Button, onClick = open)
        .semantics { if (compact) contentDescription = title }
        .padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically) {
        if (compact || icons) Glyph(icon, if (compact) 22.dp else 18.dp)
        if (!compact) Text(title, fontSize = 14.sp, fontWeight = Strong)
    }
}

@Composable
private fun ProfileButton(model: TriggerModel, profile: Boolean, caption: Boolean) {
    Row(Modifier.sizeIn(minWidth = 46.dp, minHeight = 46.dp).clip(CircleShape)
        .clickable(enabled = !model.busy, role = Role.Button) { model.home(Tab.Profile) }
        .semantics { if (!caption) contentDescription = "Profile" }
        .padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically) {
        val account = model.user
        if (account == null) Glyph(IconArt.Profile, 18.dp)
        else Avatar(account, 23.dp)
        if (caption) Text("Profile", fontSize = 14.sp, color = if (profile) PaperWhite else Muted, fontWeight = Strong)
    }
}

@Composable
private fun Tabs(active: Tab, onTab: (Tab) -> Unit) {
    val haptic = LocalHapticFeedback.current
    Rule()
    Row(Modifier.fillMaxWidth()) {
        listOf(Tab.Home, Tab.Market, Tab.Theses, Tab.CopyTrade, Tab.Positions).forEach { tab ->
            val selected = active == tab || active == Tab.Explore && tab == Tab.Home
            val tint by animateColorAsState(if (selected) PaperWhite else Color(0xFF909090), tween(175))
            Column(Modifier.weight(1f).clickable(role = Role.Tab) {
                haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                onTab(tab)
            }.semantics { this.selected = selected }
                .padding(top = 11.dp, bottom = 9.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Glyph(when (tab) {
                    Tab.Home -> IconArt.Home
                    Tab.Market -> IconArt.Market
                    Tab.Explore -> IconArt.Explore
                    Tab.Theses -> IconArt.Voices
                    Tab.CopyTrade -> IconArt.Copy
                    Tab.Positions -> IconArt.Positions
                    Tab.Profile -> IconArt.Profile
                }, 23.dp, tint, if (selected) 2f else 1.6f)
                Gap(4.dp)
                Text(tab.title, color = tint, fontSize = 12.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    lineHeight = 14.sp, fontWeight = if (selected) Strong else FontWeight.Normal)
            }
        }
    }
}

@Composable
private fun Intro() {
    val motion = remember { Animatable(0f) }
    LaunchedEffect(Unit) { motion.animateTo(1f, tween(910, easing = FastOutSlowInEasing)) }
    Box(Modifier.fillMaxSize().background(CanvasBlack).clickable(enabled = false) {}, contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Mark(90.dp, motion.value)
            Gap(17.dp)
            Text("Trigger", Modifier.graphicsLayer {
                alpha = ((motion.value - .4f) * 2f).coerceIn(0f, 1f)
                translationY = 26 * (1f - motion.value)
            }, fontSize = 38.sp, fontWeight = FontWeight.Bold, letterSpacing = (-1.6).sp)
        }
    }
}

@Composable
fun Loading() {
    val sweep by rememberInfiniteTransition(label = "market loading").animateFloat(-.4f, 1.4f,
        infiniteRepeatable(tween(1400, easing = LinearEasing)), label = "loading sweep")
    Column(Modifier.fillMaxSize().padding(Pad).semantics { contentDescription = "Loading market" }) {
        Canvas(Modifier.fillMaxWidth().height(380.dp)) {
            val x = size.width * sweep
            val shade = Brush.linearGradient(listOf(Panel, Line, Panel),
                start = Offset(x - size.width / 2, 0f), end = Offset(x + size.width / 2, 0f))
            listOf(Triple(0f, .4f, 34f), Triple(58f, .72f, 55f), Triple(126f, .32f, 19f),
                Triple(178f, 1f, 190f)).forEach { (top, width, height) ->
                drawRoundRect(shade, Offset(0f, top.dp.toPx()), androidx.compose.ui.geometry.Size(
                    size.width * width, height.dp.toPx()), androidx.compose.ui.geometry.CornerRadius(10.dp.toPx()))
            }
        }
        Gap()
        Label("Updating market")
    }
}
