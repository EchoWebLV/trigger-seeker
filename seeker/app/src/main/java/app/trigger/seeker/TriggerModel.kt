package app.trigger.seeker

import android.app.Application
import android.app.NotificationManager
import android.content.Intent
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.referentialEqualityPolicy
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.withResumed
import com.solanamobile.seekerconnect.DappIdentity
import com.solanamobile.seekerconnect.SeekerConnect
import com.solanamobile.seekerconnect.SeekerConnectConfig
import com.solanamobile.seekerconnect.SeekerConnectException
import com.solanamobile.seekerconnect.android.MwaSeekerLink
import com.solanamobile.seekerconnect.compose.SeekerConnectDialogState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.IOException
import java.util.Base64
import java.util.concurrent.TimeoutException

enum class Tab(val title: String) {
    Home("Home"), Market("Market"), Explore("Explore"), Theses("Theses"), CopyTrade("Copy Trade"),
    Positions("Positions"), Profile("Profile")
}

sealed interface Page {
    data class Home(val tab: Tab) : Page
    data object Settings : Page
    data object Markets : Page
    data object News : Page
    data class Callouts(val symbol: String? = null) : Page
    data object Inbox : Page
    data class Exit(val alert: Alert) : Page
    data object Write : Page
    data object People : Page
    data class Trader(val user: User) : Page
    data class Strategy(val setup: Setup, val pinSignal: Boolean = false) : Page
    data class History(val setup: Setup) : Page
    data class Thesis(val post: Post) : Page
    data class Details(val position: Position) : Page
    data class Trade(
        val setup: Setup?, val source: CopySource? = null,
        val startPhoenix: Boolean = true, val newsAmount: Int? = null,
    ) : Page {
        init {
            require(setup == null || source == null)
            require(newsAmount == null || (setup != null && newsAmount in newsSizes))
        }
    }
}

internal fun launchPages(recoverOrder: Boolean): List<Page> = buildList {
    add(Page.Home(Tab.Home))
    if (recoverOrder) add(Page.Trade(null))
}

internal fun Page.signalRoot(details: Boolean = true) =
    if (this == Page.Home(Tab.Explore) || details && this == Page.Home(Tab.Home)) this else Page.Home(Tab.Market)

// A profile can open a position or thesis outside the selected market's room.
internal fun Page.profileToRefresh(symbol: String, viewer: String?): String? = when (this) {
    is Page.Home -> viewer.takeIf { tab == Tab.Profile }
    is Page.Trader -> user.id
    is Page.Thesis -> post.author.id.takeIf { post.symbol != symbol }
    is Page.Details -> position.author.id.takeIf { position.symbol != symbol }
    else -> null
}

// Anonymous paper inputs can stay in their existing composition while a first
// guest account is created. The sign-in prompt never resumes a review or submit.
internal fun Page.keepGuestInputs(before: User?, after: User?, sameOrigin: Boolean) =
    this is Page.Trade && sameOrigin && before == null && after?.wallet == false

// Only anonymous or guest draft fields can cross a deliberate first wallet sign-in.
// Wallet-to-wallet transitions and all server changes discard the entire ticket.
internal fun Page.keepLiveDraft(before: User?, after: User?, sameOrigin: Boolean) =
    this is Page.Trade && sameOrigin && before?.wallet != true && after?.wallet == true

internal class FundsPanel(private val draft: TicketDraft?, val action: FundsAction?) {
    val inTicket get() = draft != null
    val sizingUsd get() = draft?.sizingUsd
    var review by mutableStateOf<FundsPreview?>(null)
}

// Market prices are public, but only within the server that supplied them.
internal fun List<Market>.forServer(origin: String, nextOrigin: String): List<Market> =
    if (origin == nextOrigin) this else emptyList()

// Every scan needs current quotes for symbols outside the selected room.
// Manual refresh, polling and News share the same in-flight scan.
internal fun CoroutineScope.startOpportunityScan(
    pending: Job?, refreshQuotes: () -> Unit, scan: suspend () -> Unit,
): Job {
    if (pending?.isActive == true) return pending
    refreshQuotes()
    return launch { scan() }
}

internal fun interruptedWalletLogin(e: Exception) = when (e) {
    is ServerError -> false
    is IOException, is TimeoutException -> true
    is SeekerConnectException -> e.code == SeekerConnectException.Code.ASSOCIATION_FAILED ||
        e.code == SeekerConnectException.Code.SESSION_CLOSED
    else -> false
}

// Only the latest tap may navigate. Ignore a late result even from a fetch
// that did not respond to cancellation until its network call returned.
internal class NotificationNavigation(private val scope: CoroutineScope) {
    private var pending: Job? = null

    fun cancel() {
        pending?.cancel()
        pending = null
    }

    fun resolve(id: String?, fetch: suspend () -> List<Alert>?, receive: (Alert?) -> Unit) {
        cancel()
        if (id == null) return
        pending = scope.launch {
            val fresh = fetch() ?: return@launch
            ensureActive()
            receive(fresh.singleOrNull { it.id == id })
        }
    }
}

class TriggerModel(application: Application) : AndroidViewModel(application) {
    private val context: Application get() = getApplication()
    private val store = Store(context)
    private var service = store.client()
    private val notices = Channel<String>(Channel.BUFFERED)
    val messages = notices.receiveAsFlow()
    val dialogs = SeekerConnectDialogState()
    fun notice(message: String) { notices.trySend(message) }
    var session by mutableStateOf(store.session)
        private set
    internal var screenGeneration by mutableIntStateOf(0)
        private set
    var origin by mutableStateOf(service.origin)
        private set
    internal var news by mutableStateOf(NewsReader(origin, viewModelScope))
        private set
    internal var bookmarks by mutableStateOf(store.bookmarks())
        private set
    private var newsScanAfter = 0L
    private var marketJob: Job? = null
    var room by mutableStateOf(store.lastChart())
        private set
    var markets by mutableStateOf(emptyList<Market>())
        private set
    internal var pulse by mutableStateOf<HomePulse?>(null)
        private set
    internal var pulseFailed by mutableStateOf(false)
        private set
    var symbol by mutableStateOf(room?.market?.symbol ?: "SOL")
        private set
    private var chartRange by mutableStateOf(ChartRange(store.range))
    val range get() = chartRange.displayed
    val pendingRange get() = chartRange.requested.takeIf { it != range }
    internal var attempt by mutableStateOf(store.lastAttempt(origin, session?.user), referentialEqualityPolicy())
        private set
    internal var funds by mutableStateOf(store.fundsSession(service, session?.user))
        private set
    internal var fundsError by mutableStateOf<String?>(null)
    internal var fundsPanel by mutableStateOf<FundsPanel?>(null)
        private set
    var awaitingWallet by mutableStateOf(false)
        private set
    var alerts by mutableStateOf(emptyList<Alert>())
        private set
    var lastSeen by mutableLongStateOf(store.lastSeen)
        private set
    var notifying by mutableStateOf(store.notifications && context.canNotify())
        private set
    var lockScreenSignals by mutableStateOf(store.lockScreenSignals)
        private set
    var opportunities by mutableStateOf<Opportunities?>(null)
        private set
    internal var copies by mutableStateOf<CopyFeed?>(null)
        private set
    internal var copyError by mutableStateOf<String?>(null)
        private set
    internal var loadingCopies by mutableStateOf(false)
        private set
    private var copyJob: Job? = null
    private var copyStarted = 0L
    var feedError by mutableStateOf<String?>(null)
        private set
    var scanning by mutableStateOf(false)
        private set
    var fetching by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var failure by mutableStateOf<String?>(null)
        private set
    var replay by mutableStateOf<Replay?>(null)
        private set
    var replayError by mutableStateOf<String?>(null)
        private set
    internal val profileErrors = mutableStateMapOf<String, String>()
    var authPrompt by mutableStateOf(false)
    val profiles = mutableStateMapOf<String, Profile>()
    private var history by mutableStateOf(initialPages())
    private fun initialPages() = launchPages(attempt?.let { it.signature == null } == true)
    val page get() = history.last()
    private val ticketVisit = TicketVisit().apply { open(page, symbol, room?.market) }
    internal fun ticketDraft(visit: Page.Trade) = ticketVisit.current(visit, symbol)

