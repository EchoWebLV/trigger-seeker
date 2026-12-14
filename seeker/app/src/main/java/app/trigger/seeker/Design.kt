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
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.content.Context
import android.content.Intent
import androidx.core.net.toUri
import android.widget.Toast
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp

val CanvasBlack = Color(0xFF080808)
val PaperWhite = Color(0xFFF9F9F9)
val Panel = Color(0xFF141414)
val Line = Color(0xFF292929)
val Muted = Color(0xFFA3A3A3)
val Up = Color(0xFF37D996)
val Down = Color(0xFFFF666F)
val Pad = 20.dp
val Mono = FontFamily.Monospace
val Strong = FontWeight.SemiBold
fun direction(side: String) = when (side) { "Long" -> Up; "Short" -> Down; else -> Muted }
fun changeColor(v: Double) = when { !v.isFinite() -> Muted; v > 0 -> Up; v < 0 -> Down; else -> PaperWhite }
fun Context.browse(url: String) {
    try {
        startActivity(Intent(Intent.ACTION_VIEW, url.toUri()))
    } catch (_: android.content.ActivityNotFoundException) {
        Toast.makeText(this, "A browser is required to open this link.", Toast.LENGTH_SHORT).show()
    }
}
fun phoenixUrl(symbol: String) = "https://www.phoenix.trade/markets/" + segment(symbol)

@Composable
fun TriggerTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = PaperWhite, onPrimary = CanvasBlack, secondary = Muted, surface = CanvasBlack,
            background = CanvasBlack, onBackground = PaperWhite, onSurface = PaperWhite, outline = Line,
            outlineVariant = Line, error = Down, surfaceContainerHigh = Panel,
        ),
        content = { CompositionLocalProvider(LocalContentColor provides PaperWhite, content = content) },
    )
}

// 24-unit monoline symbols share stroke width, rounded joins and optical center.
enum class IconArt(val path: String) {
    Explore("M2 12 A10 10 0 1 1 22 12 A10 10 0 1 1 2 12 M17 7 L14 14 L7 17 L10 10 Z"),
    Market("M2 17 L8 11 L12 14 L21 5 M15 5 L21 5 L21 11"),
    Voices("M4 3 H20 Q22 3 22 5 V16 Q22 18 20 18 H10 L4 22 V18 Q2 18 2 16 V5 Q2 3 4 3 M7 9 H17 M7 13 H13"),
    Copy("M15 5 V4 Q15 2 13 2 H4 Q2 2 2 4 V13 Q2 15 4 15 H5 M10 8 H20 Q22 8 22 10 V20 Q22 22 20 22 H10 Q8 22 8 20 V10 Q8 8 10 8 M11 17 L14 14 L16 16 L19 12"),
    Positions("M3 19 V10 H7 V19 Z M10 19 V4 H14 V19 Z M17 19 V7 H21 V19 Z"),
    Profile("M8 7 A4 4 0 1 1 16 7 A4 4 0 1 1 8 7 M4 21 C4 12 20 12 20 21"),
    Bell("M4 17 Q6 14 6 9 A6 6 0 0 1 18 9 Q18 14 20 17 Z M10 20 Q12 23 14 20"),
    Settings("M3 6 H8 M13 6 H21 M3 12 H13 M18 12 H21 M3 18 H6 M11 18 H21 M8 4 V8 H13 V4 Z M13 10 V14 H18 V10 Z M6 16 V20 H11 V16 Z"),
    Down("M6 9 L12 15 L18 9"),
    Next("M9 5 L16 12 L9 19"),
    Back("M20 12 H4 M11 5 L4 12 L11 19"),
    UpRight("M5 19 L19 5 M6 5 H19 V18"),
    DownRight("M5 5 L19 19 M6 19 H19 V6"),
    Write("M3 21 L4 15 L16 3 Q18 1 21 5 L9 20 Z M13 6 L18 11"),
    Check("M4 12 L10 18 L21 6"),
    Trade("M3 8 H20 M15 3 L20 8 L15 13 M21 16 H4 M9 11 L4 16 L9 21"),
    Plus("M4 12 H20 M12 4 V20"),
    Refresh("M20 9 A8 8 0 1 0 20 15 M20 3 V9 H14"),
    Close("M5 5 L19 19 M5 19 L19 5"),
    Breakout("M1 18 L6 11 L10 15 L15 10 L17 12 L23 3 M1 8 H3 M6 8 H8 M11 8 H13 M16 8 H17"),
    Pullback("M1 19 L8 8 L14 14 L22 4 M16 4 H22 V10"),
    Reversal("M1 6 L5 10 L8 8 L13 18 L17 12 L20 14 L23 5"),
    Momentum("M2 19 L11 10 L15 14 L22 5 M15 5 H22 V12 M2 12 L8 6"),
    Clock("M2 12 A10 10 0 1 1 22 12 A10 10 0 1 1 2 12 M12 6 V12 L16 14"),
    Wallet("M21 7 V5 H5 A2 2 0 0 0 5 9 H21 V20 H5 A2 2 0 0 1 3 18 V7 M21 13 H16 V16 H21"),
}

