package app.trigger.seeker

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.cos
import kotlin.math.sin

// Keep token identity independent of the direction of the last price move.
private val tokenColors = mapOf(
    "BTC" to Color(0xFFFFAC46), "SOL" to Color(0xFFAD86FF), "ETH" to Color(0xFF8EA6FF),
    "AAVE" to Color(0xFFBF94FF), "HYPE" to Color(0xFF65EBD7), "XRP" to Color(0xFFB9CCDC),
    "JUP" to Color(0xFF78ECD2), "NEAR" to Color(0xFFA3F19E), "ZEC" to Color(0xFFFFC558),
    "SUI" to Color(0xFF63BAFF), "DOGE" to Color(0xFFFFD883), "TAO" to Color(0xFFB9C9DC),
    "AVAX" to Color(0xFFFF626E), "JTO" to Color(0xFF4CEAB1), "LINK" to Color(0xFF578FFF),
    "RAY" to Color(0xFF73AEFF), "PUMP" to Color(0xFF7CEBA2), "ORCA" to Color(0xFFFFDA56),
    "SKR" to Color(0xFFD6CCFF), "FARTCOIN" to Color(0xFFFF976A),
)

internal val PulseFilter.icon get() = when (this) {
    PulseFilter.Whales -> IconArt.Whale
    PulseFilter.News -> IconArt.News
    PulseFilter.Setups -> IconArt.Bolt
    PulseFilter.Callouts -> IconArt.Callouts
    PulseFilter.All -> IconArt.Home
}

@Composable
internal fun PulseBackdrop() {
    Canvas(Modifier.fillMaxSize()) {
        val step = 18.dp.toPx()
        val dot = Color(0xFF282828)
        for (row in 0..(size.height / step).toInt()) {
            for (col in 0..(size.width / step).toInt()) {
                drawCircle(dot, .8.dp.toPx(), Offset(size.width / 2 + (col - (size.width / step).toInt() / 2) * step,
                    (row + .5f) * step))
            }
        }
        drawRect(Brush.verticalGradient(0f to CanvasBlack, .1f to Color.Transparent,
            .9f to Color.Transparent, 1f to CanvasBlack))
    }
}

@Composable
internal fun PulseStage(coins: List<PulseCoin>, filter: PulseFilter, onCoin: (PulseCoin, Satellite?) -> Unit) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = maxWidth.value
        val height = maxHeight.value
        val layout = remember(width, height, coins.size) { pulseLayout(width, height, coins.size) }
        for ((index, coin) in coins.withIndex()) key(coin.symbol) {
            val slot = layout[index]
            val markers = coin.satellites(filter)
            val change = coin.change?.let { signed(it) } ?: "N/A"
            val color = coin.change?.let { changeColor(it) } ?: Muted
            val description = buildString {
                append("${coin.symbol}, $change in 24 hours")
                coin.split?.let { append(", ${it.description}") }
                coin.sampleStatus?.let { append(", ${it.description}") }
                for (marker in markers) {
                    if (marker == Satellite.Callouts) append(", ${coin.calloutCount} Pump.fun callouts")
                    else append(", ${marker.label}")
                }
            }
            // A single accessible coin includes the signal shortcuts as TalkBack actions.
            Box(Modifier.absoluteOffset {
                IntOffset((slot.x - slot.extent).dp.roundToPx(), (slot.y - slot.extent).dp.roundToPx())
            }.size((slot.extent * 2f).dp).clip(CircleShape)
                .clickable(role = Role.Button, onClickLabel = "View ${coin.symbol} details") { onCoin(coin, null) }
                .clearAndSetSemantics {
                    contentDescription = description
                    customActions = markers.map { marker ->
                        CustomAccessibilityAction(marker.label) {
                            onCoin(coin, marker)
                            true
                        }
                    }
                },
                contentAlignment = Alignment.Center) {
                val split = coin.split
                CoinGlass(slot, tokenColors[coin.symbol] ?: Muted, split)
                Column(Modifier.width((slot.radius * 1.68f).dp),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    if (split == null && coin.sampleStatus == null) {
                        AssetMark(coin.symbol, minOf(45f, slot.radius * .59f).dp)
                        Spacer(Modifier.height((slot.radius * .07f).dp))
                        BubbleText(coin.symbol, minOf(25f, slot.radius * .38f), PaperWhite)
                        BubbleText(change, minOf(19f, slot.radius * .30f), color)
                    } else {
                        AssetMark(coin.symbol, minOf(39f, slot.radius * .46f).dp)
                        Spacer(Modifier.height((slot.radius * .035f).dp))
                        BubbleText(coin.symbol, minOf(24f, slot.radius * .335f), PaperWhite)
                        if (split != null) BubbleSplit(slot, split)
                        else coin.sampleStatus?.let { BubbleText(it.label, minOf(16f, slot.radius * .26f), Muted) }
                        Box(Modifier.width((slot.radius * 1.24f).dp)) {
                            BubbleText(change, minOf(16f, slot.radius * .245f), color)
                        }
                    }
                }
                for (marker in markers) key(marker) {
                    SatelliteBadge(slot, marker, coin.calloutCount) { onCoin(coin, marker) }
                }
            }
        }
    }
}

@Composable
private fun BubbleText(value: String, size: Float, color: Color) {
    // Scale text inside the bounded glass only. The sheet uses normal system text sizing.
    val scale = LocalDensity.current.fontScale
    val maximum = (size / scale).sp
    BasicText(value, Modifier.fillMaxWidth(), maxLines = 1, softWrap = false,
        style = TextStyle(textAlign = TextAlign.Center, color = color, fontWeight = Strong,
            letterSpacing = (-.2).sp, fontFeatureSettings = "tnum"),
        autoSize = TextAutoSize.StepBased(minFontSize = minOf(7f, size).div(scale).sp,
            maxFontSize = maximum, stepSize = .5.sp))
}