    private fun viewedMarket() = attempt?.takeIf { funds?.canReopen(it) == true }

    private fun navigate(pages: List<Page>, sessionChanged: Boolean = false, addingTo: HoldingKey? = null) {
        history = pages
        if (fundsPanel?.inTicket == true) fundsPanel = null
        ticketVisit.open(page, symbol, room?.market, reopening = !sessionChanged && viewedMarket() != null,
            addingTo = addingTo)
    }

    val canBack get() = history.size > 1 || page != Page.Home(Tab.Home)
    val user get() = session?.user
    val hasUnread get() = alerts.any { it.time > lastSeen }
    private var quoteTimeout: Job? = null
    private var freshUntil by mutableLongStateOf(0L)
    val fresh get() = failure == null && SystemClock.elapsedRealtime() < freshUntil &&
        room?.hasFreshQuote(System.currentTimeMillis()) == true

    private fun receiveRoom(next: Room) {
        quoteTimeout?.cancel()
        room = next
        val remaining = minOf(60_000L, next.quoteLifetime(System.currentTimeMillis()))
        freshUntil = SystemClock.elapsedRealtime() + remaining
        // Recompose actions at expiry even if no subsequent network response arrives.
        quoteTimeout = viewModelScope.launch {
            delay(remaining)
            freshUntil = 0L
        }
    }
    private var feedJob: Job? = null
    private var polling: Job? = null
    private val notificationNavigation = NotificationNavigation(viewModelScope)
    private val profileJobs = mutableMapOf<String, Job>()
    private var wallet = makeWallet()
    private fun makeWallet() = SeekerConnect(
        SeekerConnectConfig(DappIdentity("Trigger", origin.ifBlank { LOCAL }, "favicon.ico")),
        MwaSeekerLink(context), presenter = dialogs,
    )

    fun back() {
        if (busy) return
        notificationNavigation.cancel()
        if (history.size > 1) {
            navigate(history.dropLast(1))
            page.profileToRefresh(symbol, user?.id)?.let(::fetchProfile)
            (page as? Page.Exit)?.let { fetchExit(it, entering = true) }
            if (page == Page.Home(Tab.Explore)) fetchOpportunities()
            if (page == Page.Home(Tab.CopyTrade)) fetchCopies()
        } else home(Tab.Home)
    }

    fun home(tab: Tab) {
        notificationNavigation.cancel()
        navigate(listOf(Page.Home(tab)))
        if (tab == Tab.Explore) fetchOpportunities()
        if (tab == Tab.CopyTrade) fetchCopies()
        page.profileToRefresh(symbol, user?.id)?.let(::fetchProfile)
    }

    fun open(item: Page) {
        if (page == item) return
        notificationNavigation.cancel()
        navigate(history + item)
        item.profileToRefresh(symbol, user?.id)?.let(::fetchProfile)
        when (item) {
            Page.Inbox -> markSeen()
            is Page.Exit -> fetchExit(item, entering = true)
            Page.Markets -> fetchMarkets()
            is Page.History -> loadReplay(item)
            else -> Unit
        }
    }

    internal fun openNews(market: String? = null, calendar: Boolean = false) {
        if (busy) return
        news.section = if (calendar) NewsSection.Calendar else NewsSection.Latest
        news.readyOnly = false
        news.assets.clear()
        news.select(market)
        open(Page.News)
    }

    // One foreground scan serves all stories and scopes. Switching filters or
    // resuming the activity cannot start another scan inside this interval.
    internal fun refreshNews(force: Boolean = false): Long {
        if (page != Page.News || busy && force) return 30_000L
        if (force) news.current.refresh(force = true)
        if (news.section == NewsSection.Calendar) return 30_000L
        val now = SystemClock.elapsedRealtime()
        if (!force && now < newsScanAfter) return newsScanAfter - now
        newsScanAfter = now + 30_000L
        fetchOpportunities()
        return 30_000L
    }

    internal fun bookmark(story: Story, generation: Int) {
        if (busy || page != Page.News || generation != screenGeneration) return
        if (bookmarks.any { it.id == story.id }) {
            bookmarks = bookmarks.filterNot { it.id == story.id }
            notice("Removed from Saved")
        } else {
            bookmarks = listOf(story.copy(cached = true, expiresAt = null)) + bookmarks
            notice("Saved on this device")
        }
        store.saveBookmarks(bookmarks)
    }

    private fun onNewsScreen(card: NewsCard, generation: Int) = page == Page.News &&
        generation == screenGeneration && news.section == card.section && news.selected == card.scope &&
        (news.readyOnly && news.section != NewsSection.Saved) == card.readyOnly

    private fun currentCard(card: NewsCard, generation: Int): Boolean {
        if (busy || !onNewsScreen(card, generation)) return false
        val scan = opportunities.takeIf { feedError == null }
        if (card in news.cards(newsQuotes(markets, room), scan, System.currentTimeMillis(), bookmarks)) return true
        notice("This card changed. Check the latest story and setup.")
        return false
    }

    internal fun reviewNews(card: NewsCard, generation: Int, details: Boolean = true) {
        val item = card.opportunity ?: return
        if (!currentCard(card, generation)) return
        val live = card.market?.canReviewPhoenix(item.setup, System.currentTimeMillis()) == true
        resolve(item.destination(), details = details, phoenix = !details && live,
            newsAmount = card.usd.takeUnless { details })
    }

