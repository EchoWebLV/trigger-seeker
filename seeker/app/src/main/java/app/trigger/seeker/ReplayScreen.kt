package app.trigger.seeker

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs

@Composable
fun ReplayScreen(model: TriggerModel, setup: Setup) {
    val result = model.replay
    val error = model.replayError
    if (error != null) {
        ScrollPage {
            Empty("Replay unavailable", error, IconArt.Clock) {
                Action("Retry") { model.refresh() }
            }
        }
        return
    }
    if (result == null) {
        Loading()
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = Pad, vertical = 14.dp)) {
        item {
            Column {
                Heading("${model.symbol} · ${setup.name}", 26)
                Gap(6.dp)
                Label("Hypothetical · ${timeLabel(result.updated)}")
                Gap(20.dp)
                Rule()
                Gap(14.dp)
                Scorecard(result.score ?: Score(result.trades.size, result.positive, result.mean, null,
                    result.trades.count { it.net < 0 }))
                Gap(14.dp)
                Rule()
                if (result.trades.isNotEmpty()) {
                    Gap(16.dp)
                    ReturnBars(result.trades)
                    Gap(12.dp)
                    Label("Net by trade · oldest to newest")
                }
                Gap(20.dp)
                Body("Uses hourly CoinGecko ${quoteName(model.symbol).lowercase()} samples. Each trade enters at the trigger sample and exits at a stop, target or after 12 hours. The replay deducts 0.055% per side and excludes funding, leverage and moves between samples.")
                Source()
                Heading("Occurrences", 21)
                Gap(10.dp)
                if (result.trades.isEmpty()) Body("No completed occurrences in this window.")
            }
        }
        items(result.trades, key = { it.start }) { trade ->
            Column(Modifier.fillMaxWidth().padding(vertical = 16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Glyph(if (trade.side == "Long") IconArt.UpRight else IconArt.DownRight, 19.dp, direction(trade.side))
                    Spacer(Modifier.width(6.dp))
                    Text(trade.side, Modifier.weight(1f), color = direction(trade.side), fontSize = 17.sp, fontWeight = Strong)
                    Text(signed(trade.net), color = changeColor(trade.net), fontSize = 19.sp, fontWeight = Strong)
                }
                Gap(6.dp)
                PairRow("Entry · ${timeLabel(trade.start)}", money(trade.entry))
                PairRow("Exit · ${timeLabel(trade.end)}", money(trade.exit))
            }
            Rule()
        }
    }
}

@Composable
private fun ReturnBars(trades: List<Occurrence>) {
    Canvas(Modifier.fillMaxWidth().height(104.dp).semantics {
        contentDescription = "Net percentage return for each trade, with detailed results below"
    }) {
        val scale = trades.maxOf { abs(it.net) }.coerceAtLeast(.0001)
        val width = size.width / trades.size
        drawLine(Line, Offset(0f, center.y), Offset(size.width, center.y), 1.dp.toPx())
        trades.asReversed().forEachIndexed { index, trade ->
            val x = width * (index + .5f)
            val h = (trade.net / scale).toFloat() * (center.y - 5.dp.toPx())
            drawLine(changeColor(trade.net), Offset(x, center.y), Offset(x, center.y - h),
                strokeWidth = minOf(width * .65f, 9.dp.toPx()), cap = StrokeCap.Butt)
        }
    }
}