@Composable
fun Glyph(art: IconArt, size: Dp = 22.dp, color: Color = PaperWhite, stroke: Float = 1.65f) {
    val shape = remember(art) { PathParser().parsePathString(art.path).toPath() }
    Canvas(Modifier.size(size)) {
        scale(this.size.width / 24f, pivot = Offset.Zero) {
            drawPath(shape, color, style = Stroke(stroke, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
}

@Composable
fun Mark(width: Dp = 29.dp, progress: Float = 1f) {
    Canvas(Modifier.width(width).height(width * .68f)) {
        val w = size.width
        repeat(3) { i ->
            val t = (progress * 1.6f - i * .30f).coerceIn(0f, 1f)
            val x = i * w * .27f
            val h = size.height
            val offset = w * .28f * t
            val shape = Path().apply {
                moveTo(x, h)
                lineTo(x + offset, h * (1f - t))
                relativeLineTo(w * .18f, 0f)
                lineTo(x + w * .18f, h)
                close()
            }
            drawPath(shape, Color.White)
        }
    }
}

@Composable
fun Brand() {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Mark()
        Text("Trigger", fontSize = 23.sp, fontWeight = FontWeight.Bold, letterSpacing = (-1).sp)
    }
}

@Composable
fun TappableIcon(art: IconArt, label: String, color: Color = PaperWhite, onClick: () -> Unit) {
    val haptic = LocalHapticFeedback.current
    Box(Modifier.size(46.dp).clip(CircleShape)
        .clickable(role = Role.Button, onClickLabel = label) {
            haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
            onClick()
        }.semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
        Glyph(art, color = color)
    }
}

// These exact CoinGecko files are listed in public/icons/sources.json. Only
// pinned markets use this map. A pool's ticker alone cannot identify its mint.
internal val marketLogos = mapOf(
    "AAVE" to R.drawable.market_aave,
    "AVAX" to R.drawable.market_avax,
    "BTC" to R.drawable.market_btc,
    "DOGE" to R.drawable.market_doge,
    "ETH" to R.drawable.market_eth,
    "FARTCOIN" to R.drawable.market_fartcoin,
    "HYPE" to R.drawable.market_hype,
    "JTO" to R.drawable.market_jto,
    "JUP" to R.drawable.market_jup,
    "LINK" to R.drawable.market_link,
    "NEAR" to R.drawable.market_near,
    "ORCA" to R.drawable.market_orca,
    "PUMP" to R.drawable.market_pump,
    "RAY" to R.drawable.market_ray,
    "SKR" to R.drawable.market_skr,
    "SOL" to R.drawable.market_sol,
    "SUI" to R.drawable.market_sui,
    "TAO" to R.drawable.market_tao,
    "XRP" to R.drawable.market_xrp,
    "ZEC" to R.drawable.market_zec,
)

@Composable
fun AssetMark(symbol: String, size: Dp = 32.dp) {
    val logo = marketLogos[symbol]
    val backing = when (symbol) {
        "ETH", "XRP", "JTO" -> PaperWhite
        else -> Panel
    }
    Box(Modifier.size(size).clip(CircleShape).background(backing)
        .border(.65.dp, PaperWhite.copy(alpha = .14f), CircleShape),
        contentAlignment = Alignment.Center) {
        if (logo != null) {
            Image(painterResource(logo), contentDescription = null, modifier = Modifier.fillMaxSize())
        } else Glyph(IconArt.Market, size * .58f, Muted)
    }
}

@Composable
fun Avatar(user: User, size: Dp = 38.dp) {
    // Mirrored tile pattern is a stable visual fingerprint for the account.
    val seed = user.id.hashCode()
    Canvas(Modifier.size(size).clip(CircleShape).background(Line).padding(size * .19f)) {
        val unit = this.size.width / 5
        for (row in 0..4) for (col in 0..4) {
            if (seed ushr (row * 3 + minOf(col, 4 - col)) and 1 == 1)
                drawRect(PaperWhite, Offset(col * unit, row * unit), androidx.compose.ui.geometry.Size(unit, unit))
        }
    }
}

@Composable
fun ColumnScope.Gap(height: Dp = 16.dp) { Spacer(Modifier.height(height)) }
@Composable
fun Rule() { HorizontalDivider(thickness = .75.dp, color = Line) }
@Composable
fun Label(text: String, modifier: Modifier = Modifier, color: Color = Muted) {
    Text(text.uppercase(), modifier, color, fontSize = 11.sp, lineHeight = 16.sp, fontFamily = Mono, letterSpacing = .25.sp)
}
@Composable
fun Heading(text: String, size: Int, modifier: Modifier = Modifier, color: Color = PaperWhite) {
    Text(text, modifier, color = color, fontSize = size.sp, fontWeight = Strong, lineHeight = (size + 5).sp, letterSpacing = (-.65).sp)
}
@Composable
fun Body(text: String, color: Color = Muted) {
    Text(text, color = color, lineHeight = 21.sp, fontSize = 14.sp, letterSpacing = 0.sp)
}
@Composable
fun Pill(text: String, modifier: Modifier = Modifier, color: Color = PaperWhite) {
    Text(text, modifier.background(color.copy(alpha = .09f), CircleShape).padding(horizontal = 10.dp, vertical = 5.dp),
        color = color, fontSize = 12.sp, fontWeight = Strong, maxLines = 1)
}
@Composable
fun Action(
    text: String, modifier: Modifier = Modifier, bright: Boolean = true, enabled: Boolean = true,
    icon: IconArt? = null, loading: Boolean = false, accent: Color = PaperWhite, onClick: () -> Unit,
) {
    val tactile = LocalHapticFeedback.current
    val fg = if (bright && enabled) CanvasBlack else if (enabled) PaperWhite else Muted
    Row(modifier.heightIn(min = 50.dp).clip(CircleShape)
        .background(if (bright && enabled) accent else Panel)
        .clickable(enabled && !loading, role = Role.Button) {
            tactile.performHapticFeedback(HapticFeedbackType.ContextClick)
            onClick()
        }.padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
        if (loading) CircularProgressIndicator(Modifier.size(17.dp), color = fg, strokeWidth = 2.dp)
        else icon?.let { Glyph(it, 18.dp, fg, 1.9f) }
        Text(text, color = fg, fontSize = 15.sp, fontWeight = Strong, letterSpacing = (-.15).sp)
    }
}

@Composable
fun Fields(
    title: String, value: String, hint: String, onChange: (String) -> Unit, lines: Int = 1,
    keyboard: KeyboardType = KeyboardType.Text,
) {
    Column {
        Label(title)
        Gap(8.dp)
        OutlinedTextField(
            value, onValueChange = onChange, modifier = Modifier.fillMaxWidth().semantics { contentDescription = title },
            singleLine = lines == 1, minLines = lines, maxLines = if (lines == 1) 1 else lines + 5,
            placeholder = { Text(hint, color = Muted) }, shape = RoundedCornerShape(14.dp),
            colors = OutlinedTextFieldDefaults.colors(unfocusedBorderColor = Line, focusedBorderColor = PaperWhite),
            textStyle = TextStyle(color = PaperWhite, fontSize = 16.sp, lineHeight = 23.sp),
            keyboardOptions = KeyboardOptions(keyboardType = keyboard),
        )
    }
}

@Composable
fun Choices(options: List<String>, choice: String, modifier: Modifier = Modifier, onChange: (String) -> Unit) {
    val tactile = LocalHapticFeedback.current
    Row(modifier.clip(CircleShape).background(Panel).padding(4.dp)) {
        options.forEach { option ->
            val active = option == choice
            val directional = option == "Long" || option == "Short"
            val fill = if (directional) direction(option) else PaperWhite
            val background by animateColorAsState(if (active) fill else Color.Transparent, tween(180))
            val foreground by animateColorAsState(if (active) CanvasBlack else direction(option), tween(180))
            Box(Modifier.weight(1f).clip(CircleShape).background(background)
                .clickable(role = Role.Tab) {
                    tactile.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    onChange(option)
                }
                .semantics { selected = active }
                .heightIn(min = 36.dp).padding(horizontal = 4.dp, vertical = 6.dp),
                contentAlignment = Alignment.Center) {
                Text(option, color = foreground, fontSize = 14.sp, fontWeight = Strong)
            }
        }
    }
}

@Composable
fun PairRow(name: String, value: String, color: Color = PaperWhite) {
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(name, Modifier.weight(1f), color = Muted, fontSize = 14.sp)
        Text(value, color = color, fontFamily = Mono, fontSize = 14.sp)
    }
}

@Composable
fun LinkRow(title: String, subtitle: String? = null, art: IconArt = IconArt.Next, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).padding(vertical = 16.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 16.sp, fontWeight = Strong)
            if (subtitle != null) {
                Gap(3.dp)
                Body(subtitle)
            }
        }
        Glyph(art, 17.dp, Muted)
    }
}

@Composable
fun Empty(title: String, text: String, icon: IconArt, call: @Composable ColumnScope.() -> Unit = {}) {
    Column(Modifier.fillMaxWidth().padding(vertical = 26.dp)) {
        Glyph(icon, 33.dp, Muted)
        Gap(22.dp)
        Heading(title, 23)
        Gap(7.dp)
        Body(text)
        Gap(18.dp)
        call()
    }
}

@Composable
fun ScrollPage(block: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = Pad)
        .padding(top = 12.dp, bottom = 32.dp), content = block)
}

@Composable
fun Source(compact: Boolean = false) {
    val context = LocalContext.current
    Row(Modifier.clickable(role = Role.Button) { context.browse("https://www.coingecko.com/en/api") }
        .padding(vertical = if (compact) 8.dp else 16.dp), horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text("Data by CoinGecko API", color = Muted, fontSize = if (compact) 11.sp else 12.sp, lineHeight = 15.sp)
        Glyph(IconArt.UpRight, 12.dp, Muted)
    }
}
