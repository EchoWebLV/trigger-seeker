package app.trigger.seeker

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import java.util.Locale

internal fun ageLabel(now: Long, then: Long): String {
    val minutes = (now - then) / 60_000
    return when {
        minutes < 1 -> "Just now"
        minutes < 60 -> "${minutes}m ago"
        else -> "${minutes / 60}h ${minutes % 60}m ago"
    }
}

@Composable
internal fun OpportunitiesScreen(model: TriggerModel) {
    var mode by rememberSaveable { mutableStateOf("Setups") }
    Column(Modifier.fillMaxSize()) {
        Choices(listOf("Setups", "News", "Solana"), mode, Modifier.fillMaxWidth().padding(horizontal = Pad, vertical = 6.dp)) {
            if (it == "News") model.openNews() else mode = it
        }
        if (mode == "Solana") SolanaScreen(model.origin) else SetupFeed(model)
    }
}

@Composable
private fun SetupFeed(model: TriggerModel) {
    val feed = model.opportunities
    val error = model.feedError
    var filter by rememberSaveable { mutableStateOf("All") }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(feed) {
        while (true) {
            now = System.currentTimeMillis()
            val nextExpiry = feed?.leverageGuides?.values
                ?.minOfOrNull { if (it.expires > now) it.expires - now else 10_000L }
            delay(minOf(nextExpiry ?: 10_000L, 10_000L))
        }
    }
    val active = feed?.current(now).orEmpty().filter { filter == "All" || categoryOf(it.symbol) == filter }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = Pad, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        item {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Heading("Opportunities", 28, Modifier.weight(1f))
                    TappableIcon(IconArt.Refresh, "Refresh opportunities") { model.fetchOpportunities() }
                }
                Body("Watched setups come first, followed by the newest signals. Rank does not predict wins.")
                Gap(12.dp)
                MarketFilters(filter) { filter = it }
                Gap(12.dp)
                if (feed != null) {
                    Label("${feed.scanned}/${feed.total} scanned · ${if (feed.scanned < feed.total) "Partial · " else ""}" +
                        "Updated ${timeLabel(feed.updated, "HH:mm:ss")}")
                    Gap(8.dp)
                }
                AnimatedVisibility(model.scanning) {
                    LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp), color = PaperWhite, trackColor = Line)
                }
            }
        }
        if (error != null) item {
            LinkRow("Retry scan", error, IconArt.Refresh) { model.fetchOpportunities() }
        }
        if (feed == null && error == null) item {
            Label("Checking markets")
        }
        if (feed != null && active.isEmpty() && error == null) item {
            Empty(when {
                feed.scanned == 0 -> "Waiting for quotes"
                filter == "All" -> "No active setups"
                else -> "No active setups in $filter"
            },
                "Only fresh triggers appear here. Watch a strategy in Market to hear when it triggers.", IconArt.Explore) {
                Action("Browse markets", icon = IconArt.Market) { model.open(Page.Markets) }
            }
        }
        items(active, key = { it.setup.signalId }) { item ->
            Box(Modifier.animateItem()) { SetupCard(model, item.setup, item, now) }
        }
        item { Source() }
    }
}

internal fun percent(value: Double?, digits: Int = 1): String =
    value?.let { String.format(Locale.US, "%.${digits}f%%", it) } ?: "N/A"

@Composable
internal fun ColumnScope.GuideSummary(guide: LeverageGuide, onUse: (() -> Unit)? = null) {
    val multiple = guide.leverage
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f)) {
            Label("Signal strength · ${guide.strength}")
            Heading(if (multiple == null) "No suggestion" else "Suggestion · ${multiple}×", 18)
        }
        if (multiple != null && onUse != null) Action("Use ${multiple}×", bright = false, onClick = onUse)
    }
    Gap(4.dp)
    Text(guide.reason, color = PaperWhite, fontSize = 13.sp, lineHeight = 18.sp)
    if (multiple != null) {
        guide.capText?.let { Text(it, color = PaperWhite, fontSize = 13.sp, lineHeight = 18.sp) }
        Gap(4.dp)
        Text("${guide.lossText} Losses can be higher.", color = Muted, fontSize = 13.sp, lineHeight = 18.sp)
        Text("Based on $10 with no position. Your account or size may lower limits.",
            color = Muted, fontSize = 13.sp, lineHeight = 18.sp)
    }
}

@Composable
internal fun Scorecard(score: Score?) {
    Column(Modifier.fillMaxWidth()) {
        val n = score?.trades ?: 0
        Label("30d hypothetical · " + when {
            score == null -> "Replay unavailable"
            n == 0 -> "No completed trades"
            n == 1 -> "1 trade"
            else -> "$n trades"
        })
        if (score != null && n > 0) {
            Gap(6.dp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Stat("Win rate", percent(score.winRate))
                Stat("Mean net", score.mean?.let { signed(it) } ?: "N/A", score.mean?.let(::changeColor) ?: Muted)
                Stat("Max drawdown", percent(score.drawdown, 2))
            }
        }
    }
}

@Composable
internal fun ParticipantCount(counts: Conviction) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        Glyph(IconArt.Profile, 15.dp, Muted)
        Text("${counts.phoenix} verified Phoenix  ·  ${counts.paper} paper", color = Muted, fontSize = 13.sp)
    }
}
