package app.trigger.seeker

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs

private const val PLOT_HEIGHT = 232
private const val INSET = 19
private const val SPAN = PLOT_HEIGHT - INSET * 2
private data class Handle(val price: Double, val tag: Float, val target: Boolean)
private data class Drag(val handle: Handle, val axis: PriceAxis)

private fun PriceAxis.y(price: Double) = INSET + fraction(price) * SPAN

// Separate touch targets when the stop and target are both tight. The price lines
// stay on their actual values, with a short diagonal joining each displaced tag.
private fun handles(axis: PriceAxis, levels: Levels): List<Handle> {
    val top = maxOf(levels.stop, levels.target)
    val bottom = minOf(levels.stop, levels.target)
    val upper = axis.y(top)
    val lower = axis.y(bottom)
    val center = ((upper + lower) / 2).coerceIn(INSET + 22f, PLOT_HEIGHT - INSET - 22f)
    return listOf(
        Handle(top, minOf(upper, center - 22), top == levels.target),
        Handle(bottom, maxOf(lower, center + 22), bottom == levels.target),
    )
}

@Composable
internal fun TradeChart(
    series: List<Point>, levels: Levels, side: String, enabled: Boolean, onDrag: (Boolean, Double) -> Unit,
) {
    val points = remember(series) { series.filter { it.value.isFinite() && it.value > 0 } }
    var drag by remember { mutableStateOf<Drag?>(null) }
    val axis = drag?.axis ?: PriceAxis.fit(points, levels)
    val handles = handles(axis, levels)
    val currentAxis by rememberUpdatedState(axis)
    val currentHandles by rememberUpdatedState(handles)
    val update by rememberUpdatedState(onDrag)
    val haptic = LocalHapticFeedback.current
    val reveal = remember { Animatable(0f) }
    LaunchedEffect(Unit) { reveal.animateTo(1f, tween(620)) }
    val description = "Fixed entry ${indicativeUsd(levels.entry)}, take profit ${exactUsd(levels.target)}, " +
        "stop loss ${exactUsd(levels.stop)}. Edit these exits in the fields below."
    val shape = RoundedCornerShape(18.dp)
    Box(Modifier.fillMaxWidth().height(PLOT_HEIGHT.dp).clip(shape).background(Panel).border(1.dp, Line, shape)
        .semantics(mergeDescendants = true) { contentDescription = description }
        .pointerInput(levels.entry, side, enabled) {
            if (!enabled) return@pointerInput
            awaitEachGesture {
                val down = awaitFirstDown()
                val isTag = down.position.x > size.width * .61f
                val y = down.position.y / density
                val scale = currentAxis
                fun distance(h: Handle) = abs(y - if (isTag) h.tag else scale.y(h.price))
                val handle = currentHandles.minBy(::distance)
                if (distance(handle) > 22f) return@awaitEachGesture
                down.consume()
                drag = Drag(handle, scale)
                haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                val origin = scale.fraction(handle.price)
                try {
                    while (true) {
                        val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed || change.isConsumed) break
                        change.consume()
                        val delta = change.position.y - down.position.y
                        if (delta == 0f) continue
                        val above = (side == "Long") == handle.target
                        update(handle.target, scale.dragged(origin + delta / SPAN.dp.toPx(), levels.entry, above))
                    }
                } finally {
                    drag = null
                }
            }
        }) {
        Canvas(Modifier.matchParentSize()) {
            val left = 12.dp.toPx()
            val right = size.width - left
            val entryY = axis.y(levels.entry).dp.toPx()
            val guide = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 5.dp.toPx()))
            repeat(5) {
                val x = left + (right - left) * it / 4
                drawLine(Line, Offset(x, 0f), Offset(x, size.height), .8.dp.toPx(), pathEffect = guide)
            }
            handles.forEach { handle ->
                val y = axis.y(handle.price).dp.toPx()
                val tint = if (handle.target) Up else Down
                val start = tint.copy(alpha = if (drag?.handle?.target == handle.target) .22f else .13f)
                val end = tint.copy(alpha = .01f)
                drawRect(Brush.verticalGradient(if (y < entryY) listOf(start, end) else listOf(end, start),
                    minOf(entryY, y), maxOf(entryY, y)), Offset(0f, minOf(y, entryY)),
                    Size(size.width, abs(y - entryY)))
            }
            if (points.size >= 2) {
                val from = points.first().time
                val duration = (points.last().time - from).coerceAtLeast(1)
                val path = Path()
                var latest = Offset.Zero
                points.forEachIndexed { index, point ->
                    latest = Offset(left + (right - left) * ((point.time - from).toFloat() / duration),
                        axis.y(point.value).dp.toPx())
                    if (index == 0) path.moveTo(latest.x, latest.y) else path.lineTo(latest.x, latest.y)
                }
                clipRect(right = size.width * reveal.value) {
                    drawPath(path, CanvasBlack.copy(alpha = .25f), style = Stroke(5.dp.toPx(), join = StrokeJoin.Round))
                    drawPath(path, PaperWhite.copy(alpha = .72f), style = Stroke(1.5.dp.toPx(), join = StrokeJoin.Round))
                    drawCircle(PaperWhite, 3.dp.toPx(), latest)
                }
            }
            drawLine(Muted, Offset(0f, entryY), Offset(size.width, entryY), 1.dp.toPx(), pathEffect = guide)
            handles.forEach { h ->
                val y = axis.y(h.price).dp.toPx()
                val tint = if (h.target) Up else Down
                val stroke = if (drag?.handle?.target == h.target) 2.dp.toPx() else 1.25.dp.toPx()
                drawLine(tint, Offset(0f, y), Offset(right, y), stroke,
                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(6.dp.toPx(), 4.dp.toPx())))
                if (h.tag.dp.toPx() != y) drawLine(tint, Offset(size.width * .51f, y),
                    Offset(size.width * .63f, h.tag.dp.toPx()), stroke)
            }
        }
        PriceTag("Entry", levels.entry, PaperWhite, false,
            Modifier.align(Alignment.TopStart).offset(x = 8.dp, y = (axis.y(levels.entry) - 15).dp))
        handles.forEach { h ->
            val tint = if (h.target) Up else Down
            val active = drag?.handle?.target == h.target
            val fill by animateColorAsState(if (active) PaperWhite else tint, tween(130))
            PriceTag(if (h.target) "TP" else "SL", h.price, fill, true,
                Modifier.align(Alignment.TopEnd).offset(x = (-8).dp, y = (h.tag - 15).dp))
        }
    }
}

@Composable
private fun PriceTag(name: String, price: Double, tint: Color, draggable: Boolean, modifier: Modifier) {
    val shape = RoundedCornerShape(8.dp)
    Row(modifier.fillMaxWidth(.39f).height(30.dp).background(if (draggable) tint else CanvasBlack, shape)
        .border(.75.dp, if (draggable) tint else Line, shape).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (draggable) Canvas(Modifier.size(10.dp)) {
            listOf(.34f, .66f).forEach {
                drawLine(CanvasBlack, Offset(0f, size.height * it), Offset(size.width, size.height * it), 1.2.dp.toPx())
            }
        }
        val label = if (draggable) exactUsd(price) else indicativeUsd(price)
        BasicText("$name  $label", Modifier.weight(1f), maxLines = 1,
            style = TextStyle(color = if (draggable) CanvasBlack else PaperWhite, fontWeight = Strong,
                fontFeatureSettings = "tnum", letterSpacing = (-.2).sp),
            autoSize = TextAutoSize.StepBased(minFontSize = 9.sp, maxFontSize = 13.sp, stepSize = .5.sp))
    }
}
