package app.trigger.seeker

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val opaqueId = Regex("[A-Za-z0-9_-]{1,128}")
internal val Alert.validExit get() = positionId.matches(opaqueId) && authorId.matches(opaqueId) &&
    setupId.isBlank() && signalId.isBlank() && symbol.matches(Regex("[A-Z0-9]{1,16}"))

internal fun Alert.closedPosition(profile: Profile): Position? {
    if (!validExit || profile.user.id != authorId) return null
    return profile.positions.singleOrNull { it.id == positionId }?.takeIf {
        it.symbol == symbol && it.author.id == authorId && it.author.address == profile.user.address &&
            it.closed > 0L && it.status == "Closed" && it.mode in setOf("paper", "phoenix")
    }
}

internal fun Profile.originalThesis(position: Position) = posts.filter {
    it.positionId == position.id && it.author.id == user.id && user.id == position.author.id &&
        it.author.address == user.address && it.symbol == position.symbol && it.side == position.side &&
        it.created in position.opened..position.closed
}.minByOrNull { it.created }

internal fun Profile.viewerPositions(viewer: User, symbol: String): List<Position> =
    if (user.id != viewer.id || user.address != viewer.address) emptyList() else positions.filter {
        it.open && it.symbol == symbol && it.author.id == viewer.id && it.author.address == viewer.address &&
            it.mode in setOf("paper", "phoenix")
    }

@Composable
internal fun ExitScreen(model: TriggerModel, alert: Alert) {
    val viewer = model.user ?: return
    ScrollPage {
        val author = model.profiles[alert.authorId]
        val position = author?.let(alert::closedPosition)
        if (author == null || model.profileErrors[alert.authorId] != null) {
            ProfileStatus(model, alert.authorId)
        } else if (position == null) {
            Empty("Exit unavailable", "The author’s profile no longer shows this closed position.", IconArt.Clock) {
                Action("View profile") { model.open(Page.Trader(author.user)) }
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Author(model, author.user, "View profile", Modifier.weight(1f))
                Pill(if (position.paper) "Paper · Simulated" else "Phoenix · Synced")
            }
            Gap(20.dp)
            Label("${position.symbol} ${position.side} · Closed ${timeLabel(position.closed)}")
            Heading(position.pnlText(), 40, color = position.pnlColor())
            Body(if (position.paper) "Simulated P&L" else "Realized P&L from Phoenix")
            if (isTokenized(position.symbol)) Label(if (position.paper) "Tokenized reference" else "Perpetual contract")
            Gap(14.dp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Stat("Entry", indicativeUsd(position.entry))
                Stat("Exit", if (position.mark > 0) indicativeUsd(position.mark) else "N/A")
                Stat("Size · ${position.symbol}", quantity(position.size))
            }
            LinkRow("Position history", position.closeReason.ifBlank { "Opened ${timeLabel(position.opened)}" }) {
                model.open(Page.Details(position))
            }
            val thesis = author.originalThesis(position)
            if (thesis != null) {
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Panel)
                    .clickable(role = Role.Button, onClickLabel = "Open original thesis") { model.open(Page.Thesis(thesis)) }
                    .padding(16.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Label("Original thesis · ${timeLabel(thesis.created)}", Modifier.weight(1f))
                        Glyph(IconArt.Next, 15.dp, Muted)
                    }
                    Gap(8.dp)
                    Text(thesis.text, fontSize = 16.sp, lineHeight = 23.sp, maxLines = 4, overflow = TextOverflow.Ellipsis)
                }
            } else Body("No linked thesis available.")
            if (position.paper) Source(compact = true)
        }
        Gap(15.dp)
        Rule()
        Gap(18.dp)
        Heading("Your open ${alert.symbol} positions", 21)
        Gap(7.dp)
        val mine = model.profiles[viewer.id]
        when {
            mine == null || model.profileErrors[viewer.id] != null -> ProfileStatus(model, viewer.id)
            else -> {
                val open = mine.viewerPositions(viewer, alert.symbol)
                if (open.isEmpty()) Body("No open ${alert.symbol} positions shared on Trigger.")
                else {
                    Body("Tap a position to review it. Alerts never place orders.")
                    open.forEach { PositionRow(model, it, showAuthor = false) }
                }
            }
        }
    }
}

@Composable
private fun ProfileStatus(model: TriggerModel, id: String) {
    val error = model.profileErrors[id]
    if (error == null) LinearProgressIndicator(Modifier.fillMaxWidth().padding(vertical = 18.dp))
    else LinkRow("Retry profile", error, IconArt.Refresh) { model.fetchProfile(id) }
}
