package app.trigger.seeker

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun AccountSplitMeter(split: AccountSplit, detailed: Boolean = false) {
    Column(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            Text("${split.longPercent}% Long" + if (detailed) " (${split.long})" else "",
                Modifier.weight(1f), color = Up, fontSize = 14.sp, fontWeight = Strong)
            if (!detailed) Text("${split.total} sampled", color = Muted, fontSize = 12.sp)
            Text("${split.shortPercent}% Short" + if (detailed) " (${split.short})" else "",
                Modifier.weight(1f), textAlign = TextAlign.End, color = Down, fontSize = 14.sp, fontWeight = Strong)
        }
        Gap(5.dp)
        Canvas(Modifier.fillMaxWidth().height(5.dp).clip(CircleShape)) {
            val end = size.width * split.long / split.total
            val gap = minOf(1.dp.toPx(), end * .1f, (size.width - end) * .1f)
            drawRect(Up, size = Size(end - gap, size.height))
            drawRect(Down, Offset(end + gap, 0f), Size(size.width - end - gap, size.height))
        }
        if (detailed) {
            Gap(6.dp)
            Text("${split.total} sampled accounts · ${timeLabel(split.observed, "HH:mm:ss")}",
                fontSize = 13.sp, color = Muted)
            Text("Hyperliquid ${split.hyperliquid} · Phoenix ${split.phoenix}", fontSize = 13.sp, color = Muted)
        }
    }
}

@Composable
internal fun PulseList(coins: List<PulseCoin>, filter: PulseFilter, onCoin: (PulseCoin, Satellite?) -> Unit) {
    LazyColumn(Modifier.fillMaxSize()) {
        items(coins, key = { it.symbol }) { coin ->
            Column(Modifier.fillMaxWidth().clickable(role = Role.Button,
                onClickLabel = "View ${coin.symbol} details") { onCoin(coin, null) }
                .padding(horizontal = Pad, vertical = 13.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    AssetMark(coin.symbol, 32.dp)
                    Heading(coin.symbol, 17, Modifier.weight(1f))
                    Column(Modifier.weight(1.15f), horizontalAlignment = Alignment.End) {
                        Text(money(coin.price), fontWeight = Strong, fontSize = 15.sp)
                        Text((coin.change?.let { signed(it) } ?: "N/A") + " · 24h",
                            color = coin.change?.let(::changeColor) ?: Muted, fontSize = 13.sp)
                    }
                    Glyph(IconArt.Next, 16.dp, Muted)
                }
                coin.split?.let {
                    Gap(8.dp)
                    AccountSplitMeter(it)
                }
                coin.sampleStatus?.let { Body("Long / short · ${it.description}") }
                val signals = coin.satellites(filter)
                if (signals.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    for (signal in signals) {
                        val tint = signal.side?.let(::direction) ?: PaperWhite
                        Box(Modifier.heightIn(min = 46.dp).clickable(role = Role.Button) { onCoin(coin, signal) },
                            contentAlignment = Alignment.Center) {
                            Row(Modifier.background(Panel, CircleShape).padding(vertical = 7.dp, horizontal = 10.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                                Glyph(signal.kind.icon, 16.dp, tint)
                                Text(if (signal == Satellite.Callouts) "Callouts ${coin.calloutCount}" else signal.label,
                                    fontSize = 13.sp, color = tint)
                            }
                        }
                    }
                }
            }
            Rule()
        }
    }
}
