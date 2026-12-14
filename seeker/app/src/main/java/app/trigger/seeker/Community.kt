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
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun Author(model: TriggerModel, author: User, subtitle: String, modifier: Modifier = Modifier) {
    Row(modifier.clip(RoundedCornerShape(10.dp)).clickable(
        role = Role.Button, onClickLabel = "View profile") { model.open(Page.Trader(author)) },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Avatar(author)
        Column(Modifier.weight(1f, fill = false)) {
            Text("@${author.name}", maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 15.sp, fontWeight = Strong)
            Text(subtitle, color = Muted, fontSize = 12.sp)
        }
    }
}

@Composable
fun MarketTitle(model: TriggerModel, title: String) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Heading(title, 28, Modifier.weight(1f))
        Row(Modifier.clip(CircleShape).background(Panel).clickable { model.open(Page.Markets) }
            .padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            AssetMark(model.symbol, 30.dp)
            Text(model.symbol, fontWeight = Strong, fontSize = 14.sp)
            Glyph(IconArt.Down, 14.dp)
        }
    }
}

@Composable
fun PeopleScreen(model: TriggerModel) {
    val room = model.room ?: return
    val now = positionTime(room.positions)
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = Pad, vertical = 12.dp)) {
        if (room.people.isEmpty()) item {
            Empty("No participants yet", "Publish the first thesis on ${model.symbol} or share a position.", IconArt.Profile) {
                Action("Write a thesis") { model.signedIn { model.open(Page.Write) } }
            }
        }
        items(room.people, key = { it.id }) { user ->
            val count = room.positions.count { it.author.id == user.id && it.confirmedOpen(now) }
            Row(Modifier.padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Author(model, user, "$count open · ${room.posts.count { it.author.id == user.id }} theses", Modifier.weight(1f))
                if (model.user?.id != user.id) {
                    val follows = user.id in room.following
                    TextButton(onClick = { model.write("follow", "userId" to user.id) }, enabled = !model.busy) {
                        Text(if (follows) "Unfollow" else "Follow")
                    }
                }
            }
            Rule()
        }
    }
}

@Composable
fun ThesesScreen(model: TriggerModel, room: Room) {
    var selection by rememberSaveable { mutableStateOf("Latest") }
    val posts = if (selection == "Latest") room.posts else room.posts.filter { it.author.id in room.following }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = Pad, vertical = 12.dp)) {
        item {
            MarketTitle(model, "Theses")
            Spacer(Modifier.height(18.dp))
            Action("Write a thesis", Modifier.fillMaxWidth(), icon = IconArt.Write) {
                model.signedIn { model.open(Page.Write) }
            }
            Spacer(Modifier.height(14.dp))
            Choices(listOf("Latest", "Following"), selection, Modifier.fillMaxWidth()) { selection = it }
            Spacer(Modifier.height(6.dp))
        }
        if (posts.isEmpty()) item {
            if (selection == "Latest") Empty("Start the discussion", "What would change your mind about ${model.symbol}? Share a thesis with the room.", IconArt.Voices)
            else Empty("No new theses", "Follow people in the room to see their views here.", IconArt.Profile)
        }
        items(posts, key = { it.discussion.id }) { PostRow(model, it, room.positions) }
        item { LinkRow("Market participants", "${room.people.size} profiles") { model.open(Page.People) } }
    }
}

@Composable
fun PostRow(model: TriggerModel, post: Post, positions: List<Position>) {
    Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Open discussion") {
        model.open(Page.Thesis(post))
    }.padding(vertical = 18.dp)) {
        PostBody(model, post, positions)
        Gap(15.dp)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Glyph(IconArt.Voices, 17.dp, Muted)
            val replies = post.discussion.comments.size
            Text(pluralStringResource(R.plurals.reply_count, replies, replies), color = Muted, fontSize = 13.sp)
            Spacer(Modifier.weight(1f))
            post.discussion.reactions.take(3).forEach { Text("${it.emoji} ${it.count}", fontSize = 13.sp) }
            Glyph(IconArt.Next, 14.dp, Muted)
        }
    }
    Rule()
}

@Composable
private fun ColumnScope.PostBody(model: TriggerModel, post: Post, positions: List<Position>) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Author(model, post.author, timeLabel(post.created), Modifier.weight(1f))
        Pill("${post.symbol} · ${post.side}", color = direction(post.side))
    }
    Gap(12.dp)
    Text(post.text, fontSize = 16.sp, lineHeight = 24.sp)
    post.linkedPosition(positions)?.let { p ->
        val delayed = p.delayed(positionTime(listOf(p)))
        Gap(12.dp)
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Panel)
            .clickable { model.open(Page.Details(p)) }.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                if (delayed) Label("Phoenix · Sync delayed", color = Down)
                else Label("${p.modeName()} · " + if (p.open) "Open" else "Thesis outcome")
                Text("${p.side} · ${quantity(p.size)} ${p.symbol}", fontWeight = Strong, color = direction(p.side))
                if (!p.open) Text("${p.closeReason.ifBlank { "Closed" }} · ${timeLabel(p.closed)}",
                    fontSize = 12.sp, color = Muted)
            }
            Text(p.pnlText(), fontWeight = Strong, color = p.pnlColor())
            Glyph(IconArt.Next, 16.dp, Muted)
        }
        if (p.paper) Source(compact = true)
    }
}

