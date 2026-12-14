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
import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@Composable
fun SettingsScreen(model: TriggerModel, onboarding: Boolean = false) {
    var address by rememberSaveable(model.origin) { mutableStateOf(model.origin) }
    val next = normalizeOrigin(address, BuildConfig.DEBUG)
    val replacing = next != model.origin && model.user != null
    var warning by rememberSaveable { mutableStateOf(false) }
    ScrollPage {
        if (onboarding) {
            Gap(20.dp)
            Mark(56.dp)
            Gap(23.dp)
            Heading("Connect to Trigger", 31)
            Gap(9.dp)
            Body(model.failure ?: "Enter your server address to see live markets and community setups.")
            Gap(20.dp)
        } else {
            Heading("Connection", 24)
            Gap(9.dp)
            Body("Use a trusted Trigger server. It provides your market data, account and order previews.")
            Gap(23.dp)
        }
        Fields("Server address", address, "https://", { address = it }, keyboard = KeyboardType.Uri)
        Gap(10.dp)
        if (BuildConfig.DEBUG) {
            Body("For a local server, connect this phone by USB and run the command below on your computer. You can also use HTTPS.")
            Gap(10.dp)
            SelectionContainer {
                Text("adb reverse tcp:8787 tcp:8787", Modifier.fillMaxWidth().background(Panel, RoundedCornerShape(10.dp))
                    .padding(12.dp), fontFamily = Mono, fontSize = 13.sp)
            }
        } else Body("Use an HTTPS address with no path or query.")
        if (next == null && address.isNotBlank()) {
            Gap(10.dp)
            Body("Enter a valid HTTPS server address.", PaperWhite)
        }
        Gap(22.dp)
        Action(if (next == model.origin) "Retry connection" else "Connect",
            Modifier.fillMaxWidth(), enabled = next != null && !model.busy,
            loading = model.fetching && model.room == null && model.origin == next) {
            if (replacing) warning = true else model.setServer(address)
        }
        if (BuildConfig.DEBUG && address != LOCAL) {
            Gap(10.dp)
            Action("Use local server", Modifier.fillMaxWidth(), bright = false) { address = LOCAL }
        }
        Gap(26.dp)
        Rule()
        if (model.user != null) {
            AlertPreferences(model)
            Rule()
        }
        if (onboarding) {
            LinkRow("Choose another market", "Try a different symbol if the selected quote is unavailable.") {
                model.open(Page.Markets)
            }
            Rule()
        }
        Gap(20.dp)
        Label("Trigger / Android · ${BuildConfig.VERSION_NAME}")
        Gap(8.dp)
        Body("CoinGecko supplies crypto spot prices, tokenized reference prices and charts. Phoenix supplies perpetual market data and verified positions.")
        Source()
    }
    if (warning) Confirm("Switch server?", "This signs you out on this device. A guest profile can’t be recovered after you switch.",
        "Switch server", { warning = false }) {
        warning = false
        model.setServer(address)
    }
}

@Composable
fun AlertPreferences(model: TriggerModel) {
    val context = LocalContext.current
    val live by LiveAlertsService.active.collectAsStateWithLifecycle()
    val request = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        model.notifications(allowed)
    }
    Row(Modifier.fillMaxWidth().padding(vertical = 18.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text("Device alerts", fontWeight = Strong)
            Gap(4.dp)
            Body("Get setup alerts, replies and exits from traders and positions you follow. Android checks about every 15 minutes and may delay alerts.")
        }
        Switch(model.notifying, onCheckedChange = { enabled ->
            if (enabled && Build.VERSION.SDK_INT >= 33 && !context.canNotify())
                request.launch(Manifest.permission.POST_NOTIFICATIONS)
            else model.notifications(enabled)
        }, modifier = Modifier.semantics { contentDescription = "Device alerts" })
    }
    if (!context.canNotify() || model.notifying && !context.channelEnabled(LIVE_CHANNEL)) {
        TextButton(onClick = {
            context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
        }) { Text("Android notification settings") }
    }
    AnimatedVisibility(model.notifying) {
        Column {
            Column(Modifier.fillMaxWidth().background(Panel, RoundedCornerShape(16.dp)).padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Live alerts", Modifier.weight(1f), fontWeight = Strong, fontSize = 17.sp)
                    Pill(if (live) "Running" else "1 hour", color = if (live) Up else PaperWhite)
                }
                Gap(6.dp)
                Body("Check every 20 seconds for up to an hour with an ongoing notification. Uses extra battery. Delivery can vary.")
                Gap(14.dp)
                Action(if (live) "Stop live alerts" else "Start for 1 hour", Modifier.fillMaxWidth(),
                    icon = if (live) IconArt.Close else IconArt.Clock) { model.liveAlerts(!live) }
            }
            Row(Modifier.fillMaxWidth().padding(vertical = 16.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f)) {
                    Text("Lock screen signals", fontWeight = Strong)
                    Gap(4.dp)
                    Body("Show setup signals while locked. Replies and position exits stay private.")
                }
                Switch(model.lockScreenSignals, onCheckedChange = model::showOnLockScreen,
                    modifier = Modifier.semantics { contentDescription = "Lock screen signals" })
            }
        }
    }
}

