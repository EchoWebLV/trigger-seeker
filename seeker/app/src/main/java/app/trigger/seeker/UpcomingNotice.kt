package app.trigger.seeker

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// A fixed slot in each ticket keeps the action at the same position while
// dates arrive, expire, or become unavailable. Source links leave the ticket
// intact in the background. Nothing in this component can modify an order.
@Composable
internal fun UpcomingNotice(model: TriggerModel, symbol: String, onMarket: Boolean = false) {
    val context = LocalContext.current
    val calendar = model.news.calendar
    val now = calendar.observeTime()
    val feed = calendar.feed
    val event = feed?.upcoming(symbol, now)
    val height = with(LocalDensity.current) { 64.sp.toDp().coerceAtLeast(68.dp) }
    val shape = RoundedCornerShape(14.dp)
    Box(Modifier.fillMaxWidth().padding(bottom = 8.dp)
        .then(if (onMarket && event == null) Modifier.heightIn(min = 46.dp) else Modifier.height(height))
        .background(if (event == null) Panel else EventAmber.copy(alpha = .085f), shape),
        contentAlignment = Alignment.CenterStart) {
        if (event == null) {
            val label = when {
                onMarket -> "$symbol news and events"
                feed == null && !calendar.failed -> "Checking event dates"
                feed == null || !feed.currentCalendar(now) || feed.unavailable.isNotEmpty() || feed.cached.isNotEmpty() ->
                    "Event coverage limited"
                else -> "No listed $symbol events in the next 7 days"
            }
            Row(Modifier.fillMaxWidth().then(if (onMarket) Modifier.clickable(role = Role.Button) {
                model.openNews(market = symbol)
            } else Modifier).heightIn(min = 46.dp).padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically) {
                Glyph(if (onMarket) IconArt.News else IconArt.Calendar, 17.dp, Muted)
                Text(label, Modifier.weight(1f), fontSize = 13.sp, color = if (onMarket) PaperWhite else Muted,
                    lineHeight = 17.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (onMarket) Glyph(IconArt.Next, 14.dp, Muted)
            }
        } else {
            Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
                Row(Modifier.fillMaxWidth().clickable(role = Role.Button,
                    onClickLabel = if (onMarket) "View $symbol calendar" else "Open event details") {
                    if (onMarket) model.openNews(symbol, calendar = true) else context.browse(event.url)
                }.padding(top = 7.dp), horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Glyph(IconArt.Calendar, 16.dp, EventAmber)
                    Text("$symbol · ${event.eventLabel}", Modifier.weight(1f), color = EventAmber, fontWeight = Strong,
                        fontSize = 14.sp, lineHeight = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Glyph(if (onMarket) IconArt.Next else IconArt.UpRight, 14.dp, EventAmber)
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("${calendarDate(event.at)} UTC", fontSize = 12.sp, color = PaperWhite)
                    EventAttribution(event)
                }
            }
        }
    }
}