    internal fun paperNews(card: NewsCard, generation: Int) {
        val item = card.opportunity ?: return
        if (!currentCard(card, generation)) return
        if (attempt != null) {
            if (viewedMarket() != null) return resolve(item.destination(), phoenix = false, newsAmount = card.usd)
            open(Page.Trade(null, startPhoenix = false))
            return notice("Check the previous order before trading again.")
        }
        // Sign-in never resumes a submission. The reader must tap the refreshed
        // card from the new session, even when continuing as a guest.
        signedIn {
            runAction { api ->
                val response = paperReceipt { api.post("paper", *card.paperFields()) }
                if (api != service || !onNewsScreen(card, generation)) return@runAction
                require(!(response?.opt("id") as? String).isNullOrBlank()) {
                    "Couldn’t confirm the trade. Check ${item.symbol} Positions before retrying."
                }
                busy = false
                chooseMarket(item.symbol, Tab.Positions)
                notice("Public ${item.symbol} paper ${item.setup.side.lowercase()} opened in Positions")
            }
        }
    }

    internal fun watchNews(card: NewsCard, generation: Int) {
        val thread = card.watchId ?: return
        if (!currentCard(card, generation) || thread in room?.watching.orEmpty()) return
        write("watch", "thread" to thread, "enabled" to true) {
            if (onNewsScreen(card, generation)) {
                room = room?.copy(watching = room?.watching.orEmpty() + thread)
                notice("Watching ${card.symbol} Breakout. Alerts appear in your inbox.")
            }
        }
    }

    fun selectMarket(next: String) {
        if (history.getOrNull(history.lastIndex - 1) == Page.News && !busy) {
            news.select(next)
            back()
            return
        }
        val prior = history.getOrNull(history.lastIndex - 1) as? Page.Home
        chooseMarket(next, if (prior?.tab == Tab.CopyTrade) Tab.CopyTrade else Tab.Market)
    }

    fun chooseMarket(next: String, tab: Tab = Tab.Market) {
        if (busy || !next.matches(Regex("[A-Z0-9]{1,16}"))) return
        if (next != symbol) {
            clearCopies()
            symbol = next
            room = null
            chartRange = ChartRange("1D")
            failure = null
        }
        home(tab)
        refresh()
    }

    fun changeRange(value: String) {
        if (value == chartRange.requested || value !in ranges) return
        chartRange = chartRange.copy(requested = value)
        refresh()
    }

    private fun markSeen() {
        alerts.maxOfOrNull { it.time }?.let {
            store.markSeen(it)
            lastSeen = store.lastSeen
        }
    }

    fun notifications(enabled: Boolean) {
        notifying = enabled && user != null && context.canNotify()
        store.setNotifications(notifying)
        lockScreenSignals = store.lockScreenSignals
        context.scheduleAlerts(notifying)
        notice(when {
            notifying -> "Device alerts enabled"
            enabled -> "Allow Trigger notifications in Android settings first."
            else -> "Device alerts are off. Updates stay in your inbox."
        })
    }

    fun liveAlerts(enabled: Boolean) {
        if (!enabled) {
            context.stopService(Intent(context, LiveAlertsService::class.java))
        } else if (session == null || !notifying || !LiveAlertsService.start(context, store.generation)) {
            notice("Couldn’t start live alerts. Check Android notification settings.")
        }
    }