@Composable
private fun BubbleSplit(slot: PulseCluster, split: AccountSplit) {
    val scale = LocalDensity.current.fontScale
    // Keep both percentages near the widest chord, with letter labels as well
    // as colors on the smallest bubbles. TalkBack uses the full description.
    val compact = slot.radius < 72f
    val value = buildAnnotatedString {
        withStyle(SpanStyle(color = Up)) {
            append(if (compact) "L${split.longPercent}%" else "${split.longPercent}% Long")
        }
        append("  ")
        withStyle(SpanStyle(color = Down)) {
            append(if (compact) "S${split.shortPercent}%" else "${split.shortPercent}% Short")
        }
    }
    BasicText(value, Modifier.fillMaxWidth(), maxLines = 1, softWrap = false,
        style = TextStyle(textAlign = TextAlign.Center, fontWeight = Strong,
            letterSpacing = (-.2f / scale).sp, fontFeatureSettings = "tnum"),
        autoSize = TextAutoSize.StepBased((7f / scale).sp,
            (minOf(16f, slot.radius * .30f).coerceAtLeast(7f) / scale).sp, .5.sp))
}

@Composable
private fun CoinGlass(slot: PulseCluster, color: Color, split: AccountSplit?) {
    Canvas(Modifier.fillMaxSize()) {
        val radius = slot.radius.dp.toPx()
        val ring = (radius * .025f).coerceIn(1.dp.toPx(), 1.7.dp.toPx())
        val halo = radius + slot.badge.dp.toPx()
        drawCircle(Brush.radialGradient(0f to Color.Transparent, radius / halo to color.copy(.14f),
            1f to color.copy(0f), center = center, radius = halo), radius = halo)
        drawCircle(CanvasBlack, radius)
        drawCircle(Brush.radialGradient(
            0f to color.copy(.22f), .59f to color.copy(.06f), 1f to color.copy(.01f),
            center = center - Offset(radius * .37f, radius * .55f), radius = radius * 1.6f), radius)
        drawCircle(Brush.radialGradient(
            .52f to Color.Transparent, .94f to color.copy(.09f), 1f to color.copy(.20f),
            center = center, radius = radius), radius)
        if (split != null) {
            val thickness = (radius * .062f).coerceIn(2.4.dp.toPx(), 4.dp.toPx())
            val r = radius - thickness / 2f
            val corner = center - Offset(r, r)
            val bounds = Size(2 * r, 2 * r)
            val sweep = 360f * split.long / split.total
            val gap = minOf(3f, sweep * .15f, (360f - sweep) * .15f)
            if (sweep > 0) drawArc(Up, -90f - sweep + gap / 2, sweep - gap, false,
                corner, bounds, style = Stroke(thickness))
            if (sweep < 360f) drawArc(Down, -90f + gap / 2, 360f - sweep - gap, false,
                corner, bounds, style = Stroke(thickness))
        } else drawCircle(Brush.linearGradient(
                0f to color, .38f to color.copy(.68f), .7f to color.copy(.86f), 1f to color,
                start = center - Offset(radius, radius), end = center + Offset(radius, radius)),
                radius = radius - ring / 2f, style = Stroke(ring))
        drawCircle(Brush.linearGradient(listOf(PaperWhite.copy(.37f), Color.Transparent),
            start = center - Offset(radius, radius), end = center), radius = radius - ring,
            style = Stroke(.65.dp.toPx()))
    }
}

@Composable
private fun SatelliteBadge(slot: PulseCluster, marker: Satellite, calloutCount: Int?, onClick: () -> Unit) {
    val size = slot.badge.dp
    val tint = if (marker == Satellite.Callouts) Color(0xFFC2B5FF) else marker.side?.let(::direction) ?: PaperWhite
    // Keep the entire hit area stable. Narrow badges retain the megaphone
    // and announce the exact count through the accessible coin description.
    val count = when {
        marker != Satellite.Callouts || calloutCount == null || calloutCount <= 0 -> null
        calloutCount <= 9 && size >= 23.dp -> calloutCount.toString()
        calloutCount <= 99 && size >= 27.dp -> calloutCount.toString()
        calloutCount > 99 && size >= 34.dp -> "99+"
        else -> null
    }
    val radians = Math.toRadians((slot.tilt + marker.angle).toDouble())
    val x = (slot.orbit * cos(radians)).toFloat().dp
    val y = (slot.orbit * sin(radians)).toFloat().dp
    Box(Modifier.absoluteOffset(x, y).size(size).clip(CircleShape).background(CanvasBlack)
        .clickable(role = Role.Button, onClickLabel = marker.label, onClick = onClick),
        contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            drawCircle(Brush.verticalGradient(listOf(tint.copy(.25f), tint.copy(.07f))))
            drawCircle(tint.copy(.85f), radius = this.size.minDimension / 2f - .55.dp.toPx(),
                style = Stroke(1.dp.toPx()))
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (count != null) {
                Glyph(marker.kind.icon, size * .42f, tint, 2f)
                Spacer(Modifier.width(size * .03f))
                val ratio = when (count.length) { 1 -> .38f; 2 -> .32f; else -> .25f }
                BasicText(count, maxLines = 1, style = TextStyle(color = tint, fontWeight = Strong,
                    fontSize = (slot.badge * ratio / LocalDensity.current.fontScale).sp))
            } else if (marker.side != null) {
                Glyph(marker.kind.icon, size * .49f, tint, 2f)
                Glyph(if (marker.side == "Long") IconArt.UpRight else IconArt.DownRight, size * .32f, tint, 3f)
            } else Glyph(marker.kind.icon, size * .55f, tint, 2f)
        }
    }
}