@Composable
fun WriteScreen(model: TriggerModel) {
    var draft by rememberSaveable { mutableStateOf("") }
    var side by rememberSaveable { mutableStateOf("Neutral") }
    var linked by rememberSaveable { mutableStateOf<String?>(null) }
    val candidates = model.room?.positions.orEmpty()
    val now = positionTime(candidates)
    val positions = candidates.filter {
        it.confirmedOpen(now) && it.author.id == model.user?.id && it.side == side
    }
    val linkClosed = linked != null && positions.none { it.id == linked }
    ScrollPage {
        Heading("${model.symbol} / USD", 28)
        Gap(18.dp)
        Choices(listOf("Long", "Neutral", "Short"), side, Modifier.fillMaxWidth()) {
            side = it
            linked = null
        }
        Gap(21.dp)
        Fields("Your view", draft, "What’s the setup? What would invalidate it?", { if (it.length <= 1200) draft = it }, 6)
        Gap(8.dp)
        Label("${draft.length} / 1200", modifier = Modifier.align(Alignment.End))
        if (positions.isNotEmpty()) {
            Gap(12.dp)
            Label("Attach an open position · optional")
            if (positions.any { it.paper }) Source(compact = true)
            positions.forEach { p ->
                LinkRow("${p.modeName()} · ${p.status}",
                    "${quantity(p.size)} ${p.symbol} at ${money(p.entry)}", if (p.id == linked) IconArt.Check else IconArt.Plus) {
                    linked = if (p.id == linked) null else p.id
                }
                Rule()
            }
        }
        if (linkClosed) LinkRow("Remove attachment", "We can’t verify this position is still open.", IconArt.Close) {
            linked = null
        }
        Gap(16.dp)
        Body("This thesis will be public under your handle.")
        Gap()
        Action("Publish thesis", Modifier.fillMaxWidth(), enabled = draft.isNotBlank() && !model.busy && !linkClosed,
            loading = model.busy) {
            if (linked != null && positions.none { it.id == linked && it.confirmedOpen(System.currentTimeMillis()) }) {
                return@Action model.notice("Position changed. Refresh before attaching it.")
            }
            model.write("post", "symbol" to model.symbol, "side" to side, "text" to draft.trim(), "positionId" to linked) {
                draft = ""
                linked = null
                side = "Neutral"
                model.home(Tab.Theses)
                model.notice("Thesis published")
            }
        }
    }
}

@Composable
fun ThreadScreen(model: TriggerModel, setup: Setup? = null, post: Post? = null) {
    val thread = setup?.discussion ?: post?.discussion ?: return
    var reply by rememberSaveable(thread.id) { mutableStateOf("") }
    val list = rememberLazyListState()
    LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(horizontal = Pad, vertical = 12.dp)) {
        item {
            Column {
                if (setup != null) SetupBody(model, setup)
                if (post != null) PostBody(model, post,
                    model.room?.positions.orEmpty() + model.profiles[post.author.id]?.positions.orEmpty())
                Gap(22.dp)
                Rule()
                Gap(14.dp)
                Label("React")
                Gap(8.dp)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    reactions.forEach { emoji ->
                        val state = thread.reactions.firstOrNull { it.emoji == emoji }
                        val mine = state?.mine == true
                        Column(Modifier.weight(1f).clip(RoundedCornerShape(15.dp))
                            .background(if (mine) Line else Panel)
                            .border(1.dp, if (mine) PaperWhite else Line, RoundedCornerShape(15.dp))
                            .clickable(enabled = !model.busy, role = Role.Button) {
                                model.write("react", "thread" to thread.id, "emoji" to emoji)
                            }.semantics { selected = mine }.padding(vertical = 8.dp),
                            horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(emoji, fontSize = 17.sp)
                            Text((state?.count ?: 0).toString(), fontFamily = Mono, fontSize = 11.sp,
                                color = if (mine) PaperWhite else Muted)
                        }
                    }
                }
                Gap(24.dp)
                Heading("Discussion · ${thread.comments.size}", 21)
                Gap(14.dp)
                if (model.user == null) {
                    Action("Sign in to reply", Modifier.fillMaxWidth(), bright = false) { model.authPrompt = true }
                } else {
                    Fields("Comment", reply, "Add to the discussion…", { if (it.length <= 600) reply = it }, 2)
                    Gap(8.dp)
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Label("${reply.length} / 600", modifier = Modifier.weight(1f))
                        Action("Reply", enabled = reply.isNotBlank() && !model.busy) {
                            model.write("comment", "thread" to thread.id, "text" to reply.trim()) {
                                reply = ""
                                model.notice("Reply posted")
                            }
                        }
                    }
                }
                Gap(16.dp)
            }
        }
        if (thread.comments.isEmpty()) item { Body("Be the first to comment.") }
        items(thread.comments.reversed(), key = { it.id }) { comment ->
            Rule()
            Column(Modifier.padding(vertical = 16.dp)) {
                Author(model, comment.author, timeLabel(comment.created))
                Gap(10.dp)
                Text(comment.text, fontSize = 15.sp, lineHeight = 22.sp)
            }
        }
    }
}