    fun showOnLockScreen(enabled: Boolean) {
        store.setLockScreenSignals(enabled && notifying)
        lockScreenSignals = store.lockScreenSignals
        if (!lockScreenSignals) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.activeNotifications.filter { it.id == 10 }.forEach { manager.cancel(it.tag, it.id) }
        }
    }

    fun fetchOpportunities() {
        val api = service
        feedJob = viewModelScope.startOpportunityScan(feedJob, ::fetchMarkets) {
            scanning = true
            try {
                val next = api.opportunities()
                if (api == service) {
                    opportunities = next
                    feedError = null
                    context.displayWidget(next)
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (api == service) feedError = errorText(e)
            } finally {
                if (api == service) scanning = false
            }
        }
    }

    private fun clearCopies() {
        copyJob?.cancel()
        copyJob = null
        copies = null
        copyError = null
        loadingCopies = false
        copyStarted = 0L
    }

    private fun fetchCopies(periodic: Boolean = false) {
        if (page != Page.Home(Tab.CopyTrade)) return
        val now = SystemClock.elapsedRealtime()
        if (periodic && (copyJob?.isActive == true || now - copyStarted < 28_000L)) return
        val api = service
        val market = symbol
        copyJob?.cancel()
        copyStarted = now
        copyJob = viewModelScope.launch {
            loadingCopies = true
            try {
                val result = api.get("copy/${segment(market)}").copyFeed(market)
                ensureActive()
                if (api == service && market == symbol && page == Page.Home(Tab.CopyTrade)) {
                    copies = result
                    copyError = null
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                ensureActive()
                if (api == service && market == symbol && page == Page.Home(Tab.CopyTrade)) copyError = errorText(e)
            } finally {
                if (copyJob == coroutineContext[Job]) loadingCopies = false
            }
        }
    }

    internal fun watchCopy(source: CopySource) {
        if (busy || page != Page.Home(Tab.CopyTrade) || source.symbol != symbol || copies?.items?.contains(source) != true) return
        if (!source.following && (!fresh || copyError != null || source.venue in copies?.unavailable.orEmpty() ||
                !source.canCopy(room, System.currentTimeMillis()))) {
            notice(COPY_CHANGED)
            refresh()
            return
        }
        write("copy-watch", "symbol" to symbol, "copyId" to source.id, "enable" to !source.following) { result ->
            val following = result.opt("following") as? Boolean
            if (following == null) notice("Refresh Copy Trade to check this alert.")
            else {
                copies = copies?.let { feed -> feed.copy(items = feed.items.map {
                    if (it.id == source.id) it.copy(following = following) else it
                }) }
                notice(if (following) "Following this position. Check Alerts for its exit." else "Exit alert removed.")
            }
        }
    }

    internal fun openCopy(source: CopySource) {
        if (busy || page != Page.Home(Tab.CopyTrade)) return
        if (attempt != null && viewedMarket() == null) {
            open(Page.Trade(null))
            return notice("Check your previous order first.")
        }
        if (copyError != null || source.venue in copies?.unavailable.orEmpty() || !fresh || source.symbol != symbol || copies?.items?.contains(source) != true ||
            !source.canCopy(room, System.currentTimeMillis())) {
            notice(COPY_CHANGED)
            refresh()
            return
        }
        open(Page.Trade(null, source))
    }

    internal fun openAlert(alert: Alert) {
        if (busy || user == null || alert !in alerts) return
        if (alert.copyExit) {
            val market = alert.copyMarket() ?: return notice("This alert is incomplete. Check Copy Trade.")
            chooseMarket(market, Tab.CopyTrade)
            return
        }
        if (alert.isExit) {
            if (!alert.validExit) return notice("This exit link is incomplete. Check your alerts.")
            open(Page.Exit(alert))
            return
        }
        val target = alert.destination()
        if (target != null) resolve(target) else chooseMarket(alert.symbol)
    }

    internal fun openNotification(generation: String?, id: String?) {
        if (busy || fundsPanel != null || user == null || generation != store.generation || !store.notifications) return
        open(Page.Inbox)
        // Fetch by account, never by URL, symbol or position supplied in an external intent.
        val api = service
        notificationNavigation.resolve(id, { fetchAlerts(api) }) { alert ->
            if (api != service || page != Page.Inbox || generation != store.generation || !store.notifications) return@resolve
            if (alert == null) notice("This alert is no longer available.") else openAlert(alert)
        }
    }

    private fun fetchExit(item: Page.Exit, entering: Boolean = false) {
        val viewer = user ?: return
        if (item.alert.validExit) setOf(item.alert.authorId, viewer.id).forEach { id ->
            if (entering) {
                profiles.remove(id)
                profileErrors.remove(id)
            }
            fetchProfile(id)
        }
    }

    internal fun openShortcut(generation: String?, symbol: String?, setupId: String?, signalId: String?) {
        if (busy || fundsPanel != null || generation != store.generation) return
        if (!setupId.isNullOrEmpty() || !signalId.isNullOrEmpty()) {
            resolve(SignalTarget(symbol.orEmpty(), setupId.orEmpty(), signalId.orEmpty()))
        } else if (symbol.isNullOrEmpty()) home(Tab.Explore) else chooseMarket(symbol)
    }

    // Never use the first active setup as a fallback. Only fresh room data supplies ticket prices.
    internal fun resolve(target: SignalTarget, details: Boolean = false, phoenix: Boolean? = null,
                         newsAmount: Int? = null) {
        if (busy) return
        if (!target.valid) return notice("This setup link is incomplete.")
        if (attempt != null && !details && viewedMarket() == null) {
            open(Page.Trade(null))
            return notice("Review the previous order before opening a new ticket.")
        }
        val source = page
        runAction { api ->
            val doc = api.get("room/${segment(target.symbol)}?range=1D")
            val next = doc.room()
            if (api != service || page != source) return@runAction
            val setup = target.match(next, System.currentTimeMillis())
            if (setup == null) {
                notice("This signal is no longer available. Check Opportunities for fresh setups.")
                if (source == Page.Home(Tab.Explore)) fetchOpportunities()
                return@runAction
            }
            val live = next.market.canReviewPhoenix(setup, System.currentTimeMillis())
            if (phoenix == true && !live) {
                notice(if (!next.market.liveEnabled) next.market.paperOnlyReason
                    else "Live entry unavailable. Check the latest setup.")
                return@runAction
            }
            selectResolvedRoom(doc, next)
            navigate(listOf(source.signalRoot(details),
                if (details) Page.Strategy(setup, pinSignal = true)
                else Page.Trade(setup, startPhoenix = phoenix ?: live, newsAmount = newsAmount)))
        }
    }

    private fun selectResolvedRoom(doc: JSONObject, next: Room) {
        polling?.cancel()
        if (symbol != next.market.symbol) clearCopies()
        symbol = next.market.symbol
        receiveRoom(next)
        chartRange = ChartRange("1D")
        store.saveChart(doc, range)
        failure = null
    }

    internal fun openPulseTicket(ticker: String) {
        val source = Page.Home(Tab.Home)
        if (busy || fundsPanel != null || page != source) return
        if (attempt != null && viewedMarket() == null) {
            open(Page.Trade(null))
            return notice("Check your previous order first.")
        }
        if (pulse?.current(System.currentTimeMillis())?.any { it.symbol == ticker } != true)
            return notice("This quote expired. Check the latest market.")
        runAction { api ->
            val doc = api.get("room/${segment(ticker)}?range=1D")
            if (api != service || page != source || fundsPanel != null) return@runAction
            val next = doc.room()
            val ticket = next.pulseTicket(ticker, System.currentTimeMillis())
                ?: return@runAction notice("A fresh Phoenix quote is unavailable. Check the $ticker market.")
            selectResolvedRoom(doc, next)
            open(ticket)
        }
    }

    // Called from the visible Home screen. The public feed needs no wallet or session.
    internal suspend fun refreshPulse(): Long {
        val server = origin
        val cold = pulse?.quotesOnly != false
        val api = Api(server)
        try {
            val result = loadPulse(home = { api.get("home") }, markets = {
                // Reuse a simultaneous launch scan. Later polls are anonymous.
                val scan = marketJob?.takeIf { it.isActive }
                scan?.join()
                if (scan != null && markets.isNotEmpty()) markets else api.get("markets").markets()
            })
            if (server == origin && page == Page.Home(Tab.Home)) {
                pulse = result
                pulseFailed = result.quotesOnly
                return result.pollDelay(cold)
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if (server == origin && page == Page.Home(Tab.Home)) pulseFailed = true
        }
        return 15_000L
    }

    private fun fetchMarkets() {
        if (marketJob?.isActive == true) return
        val api = service
        marketJob = viewModelScope.launch {
            try {
                val result = api.get("markets").markets()
                if (api == service) markets = result
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (api == service && page == Page.Markets) notice(errorText(e))
            }
        }
    }

    fun refresh(periodic: Boolean = false) {
        if (periodic && (polling?.isActive == true || busy)) return
        notifying = store.notifications && context.canNotify()
        polling?.cancel()
        val api = service
        val selected = symbol
        val interval = chartRange.requested
        if (page == Page.Home(Tab.Explore)) fetchOpportunities()
        else if (!periodic || markets.isEmpty()) fetchMarkets()
        if (page == Page.Home(Tab.CopyTrade)) fetchCopies(periodic)
        polling = viewModelScope.launch {
            fetching = true
            launch { if (api.token != null) fetchAlerts(api) }
            try {
                val doc = api.get("room/${segment(selected)}?range=$interval")
                val next = doc.room()
                require(next.market.symbol == selected)
                if (api != service || symbol != selected || chartRange.requested != interval) return@launch
                receiveRoom(next)
                chartRange = chartRange.completed(interval, true)
                failure = null
                store.saveChart(doc, interval)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (api == service && symbol == selected && chartRange.requested == interval) {
                    chartRange = chartRange.completed(interval, false)
                    failure = errorText(e)
                }
            } finally {
                fetching = false
            }
        }
        val visible = page
        if (!periodic && visible is Page.History) loadReplay(visible)
        if (visible is Page.Exit) fetchExit(visible)
        visible.profileToRefresh(selected, user?.id)?.let(::fetchProfile)
    }

    private suspend fun fetchAlerts(api: Api): List<Alert>? {
        try {
            val result = api.alerts()
            if (api != service) return null
            alerts = result
            if (page == Page.Inbox) {
                markSeen()
                result.maxOfOrNull { it.time }?.let { store.markNotified(it) }
            } else context.notifyAlerts(api, result)
            return result
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if (api != service) return null
            if (e is ServerError && e.code == 401) {
                logout()
                notice("Your session expired. Sign in again.")
            } else if (page == Page.Inbox) notice(errorText(e))
            return null
        }
    }

    private fun loadReplay(item: Page.History) {
        val api = service
        replay = null
        replayError = null
        viewModelScope.launch {
            try {
                val result = api.get("replay/" + segment(item.setup.discussion.id)).replay()
                if (api == service && page == item) replay = result
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (api == service && page == item) replayError = errorText(e)
            }
        }
    }

    fun fetchProfile(id: String) {
        val api = service
        profileJobs[id]?.cancel()
        profileJobs[id] = viewModelScope.launch {
            try {
                val p = api.profile(id)
                require(p.user.id == id) { "Unexpected profile. Refresh to try again." }
                if (api == service) {
                    profileErrors.remove(id)
                    profiles[id] = p
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (api == service) {
                    profileErrors[id] = errorText(e)
                }
            } finally {
                if (profileJobs[id] == coroutineContext[Job]) profileJobs.remove(id)
            }
        }
    }

    private fun replaceSession(next: Session?, url: String = origin) {
        val changed = next?.user?.id != user?.id || next?.user?.address != user?.address ||
            url != origin || next?.token != session?.token
        if (changed) {
            notificationNavigation.cancel()
            val firstWallet = user?.wallet != true && next?.user?.wallet == true && url == origin
            if (!firstWallet) fundsPanel = null
            if (!page.keepGuestInputs(user, next?.user, url == origin) &&
                !page.keepLiveDraft(user, next?.user, url == origin)) {
                screenGeneration++
                navigate(if ((page as? Page.Trade)?.source != null) listOf(Page.Home(Tab.CopyTrade)) else history,
                    sessionChanged = true)
            }
            clearCopies()
            context.scheduleAlerts(false)
            feedJob?.cancel()
            feedJob = null
            marketJob?.cancel()
            marketJob = null
            markets = markets.forServer(origin, url)
            newsScanAfter = 0L
            scanning = false
            opportunities = null
            feedError = null
            lockScreenSignals = false
            profiles.clear()
            profileErrors.clear()
            alerts = emptyList()
            lastSeen = 0
            notifying = false
            room = null
            attempt = store.lastAttempt(url, next?.user)
            if (attempt?.let { it.signature == null } == true || history.any { it is Page.Exit }) {
                fundsPanel = null
                navigate(initialPages(), sessionChanged = true)
            }
        }
        store.setSession(next, url)
        if (changed) bookmarks = store.bookmarks()
        session = next
        if (url != origin) {
            news = NewsReader(url, viewModelScope)
            pulse = null
            pulseFailed = false
        }
        origin = url
        if (changed) {
            service = Api(url, next?.token)
            funds = store.fundsSession(service, next?.user)
            context.resetWidgets()
        }
        authPrompt = false
        refresh()
    }

    fun setServer(value: String) {
        if (busy) return
        val next = normalizeOrigin(value, BuildConfig.DEBUG) ?: return
        if (next != origin) {
            failure = null
            home(Tab.Home)
            replaceSession(null, next)
            wallet = makeWallet()
        } else {
            back()
            refresh()
        }
    }

    fun logout() {
        val old = wallet
        val api = service
        viewModelScope.launch {
            old.disconnect()
            try {
                api.post("logout")
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                // The device is signed out even if the server is unreachable.
            }
        }
        wallet = makeWallet()
        home(Tab.Profile)
        replaceSession(null)
    }

    private fun errorText(e: Exception): String = when (e) {
        is ServerError -> e.message
        is SeekerConnectException -> "Wallet request stopped. ${e.code.name.lowercase().replace('_', ' ')}."
        is IOException -> "Can’t reach Trigger. Check your connection and server address."
        is IllegalArgumentException -> e.message ?: "Please check your input."
        else -> "Couldn’t read this response. Retry or check the server."
    }

    fun signedIn(action: () -> Unit) {
        if (session == null) authPrompt = true else action()
    }

    private fun runAction(scope: CoroutineScope = viewModelScope, block: suspend (Api) -> Unit) {
        if (busy) return
        val api = service
        busy = true
        fundsError = null
        scope.launch {
            try {
                block(api)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (api == service) {
                    if (e is ServerError && e.code == 409 && fundsPanel == null) {
                        val draft = ticketVisit.current(page, symbol)
                        if (draft?.isMarket == true) {
                            // Refresh the context on a changed price or setup. Never retry
                            // the order, discard the amount or change its execution type.
                            draft.rejectCopy()
                            refresh()
                        } else if (draft?.page?.source != null) {
                            clearCopies()
                            home(Tab.CopyTrade)
                        }
                    }
                    if (fundsPanel != null) fundsError = errorText(e) else notice(errorText(e))
                }
            } finally {
                busy = false
            }
        }
    }

    fun guest() = runAction { api ->
        val next = api.post("guest").session()
        if (api == service) {
            replaceSession(next)
            notice("Signed in as @${next.user.name}")
        }
    }

    fun login(host: ComponentActivity) = runAction(host.lifecycleScope) { source ->
        val api = Api(source.origin)
        // Android may restrict DNS while the wallet holds the foreground.
        // Fetch a single-use nonce before leaving Trigger. The wallet session
        // only provides the account and signs the local, validated login text.
        host.lifecycle.withResumed { }
        val nonce = api.loginNonce()
        host.lifecycle.withResumed { }
        if (source != service) return@runAction
        val credentials = try {
            wallet.transact(host) { auth ->
                val address = auth.accounts.first().address
                val message = challengeText(address, nonce)
                val payload = validateChallenge(address, message)
                val signed = signMessages(listOf(address), listOf(payload)).single()
                val signature = Base64.getEncoder().encodeToString(detachedSignature(payload, signed))
                Triple(address, message, signature)
            }
        } catch (e: Exception) {
            if (!interruptedWalletLogin(e)) throw e
            if (source == service) notice("Wallet sign-in interrupted. Retry and review both wallet prompts.")
            return@runAction
        }
        host.lifecycle.withResumed { }
        if (source != service) return@runAction
        val (address, message, signature) = credentials
        val next = api.post("login", "address" to address, "message" to message, "signature" to signature).session()
        require(next.user.address == address) { "Wallet and server account do not match." }
        if (source != service) return@runAction
        replaceSession(next)
        notice("Wallet connected")
    }

    fun write(path: String, vararg fields: Pair<String, Any?>, done: (JSONObject) -> Unit = {}) {
        signedIn {
            runAction { api ->
                val response = api.post(path, *fields)
                if (api == service) {
                    if (path == "name") replaceSession(session?.copy(user = response.getJSONObject("user").user()))
                    busy = false
                    done(response)
                    refresh()
                }
            }
        }
    }

    internal fun openPaper(ticket: Ticket, config: SizingConfig?, openedAt: Long) = runAction { api ->
        val active = page as? Page.Trade
        val quote = room?.market
        require(ticket.paper && user != null && attempt == null && active != null &&
            active.setup == ticket.original && active.source == ticket.source && ticket.symbol == symbol &&
            quote != null && quote.symbol == symbol && fresh && SystemClock.elapsedRealtime() - openedAt in 0..60_000L &&
            (ticket.original == null || current(ticket.original))) { "Review expired. Check the latest setup and try again." }
        val now = System.currentTimeMillis()
        ticket.source?.let { require(it.canCopy(room, now)) { COPY_CHANGED } }
        ticket.checkSizing(config, null, quote.price, now)
        val response = paperReceipt { api.post("paper", *ticket.fields()) }
        if (api == service && page == active) {
            home(Tab.Positions)
            refresh()
            notice(if (response != null && ticket.confirmedBy(response)) "Paper position opened"
                else "Couldn’t confirm the paper order. Check Positions before retrying.")
        }
    }

    internal fun closePaper(position: Position) {
        val latest = position.latestDetails(room?.positions.orEmpty(), profiles[position.author.id]?.positions.orEmpty())
        if (!latest.canClosePaper(user?.id, symbol, fresh)) {
            notice("Position or price changed. Refresh before closing.")
            return
        }
        write("close", "id" to latest.id) { notice("Paper position closed") }
    }

    fun sync(symbol: String, stay: Boolean = false) = write("sync", "symbol" to symbol) {
        notice("Phoenix sync complete. ${it.getInt("count")} positions returned.")
        if (!stay) chooseMarket(symbol, Tab.Positions)
    }

    fun current(setup: Setup) = fresh && setup.active(System.currentTimeMillis()) &&
        setup.stillTriggered(room?.strategies?.singleOrNull { it.discussion.id == setup.discussion.id })

    fun link(setup: Setup, position: Position) {
        if (!current(setup) || room?.linkable(setup, user, System.currentTimeMillis())?.none {
                it.id == position.id
            } != false) return notice("Position or signal changed. Refresh first.")
        write("link", "symbol" to symbol, "setupId" to setup.discussion.id, "signalId" to setup.signalId,
            "positionId" to position.id) { notice("Phoenix position linked to ${setup.name}.") }
    }

    internal fun openFunds(inTicket: Boolean = false, action: FundsAction? = null) {
        if (busy || fundsPanel != null) return
        val draft = if (inTicket) ticketVisit.current(page, symbol) ?: return else null
        notificationNavigation.cancel()
        fundsError = null
        fundsPanel = FundsPanel(draft, action)
    }

    // A changed signal can never silently become a manual order. Only this separate
    // navigation action discards the original identity, exits and leverage.
    internal fun openManualMarket(previous: TicketDraft) {
        if (busy || fundsPanel != null || attempt != null || previous.paper ||
            ticketVisit.current(page, symbol) !== previous ||
            previous.page.setup == null && previous.page.source == null) return
        val route = Page.Trade(null)
        navigate(history.dropLast(1) + route)
        val next = requireNotNull(ticketDraft(route))
        next.chooseVenue("Phoenix", room?.market)
        next.chooseSide(previous.side)
        next.amount = if (previous.byRisk) "" else previous.amount
    }

    internal fun dismissFunds() {
        if (!busy) fundsPanel = null
    }

    internal suspend fun receipt(signature: String): ReceiptState {
        val api = service
        if (api.token == null || user?.wallet != true) return ReceiptState.Pending
        val result = pollReceipt({
            require(api === service)
            api.get("phoenix-receipt/" + segment(checkedTxId(signature))).also {
                require(!it.has("signature") || it.opt("signature") == signature)
            }
        })
        return if (api === service) result else ReceiptState.Pending
    }

    internal suspend fun checkOrderReceipt(marker: Attempt) {
        val api = service
        fun current() = marker === attempt && api === service && api.token != null &&
            user?.wallet == true && store.matches(api)
        if (!current()) return
        marker.checkReceipt(reconcile = { candidate ->
            require(current())
            api.post("phoenix-order-receipt", *candidate.fields()).also { require(current()) }
        }, fetchState = { signature ->
            val result = receipt(signature)
            if (current()) result else ReceiptState.Pending
        })
    }

    internal fun acknowledgeFunds(session: FundsSession, marker: FundsAttempt) = runAction {
        if (funds === session) session.acknowledge(marker)
    }

    private fun checkFundsSession(api: Api, session: FundsSession, panel: FundsPanel) {
        require(api === service && funds === session && session.address == user?.address &&
            panel === fundsPanel && store.matches(api)) { "Wallet session changed." }
    }

    internal val canAddPosition get() = attempt == null || viewedMarket() != null

    // Fetch a fresh room before displaying a manual same-side market ticket. This
    // navigation never starts an order and never copies a trader's existing size.
    internal fun addPosition(session: FundsSession, position: WalletPosition, panel: FundsPanel? = null) {
        val source = page
        val marker = attempt
        fun current() = funds === session && session.address == user?.address && !session.pending &&
            fundsPanel === panel && panel?.review == null && panel?.inTicket != true && page === source &&
            attempt === marker && canAddPosition && (source !is Page.Trade || marker != null)
        if (busy || position.market == null || !current()) return
        notificationNavigation.cancel()
        runAction { api ->
            val doc = api.get("room/${segment(position.symbol)}?range=1D")
            val next = doc.room()
            if (api !== service || !current() || !store.matches(api)) return@runAction
            require(session.current()?.holding(position.symbol) == position.identity) {
                HOLDING_CHANGED
            }
            val now = System.currentTimeMillis()
            require(next.hasFreshQuote(now) && next.market.freshMark(position.symbol, now)) { STALE_MARK }
            selectResolvedRoom(doc, next)
            fundsPanel = null
            navigate(listOf(Page.Home(Tab.Positions), Page.Trade(null)), addingTo = position.identity)
        }
    }

    internal fun reviewClose(session: FundsSession, position: WalletPosition) {
        if (busy || fundsPanel != null || funds !== session || session.pending || position.market == null) return
        openFunds()
        val panel = fundsPanel ?: return
        previewFunds(session, panel, position.closeRequest())
    }

    internal fun previewFunds(session: FundsSession, panel: FundsPanel, request: FundsRequest) = runAction { api ->
        checkFundsSession(api, session, panel)
        session.checkForReview(request)
        checkFundsSession(api, session, panel)
        val response = api.post("phoenix-intent", *request.fields())
        checkFundsSession(api, session, panel)
        val preview = FundsPreview.from(response, request, session.requireReady(), System.currentTimeMillis())
        checkFundsSession(api, session, panel)
        preview.check(session.requireReady(), System.currentTimeMillis())
        panel.review = preview
    }

    internal fun submitFunds(host: ComponentActivity, session: FundsSession, panel: FundsPanel,
                             preview: FundsPreview) = runAction(host.lifecycleScope) { api ->
        if (preview.request.action == FundsAction.Close) {
            host.lifecycle.withForegroundApproval("Close interrupted. Review the position again.") { checkForeground ->
                sendFunds(host, api, session, panel, preview, checkForeground)
            }
        } else sendFunds(host, api, session, panel, preview) {}
    }

    private suspend fun sendFunds(
        host: ComponentActivity, api: Api, session: FundsSession, panel: FundsPanel,
        preview: FundsPreview, checkForeground: () -> Unit,
    ) {
        checkFundsSession(api, session, panel)
        require(preview.address == session.address) { FUNDS_CHANGED }
        preview.claim()
        host.lifecycle.withResumed { }
        checkFundsSession(api, session, panel)
        require(!session.pending) { FUNDS_UNKNOWN }
        val fresh = requireNotNull(session.refresh()) { FUNDS_CHANGED }
        fun checkHandoff() {
            checkFundsSession(api, session, panel)
            require(fresh == session.current()) { FUNDS_CHANGED }
            preview.check(fresh, System.currentTimeMillis())
        }
        checkHandoff()
        checkForeground()
        val registration = preview.request.action == FundsAction.Register
        awaitingWallet = true
        try {
            session.dispatch(preview.request.action) { gate ->
                host.lifecycle.withResumed { }
                gate.check {
                    checkHandoff()
                    checkForeground()
                }
                val result = wallet.transact(host) { auth ->
                    gate.check(signing = true) {
                        checkHandoff()
                        require(auth.chain == "solana:mainnet" && auth.accounts.firstOrNull()?.address == preview.address) {
                            "Wrong wallet or network. Sign back in with the reviewed wallet."
                        }
                    }
                    val wire = listOf(preview.bytes())
                    if (registration) signTransactions(wire).single() else signAndSendTransactions(wire).single()
                }
                if (!registration) return@dispatch checkedTxId(result)
                // Only registration is co-signed. Submit the unchanged partial wire once,
                // after the app regains the foreground and rechecks the original session.
                val signed = checkedRegistrationSignature(preview.bytes(), result)
                val expected = checkedTxId(signed.copyOfRange(1, 65))
                host.lifecycle.withResumed { }
                checkFundsSession(api, session, panel)
                require(preview.expires - System.currentTimeMillis() in 1..45_000L) { FUNDS_EXPIRED }
                val response = api.post("phoenix-register", "transaction" to Base64.getEncoder().encodeToString(signed))
                require(response.opt("signature") == expected) { FUNDS_UNKNOWN }
                expected
            }
        } finally {
            awaitingWallet = false
        }
    }

    internal suspend fun crossExposure(market: String): CrossExposure? {
        val api = service
        if (market != symbol || user?.wallet != true || api.token == null || page !is Page.Trade) return null
        val result = api.get("exposure/${segment(market)}")
        if (api != service || market != symbol || page !is Page.Trade) return null
        return result.crossExposure(market, System.currentTimeMillis())
    }

    private fun requireCurrent(ticket: Ticket, monitor: TicketMonitor) {
        require(store.matches(service)) { "Wallet session changed." }
        val balances = requireNotNull(funds) { FUNDS_CHANGED }.requireReady()
        val sizing = if (ticket.riskUsd == null) ticket.sizing?.sizingUsd ?: ticket.usd else null
        require(balances.funded(sizing)) { "Check your wallet SOL and available Phoenix margin." }
        require(ticket.symbol == symbol && fresh) { "A fresh price is required." }
        ticket.requireLiveMarket(requireNotNull(room).market)
        val active = page as? Page.Trade
        require(active != null && active.setup == ticket.original && active.source == ticket.source) {
            "The order changed. Review the current ticket."
        }
        if (ticket.market) {
            // A refresh started before the tap can update the visible room while
            // the private handoff quote is in flight. Both must still be acceptable.
            ticket.requireMarketMark(requireNotNull(room).market, System.currentTimeMillis())
            require(fundsPanel == null && ticketDraft(active)?.matchesMarket(ticket) == true) {
                "The market order changed. Review the current ticket."
            }
            require(ticketDraft(active)?.additionMatches(balances) == true) { HOLDING_CHANGED }
            ticket.requireMarketHolding(balances)
            balances.marketPositionIssue(symbol, ticket.side, monitor.limits.account)?.let {
                throw IllegalArgumentException(it)
            }
        }
        val source = ticket.source
        if (source != null) {
            require(source.canCopy(room, System.currentTimeMillis())) { COPY_CHANGED }
        } else if (!ticket.manualLive) {
            require(current(requireNotNull(ticket.original))) { "The setup changed. Check the latest levels." }
        }
    }

    internal fun preview(ticket: Ticket, monitor: TicketMonitor,
                         ready: (LivePreview) -> Unit) = runAction { api ->
        require(!ticket.market)
        ready(prepareOrder(api, ticket, monitor))
    }

    // One foreground tap owns the preview, recheck and wallet handoff. No saved
    // packet, deferred sign-in callback or automatic retry can open a market order.
    internal fun openMarket(host: ComponentActivity, ticket: Ticket, monitor: TicketMonitor) =
        runAction(host.lifecycleScope) { api ->
            require(ticket.market)
            host.lifecycle.withForegroundApproval("Market order interrupted. Review it again before opening your wallet.") { check ->
                val preview = prepareOrder(api, ticket, monitor)
                approveOrder(host, api, preview, monitor, check)
            }
        }

    private suspend fun prepareOrder(api: Api, ticket: Ticket, monitor: TicketMonitor): LivePreview {
        val setup = ticket.original
        val levels = requireNotNull(ticket.levels)
        require(!ticket.paper && ticket.symbol == symbol)
        require(attempt == null) { "Check the previous order before requesting another preview." }
        val address = user?.address.orEmpty()
        require(address.isNotEmpty()) { "Connect a Solana wallet first." }
        requireCurrent(ticket, monitor)
        val quote = requireNotNull(room).market
        if (ticket.market) {
            require(quote.mark == levels.entry) { "The mark changed. Review the latest price." }
        } else {
            if (setup != null) require(setup.limit.isFinite() && setup.limit > 0) {
                "Phoenix limit unavailable. Refresh the market or open Phoenix."
            }
            levels.phoenixIssue(symbol, ticket.side, quote.mark, setup)?.let { throw IllegalArgumentException(it) }
        }
        monitor.begin(ticket, System.currentTimeMillis())
        val response = api.post("preview", *ticket.fields())
        require(api === service) { "Wallet session changed." }
        val now = System.currentTimeMillis()
        val latest = monitor.limits.current(ticket.symbol, now)
        val preview = response.checkedPreview(address, ticket, latest.config, latest.account, now)
        requireCurrent(ticket, monitor)
        monitor.bind(preview, now)
        return preview
    }

    internal fun newOrder(marker: Attempt, draft: TicketDraft, automatic: Boolean = false) = runAction { api ->
        try {
            val account = requireNotNull(user)
            val balances = requireNotNull(funds) { FUNDS_CHANGED }
            fun current() = attempt.takeIf {
                service === api && funds === balances && balances.address == account.address && store.matches(api) &&
                    fundsPanel == null && ticketVisit.current(page, symbol) === draft &&
                    (!automatic || draft.reopening && balances.canReopen(marker))
            }
            if (automatic) {
                val latest = marker.recheckOutcome(::current,
                    reconcile = { api.post("phoenix-order-receipt", *it.fields()) },
                    fetch = { api.get("phoenix-receipt/" + segment(checkedTxId(it))) })
                if (latest !== marker) {
                    // Keep the durable warning. The receipt screen owns the next account read.
                    balances.orderReturned()
                    attempt = latest
                    return@runAction
                }
            }
            marker.checkClear(account.address, ::current, { balances.refresh() })
            require(store.clearAttempt(api, account, marker)) {
                "Order status changed. Check the latest transaction."
            }
            if (marker === current()) {
                balances.forgetOutcome()
                ticketVisit.restart(draft, marker, room?.market, automatic)
                attempt = null
            }
        } finally {
            // A failed check returns to the receipt. Never retry a reset in a loop.
            draft.reopening = false
        }
    }

    internal fun submit(host: ComponentActivity, preview: LivePreview, monitor: TicketMonitor) = runAction(host.lifecycleScope) { api ->
        require(!preview.ticket.market)
        approveOrder(host, api, preview, monitor) {}
    }

    private suspend fun approveOrder(
        host: ComponentActivity, api: Api, preview: LivePreview, monitor: TicketMonitor, beforeWallet: () -> Unit,
    ) {
        val ticket = preview.ticket
        val order = preview.order
        require(!ticket.paper && ticket.symbol == order.symbol && ticket.side == order.side)
        order.exposure().checkBudget(ticket.riskUsd)
        val account = requireNotNull(user)
        require(attempt == null && account.address == order.address && symbol == order.symbol && fresh) {
            "The wallet or quote changed. Request a fresh preview."
        }
        requireCurrent(ticket, monitor)
        monitor.check(preview)
        // Read both endpoints again while foregrounded. A wallet can take the app offline.
        // Neither the final check nor a late poll may extend the reviewed quote's deadlines.
        val next = coroutineScope {
            val room = async { api.get("room/${segment(ticket.symbol)}?range=1D").room() }
            val balances = async { funds?.refresh() }
            if (ticket.requiresExposure) {
                val tiers = async { publicSizing(api.origin, ticket.symbol) }
                val exposure = async { crossExposure(ticket.symbol) }
                monitor.market(tiers.await(), System.currentTimeMillis())
                monitor.exposure(exposure.await(), System.currentTimeMillis())
            }
            requireNotNull(balances.await()) { FUNDS_CHANGED }
            room.await()
        }
        require(api == service) { "Wallet session changed." }
        requireCurrent(ticket, monitor)
        monitor.check(preview)
        val proof = ticket.source?.let { source ->
            requireCurrent(ticket, monitor)
            val result = api.get(source.checkPath())
            require(api == service) { "Wallet session changed." }
            requireCurrent(ticket, monitor)
            result.copyProof(source, System.currentTimeMillis())
        }
        monitor.check(preview)
        val key = attemptKey(api.origin, account)
        ticket.requireWalletHandoff(next, System.currentTimeMillis(), proof)
        beforeWallet()
        awaitingWallet = true
        try {
            wallet.transact(host) { auth ->
                require(attempt == null) { "Check the previous order first." }
                require(api == service && auth.accounts.first().address == order.address && auth.chain == "solana:mainnet") {
                    "Wrong wallet or network. Sign back in with the previewed account."
                }
                requireCurrent(ticket, monitor)
                monitor.check(preview)
                val bytes = order.checkedBytes()
                ticket.requireWalletHandoff(next, System.currentTimeMillis(), proof)
                dispatchOrder(
                    pending = Attempt(order.symbol, order.side, System.currentTimeMillis(), market = ticket.market),
                    persist = { store.saveAttempt(key, it) },
                    update = { if (api == service) attempt = it },
                    marketReceipt = if (ticket.market) MarketReceipt(order.address, order.transaction, order.receiptSlot) else null,
                ) {
                    require(api == service) { "Wallet session changed." }
                    monitor.check(preview)
                    requireCurrent(ticket, monitor)
                    ticket.requireWalletHandoff(next, System.currentTimeMillis(), proof)
                    signAndSendTransactions(listOf(bytes)).single()
                }
            }
        } finally {
            if (api === service && attempt != null) funds?.orderReturned()
            awaitingWallet = false
        }
        if (api == service && attempt?.signature != null) {
            notice(if (ticket.market) "Submitted. Checking market order confirmation."
                else "Submitted. Check fills on Phoenix before choosing to share.")
        }
    }
}

// Only check before wallet.transact. Pausing because the wallet opened is expected.
internal suspend fun Lifecycle.withForegroundApproval(reason: String, action: suspend (() -> Unit) -> Unit) {
    var interrupted = currentState != Lifecycle.State.RESUMED
    val observer = LifecycleEventObserver { _, event ->
        if (event == Lifecycle.Event.ON_PAUSE) interrupted = true
    }
    addObserver(observer)
    try {
        action { require(!interrupted && currentState == Lifecycle.State.RESUMED) { reason } }
    } finally {
        removeObserver(observer)
    }
}