@Composable
fun AlertsScreen(model: TriggerModel) {
    if (model.user == null) {
        ScrollPage { SignIn(model) }
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = Pad, vertical = 12.dp)) {
        item {
            AlertPreferences(model)
            Rule()
            if (model.room != null) {
                LinkRow("Follow traders", "Choose a ${model.symbol} profile to hear about new theses and exits.", IconArt.Profile) {
                    model.open(Page.People)
                }
                Rule()
            }
            Spacer(Modifier.height(20.dp))
            Heading("Updates", 21)
            if (model.alerts.isEmpty()) {
                Spacer(Modifier.height(10.dp))
                Body("New alerts will appear here.")
            }
        }
        items(model.alerts, key = { it.id }) { alert ->
            val label = when {
                alert.copyMarket() != null -> " · Copy Trade"
                alert.validExit -> " · Review exit"
                alert.destination() != null -> " · Check signal"
                else -> ""
            }
            LinkRow(alert.text, timeLabel(alert.time) + label) { model.openAlert(alert) }
            Rule()
        }
        item {
            Spacer(Modifier.height(20.dp))
            Heading("Watching", 21)
            Spacer(Modifier.height(8.dp))
        }
        val watched = model.room?.watching.orEmpty().sorted()
        if (watched.isEmpty()) item {
            Body("Tap Watch on a setup to get an alert when it triggers.")
            Spacer(Modifier.height(20.dp))
        }
        items(watched) { thread ->
            val symbol = thread.substringBefore('-')
            val name = thread.substringAfter('-').replaceFirstChar { it.uppercase() }
            LinkRow("$symbol · $name") {
                val setup = model.room?.strategies?.find { it.discussion.id == thread }
                if (setup != null) model.open(Page.Strategy(setup)) else model.chooseMarket(symbol)
            }
        }
    }
}

@Composable
fun Confirm(title: String, text: String, action: String, cancel: () -> Unit, confirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = cancel, title = { Heading(title, 22) }, text = { Body(text) },
        confirmButton = { TextButton(onClick = confirm) { Text(action) } },
        dismissButton = { TextButton(onClick = cancel) { Text("Cancel", color = Muted) } },
    )
}

@Composable
fun AuthDialog(model: TriggerModel) {
    AlertDialog(onDismissRequest = { model.authPrompt = false },
        title = { Heading("Join Trigger", 23) },
        text = { SignIn(model, full = false) },
        confirmButton = { TextButton(onClick = { model.authPrompt = false }) { Text("Cancel") } })
}

@Composable
fun SignIn(model: TriggerModel, full: Boolean = true) {
    val host = LocalActivity.current as ComponentActivity
    Column {
        if (full) {
            Gap(28.dp)
            Mark(53.dp)
            Gap(26.dp)
            Heading("Your profile", 31)
            Gap(12.dp)
        }
        Body("Connect a Solana wallet to sign a login message. This verifies your address without transferring funds.")
        Gap(10.dp)
        Body("Guest profiles can post, follow and paper trade on this device. Handles and shared positions are public.")
        Gap(22.dp)
        Action("Connect wallet", Modifier.fillMaxWidth(), enabled = !model.busy, icon = IconArt.Wallet,
            loading = model.busy) {
            model.authPrompt = false
            model.login(host)
        }
        Gap(10.dp)
        Action("Continue as guest", Modifier.fillMaxWidth(), bright = false, enabled = !model.busy) {
            model.authPrompt = false
            model.guest()
        }
        if (full) {
            Gap(20.dp)
            Rule()
            LinkRow("Server settings", model.origin.ifBlank { "Choose your Trigger server" }) { model.open(Page.Settings) }
        }
    }
}

