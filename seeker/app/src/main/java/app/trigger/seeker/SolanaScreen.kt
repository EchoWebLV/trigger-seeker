package app.trigger.seeker

import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import java.util.Locale

private fun poolAmount(value: Double?) = when (value) {
    null -> "N/A"
    0.0 -> money(0.0)
    else -> compact(value)
}

private fun quote(price: Double) = if (price >= 1) money(price) else indicativeUsd(price)
private fun activity(count: Long?) = count?.let { String.format(Locale.US, "%,d", it) } ?: "N/A"

@Composable
internal fun SolanaScreen(origin: String) {
    val focus = LocalFocusManager.current
    val list = rememberLazyListState()
    var input by rememberSaveable { mutableStateOf("") }
    var mint by rememberSaveable { mutableStateOf("") }
    var refresh by remember { mutableIntStateOf(0) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var feed by remember(origin, mint) { mutableStateOf<SolanaFeed?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember(origin, mint) { mutableStateOf<String?>(null) }
    var invalid by rememberSaveable { mutableStateOf(false) }
    fun search() {
        focus.clearFocus()
        val key = input.trim()
        invalid = key.isNotEmpty() && !isSolanaKey(key)
        if (!invalid) {
            mint = key
            refresh++
        }
    }
    LaunchedEffect(origin, mint, refresh) {
        loading = true
        error = null
        try {
            feed = fetchPools(origin, mint)
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            feed = feed?.copy(stale = true)
            error = if (e is ServerError) e.message else "Couldn’t load Solana pools. Check your connection."
        } finally {
            loading = false
        }
    }

    val data = feed
    LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(horizontal = Pad, vertical = 10.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Heading("Solana pools", 28, Modifier.weight(1f))
                TappableIcon(IconArt.Refresh, "Refresh pools") { refresh++ }
            }
            Body("Research only. Token names can repeat. Verify the mint before relying on a price.")
            Spacer(Modifier.height(14.dp))
            OutlinedTextField(
                value = input, onValueChange = { input = it.trim().take(128); invalid = false },
                singleLine = true, isError = invalid,
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Solana mint address" },
                placeholder = { Text("Paste a full mint address", color = Muted, fontSize = 14.sp) },
                shape = RoundedCornerShape(16.dp),
                colors = OutlinedTextFieldDefaults.colors(unfocusedBorderColor = Line),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, autoCorrectEnabled = false,
                    imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { search() }),
                trailingIcon = {
                    if (input.isNotEmpty() || mint.isNotEmpty()) TextButton(onClick = { search() }) { Text("Find") }
                    else Glyph(IconArt.Explore, 20.dp, Muted)
                }
            )
            if (invalid) Body("Enter a full Solana mint address.", Down)
            Row(Modifier.fillMaxWidth().heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
                Source(compact = true)
                Spacer(Modifier.weight(1f))
                if (mint.isNotEmpty() || input.isNotEmpty()) TextButton(onClick = { input = ""; search() }) { Text("Clear") }
            }
            if (loading) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp))
            val title = if (mint.isEmpty()) "Trending" else shorten(mint)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f), fontSize = 18.sp, fontWeight = Strong)
                if (data != null) Label((if (data.stale) "Stale · " else "Updated ") + timeLabel(data.updated, "HH:mm"),
                    color = if (data.stale) Down else Muted)
            }
            Spacer(Modifier.height(10.dp))
            Rule()
            if (error != null) LinkRow("Retry pools", error, IconArt.Refresh) { refresh++ }
            if (data == null && loading) {
                Spacer(Modifier.height(16.dp))
                Label("Checking Solana pools")
            }
            if (data?.items?.isEmpty() == true && !loading && error == null) {
                Empty("No pools found", if (mint.isEmpty()) "Refresh to check for new pools."
                    else "Check the mint address. Some tokens have no priced pool.", IconArt.Explore)
            }
        }
        items(data?.items.orEmpty(), key = { it.mint }) { row ->
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Research pool") {
                focus.clearFocus()
                selected = row.mint
            }.padding(vertical = 15.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f)) {
                    Text(row.symbol, fontWeight = Strong, fontSize = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(shorten(row.mint) + " · " + poolAmount(row.liquidity) + " liq.", color = Muted,
                        fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(quote(row.price), fontWeight = Strong, fontSize = 15.sp)
                    Text((row.change?.let { signed(it) } ?: "N/A") + " · 24h", color = row.change?.let(::changeColor) ?: Muted,
                        fontSize = 13.sp)
                }
                Glyph(IconArt.Next, 15.dp, Muted)
            }
            Rule()
        }
    }
    data?.items?.find { it.mint == selected }?.let { row ->
        PoolDetails(row, data) { selected = null }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PoolDetails(item: SolanaPool, data: SolanaFeed, dismiss: () -> Unit) {
    val context = LocalContext.current
    ModalBottomSheet(onDismissRequest = dismiss, containerColor = CanvasBlack, contentColor = PaperWhite,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = Pad)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Label("Solana · Research only", Modifier.weight(1f))
                TappableIcon(IconArt.Close, "Close pool", onClick = dismiss)
            }
            Heading(item.symbol, 26)
            Body(item.name)
            Gap()
            Heading(quote(item.price), 32)
            Text((item.change?.let { signed(it) } ?: "N/A") + " · 24h", color = item.change?.let(::changeColor) ?: Muted)
            Gap()
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Panel).padding(16.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Stat("Liquidity", poolAmount(item.liquidity))
                    Stat("Volume · 24h", poolAmount(item.volume))
                }
                Gap()
                val buys = item.buys
                val sells = item.sells
                if (buys != null && sells != null && (buys > 0 || sells > 0)) {
                    val fraction = buys.toFloat() / (buys.toFloat() + sells.toFloat())
                    Box(Modifier.fillMaxWidth().height(5.dp).clip(RoundedCornerShape(5.dp)).background(Down)) {
                        Spacer(Modifier.fillMaxHeight().fillMaxWidth(fraction).background(Up))
                    }
                    Gap(8.dp)
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Stat("Buys · 24h", activity(buys), Up)
                    Stat("Sells · 24h", activity(sells), Down)
                }
            }
            Gap()
            Label("Token mint")
            Gap(6.dp)
            Text(item.mint, fontFamily = Mono, fontSize = 14.sp, lineHeight = 20.sp)
            Gap(12.dp)
            Action("Copy mint", Modifier.fillMaxWidth()) {
                context.getSystemService(ClipboardManager::class.java)
                    .setPrimaryClip(ClipData.newPlainText("Solana mint", item.mint))
                if (Build.VERSION.SDK_INT <= 32) Toast.makeText(context, "Mint copied", Toast.LENGTH_SHORT).show()
            }
            poolUrl(item.pool)?.let { url ->
                LinkRow("View pool on GeckoTerminal", shorten(item.pool), IconArt.UpRight) { context.browse(url) }
            }
            Label((if (data.stale) "Stale · " else "Updated ") + timeLabel(data.updated), color = if (data.stale) Down else Muted)
            Source()
            Gap()
        }
    }
}