@Composable
private fun ColumnScope.SetupBody(model: TriggerModel, setup: Setup) {
    val watching = setup.discussion.id in model.room?.watching.orEmpty()
    val priceType = quoteName(model.symbol)
    val unavailable = setup.status == UNAVAILABLE_SIGNAL
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(13.dp)) {
        SetupBadge(setup)
        Column(Modifier.weight(1f)) {
            Heading(setup.name, 26)
            Label("${setup.side} · ${setup.status}", color = direction(setup.side))
        }
    }
    Gap(17.dp)
    if (unavailable) {
        Body("This signal is unavailable. Return to Opportunities to choose a current setup. You can still watch or discuss this strategy.", PaperWhite)
        Gap(12.dp)
    }
    if (setup.ta.isNotBlank()) {
        Label("CoinGecko · $priceType · 1h")
        Gap(5.dp)
        Body(setup.ta, PaperWhite)
        Gap(8.dp)
    }
    Body(setup.reason)
    if (setup.signalId.isNotBlank() && setup.triggered) {
        Gap(10.dp)
        Label("Triggered ${timeLabel(setup.started)}")
    }
    Gap(18.dp)
    Label(when {
        unavailable -> "Selected entry / USD"
        setup.triggered -> "$priceType entry estimate / USD"
        else -> "Trigger level / USD"
    })
    Heading(exactUsd(setup.entry), 34)
    Gap(8.dp)
    RangeBar(setup, model.room?.market?.price)
    Gap(8.dp)
    PairRow("Take profit · TP", exactUsd(setup.target), Up)
    PairRow("Stop loss · SL", exactUsd(setup.stop), Down)
    model.room?.market?.let {
        PairRow(priceType, money(it.price))
        if (!it.liveEnabled) Body(it.paperOnlyReason)
    }
    Source(compact = true)
    Gap(8.dp)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Action(if (watching) "Watching" else "Watch", Modifier.weight(1f), bright = false,
            enabled = !model.busy, icon = if (watching) IconArt.Check else IconArt.Bell) {
            model.write("watch", "thread" to setup.discussion.id) {
                model.notice(if (watching) "Watch removed" else "Watching ${setup.name}. Manage device alerts in your inbox.")
            }
        }
        if (setup.triggered || unavailable) {
            val live = model.room?.market?.canReviewPhoenix(setup, System.currentTimeMillis()) == true
            Action((if (live) "Phoenix " else "Paper ") + setup.side.lowercase(), Modifier.weight(1f),
                accent = direction(setup.side), enabled = !unavailable && !model.busy && model.current(setup)) {
                model.open(Page.Trade(setup, startPhoenix = live))
            }
        }
    }
    Gap(10.dp)
    Body("Watching sends alerts. Orders always need your approval.")
    Gap(18.dp)
    Scorecard(setup.score)
    LinkRow("30-day replay", "Inspect hypothetical entries and exits.", IconArt.Clock) {
        model.open(Page.History(setup))
    }
    Rule()
    if (setup.triggered && setup.signalId.isNotBlank()) SignalTraders(model, setup)
    TechnicalReadout(setup.indicators)
    val signals = model.room?.history.orEmpty().filter {
        it.setupId == setup.discussion.id && it.symbol == model.symbol
    }
    SignalHistory(signals)
}

@Composable
private fun RangeBar(setup: Setup, spot: Double?) {
    Canvas(Modifier.fillMaxWidth().height(28.dp)) {
        val low = minOf(setup.stop, setup.target)
        val high = maxOf(setup.stop, setup.target)
        if (high <= low) return@Canvas
        fun x(value: Double) = 6.dp.toPx() + ((value - low) / (high - low)).toFloat().coerceIn(0f, 1f) *
            (size.width - 12.dp.toPx())
        val y = center.y
        drawLine(Down.copy(alpha = .5f), Offset(x(setup.stop), y), Offset(x(setup.entry), y), 4.dp.toPx(), StrokeCap.Round)
        drawLine(Up.copy(alpha = .5f), Offset(x(setup.entry), y), Offset(x(setup.target), y), 4.dp.toPx(), StrokeCap.Round)
        listOf(setup.stop to Down, setup.entry to Muted, setup.target to Up).forEach { (level, tint) ->
            drawLine(tint, Offset(x(level), y - 6.dp.toPx()), Offset(x(level), y + 6.dp.toPx()), 1.5.dp.toPx())
        }
        if (spot != null && spot in low..high) {
            drawCircle(CanvasBlack, 7.dp.toPx(), Offset(x(spot), y))
            drawCircle(PaperWhite, 4.dp.toPx(), Offset(x(spot), y))
        }
    }
}