@Composable
fun ProfileScreen(model: TriggerModel, account: User?) {
    if (account == null) {
        ScrollPage { SignIn(model) }
        return
    }
    val host = LocalActivity.current as ComponentActivity
    val profile = model.profiles[account.id]
    val now = positionTime(profile?.positions.orEmpty())
    val user = profile?.user ?: account
    val mine = model.user?.id == user.id
    var dialog by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable(user.name) { mutableStateOf(user.name) }
    var section by rememberSaveable { mutableStateOf("Positions") }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = Pad, vertical = 12.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Avatar(user, 56.dp)
                Column(Modifier.weight(1f)) {
                    Text("@${user.name}", fontSize = 21.sp, fontWeight = Strong, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(4.dp))
                    if (user.wallet) SelectionContainer { Label(shorten(user.address)) } else Label("Guest")
                }
                if (mine) TappableIcon(IconArt.Write, "Edit handle") { dialog = "edit" }
            }
            Spacer(Modifier.height(20.dp))
            if (!mine) {
                val follows = profile?.following ?: (user.id in model.room?.following.orEmpty())
                Action(if (follows) "Unfollow" else "Follow", Modifier.fillMaxWidth(), bright = !follows,
                    enabled = !model.busy, icon = if (follows) IconArt.Check else IconArt.Plus) {
                    model.write("follow", "userId" to user.id) {
                        model.notice(if (follows) "Unfollowed @${user.name}" else "Following @${user.name}. Check Alerts for exits.")
                    }
                }
                if (follows) LinkRow("Manage alerts", "Get device alerts for new theses and exits.", IconArt.Bell) {
                    model.open(Page.Inbox)
                } else {
                    Spacer(Modifier.height(8.dp))
                    Body("Follow to see new theses and position exits in Alerts.")
                }
                Spacer(Modifier.height(18.dp))
            }
            if (profile != null) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Stat("Followers", profile.followers.toString())
                    Stat("Theses", profile.posts.size.toString())
                    Stat("Open trades", profile.positions.count { it.confirmedOpen(now) }.toString())
                }
                Spacer(Modifier.height(20.dp))
                profile.currentReputation(now)?.let {
                    SharedRecord(it)
                    Spacer(Modifier.height(18.dp))
                }
            }
            if (mine) {
                if (user.wallet) {
                    LinkRow("Phoenix account", "Balances, deposits, live positions and withdrawals", IconArt.Wallet) {
                        model.openFunds()
                    }
                } else {
                    Action("Connect wallet", Modifier.fillMaxWidth(), icon = IconArt.Wallet, enabled = !model.busy) {
                        dialog = "wallet"
                    }
                    Spacer(Modifier.height(8.dp))
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Action("Alerts", Modifier.weight(1f), bright = false, icon = IconArt.Bell) { model.open(Page.Inbox) }
                    Action("Sign out", Modifier.weight(1f), bright = false, enabled = !model.busy) { dialog = "out" }
                }
            }
            Spacer(Modifier.height(24.dp))
            Choices(listOf("Positions", "Theses"), section, Modifier.fillMaxWidth()) { section = it }
            Spacer(Modifier.height(12.dp))
        }
        if (profile == null) {
            item {
                val error = model.profileErrors[user.id]
                if (error != null) LinkRow("Retry profile", error, IconArt.Refresh) {
                    model.fetchProfile(user.id)
                } else CircularProgressIndicator(Modifier.padding(20.dp).size(24.dp))
            }
        } else if (section == "Positions") {
            if (profile.positions.isEmpty()) item {
                Empty("No shared positions", "Public Phoenix positions and paper trades will appear here.", IconArt.Positions)
            }
            items(profile.positions, key = { it.id }) { PositionRow(model, it, showAuthor = false) }
        } else {
            if (profile.posts.isEmpty()) item {
                Empty("No theses yet", "Published market views will appear here.", IconArt.Write)
            }
            items(profile.posts, key = { it.discussion.id }) { PostRow(model, it, profile.positions) }
        }
    }
    when (dialog) {
        "edit" -> AlertDialog(onDismissRequest = { dialog = "" }, title = { Heading("Edit profile", 22) },
            text = { Fields("Handle", name, "3 to 20 letters, digits or _", { if (it.length <= 20) name = it }) },
            dismissButton = { TextButton({ dialog = "" }) { Text("Cancel") } },
            confirmButton = {
                TextButton(onClick = {
                    dialog = ""
                    model.write("name", "name" to name)
                }, enabled = name.matches(Regex("[A-Za-z0-9_]{3,20}")) && !model.busy) { Text("Save") }
            })
        "out" -> Confirm("Sign out?", if (user.wallet) "You can sign back in with the same wallet."
            else "You won’t be able to recover this guest profile after signing out.",
            "Sign out", { dialog = "" }) { dialog = ""; model.logout() }
        "wallet" -> Confirm("Switch profile?", "Your wallet uses a separate profile. You’ll lose access to this guest profile after signing in.",
            "Connect", { dialog = "" }) { dialog = ""; model.login(host) }
    }
}
