package app.trigger.seeker

internal data class SignalTarget(val symbol: String, val setupId: String, val signalId: String) {
    val valid get() = symbol.matches(Regex("[A-Z0-9]{1,16}")) && setupId.startsWith("$symbol-") && signalId.isNotBlank()

    fun match(room: Room, now: Long): Setup? {
        if (!valid || room.market.symbol != symbol || !room.hasFreshQuote(now)) return null
        return room.strategies.singleOrNull {
            it.discussion.id == setupId && it.signalId == signalId && it.active(now)
        }
    }
}

internal fun Opportunity.destination() = SignalTarget(symbol, setup.discussion.id, setup.signalId)

internal fun Market.canReviewPhoenix(setup: Setup, now: Long) =
    liveEnabled && phoenixMarkets[symbol]?.liveEnabled == true && quoteLifetime(now) > 0 &&
        setup.active(now) && setup.discussion.id.startsWith("$symbol-") &&
        setup.limit.isFinite() && setup.limit > 0

// Do not turn a paper selection into a live ticket. The chosen mode is fixed
// for the visit even if a later market refresh changes trading availability.
internal fun Page.Trade.firstVenue(symbol: String, market: Market?): String {
    val live = startPhoenix && phoenixMarkets[symbol]?.liveEnabled == true &&
        (market == null || market.symbol == symbol && market.liveEnabled) &&
        (setup == null || setup.limit.isFinite() && setup.limit > 0)
    return if (live) "Phoenix" else "Paper"
}

internal const val UNAVAILABLE_SIGNAL = "Unavailable"

// Discussion and watches belong to the strategy. A feed selection also identifies
// a specific signal, so a later activation cannot supply its ticket or position link.
internal fun Page.Strategy.displaySetup(room: Room?, now: Long): Setup {
    val latest = room?.strategies?.singleOrNull { it.discussion.id == setup.discussion.id }
    if (!pinSignal) return latest ?: setup
    if (room != null && room.hasFreshQuote(now) && latest != null && latest.active(now) &&
        latest.discussion.id.startsWith("${room.market.symbol}-") && latest.signalId == setup.signalId &&
        latest.started == setup.started && latest.side == setup.side) return latest
    return setup.copy(status = UNAVAILABLE_SIGNAL, conviction = null, discussion = latest?.discussion ?: setup.discussion)
}

internal fun Alert.copyMarket() = symbol.takeIf {
    copyExit && !isExit && setupId.isBlank() && signalId.isBlank() && it in phoenixMarkets
}

internal fun Alert.destination() = if (copyExit || isExit || setupId.isBlank() && signalId.isBlank()) null
    else SignalTarget(symbol, setupId, signalId)

// A cached room can still say Open after the profile has confirmed a close.
// Prefer a final record and then the newest verification, never another trade.
private val latestPosition = compareBy<Position> { it.closed }.thenBy { it.verifiedAt }

internal fun Position.latestDetails(room: List<Position>, profile: List<Position>): Position =
    (room.asSequence() + profile.asSequence() + this).filter {
        it.id == id && it.author.id == author.id && it.author.address == author.address &&
            it.symbol == symbol && it.mode == mode
    }.maxWith(latestPosition)

internal fun Post.linkedPosition(positions: List<Position>) = positions.asSequence().filter {
    positionId.isNotBlank() && it.id == positionId && author.id == it.author.id && it.symbol == symbol
}.maxWithOrNull(latestPosition)

internal fun Opportunities.current(now: Long) = items.filter {
    it.destination().valid && it.setup.active(now)
}

internal fun Room.linked(setup: Setup, now: Long) = positions.filter {
    it.confirmedOpen(now) && setup.signalId.isNotBlank() && setup.signalId == it.signalId &&
        it.setupId == setup.discussion.id && it.symbol == market.symbol && it.side == setup.side
}.distinctBy { it.author.id to it.mode }

// Room.linked already groups the same trader's open positions by mode.
internal fun List<Position>.countTraders() = Conviction(count { !it.paper }, count { it.paper })

internal fun Setup.currentCounts(room: Room?, symbol: String, now: Long, feedUpdated: Long?): Conviction? {
    if (conviction == null || !active(now)) return null
    if (room != null && room.market.symbol == symbol && room.strategies.any {
            it.discussion.id == discussion.id && it.signalId == signalId
        }) return room.linked(this, now).countTraders()
    // Cross-market cards have no individual verification times. Never display
    // a previous scan's totals once the scan itself is older than a sync window.
    return conviction.takeIf { feedUpdated != null && feedUpdated in (now - PHOENIX_SYNC_MS)..now }
}

internal fun Room.linkable(setup: Setup, user: User?, now: Long): List<Position> {
    if (user?.wallet != true || !hasFreshQuote(now) || !setup.active(now) ||
        !setup.stillTriggered(strategies.singleOrNull { it.discussion.id == setup.discussion.id })) return emptyList()
    return positions.filter {
        it.mode == "phoenix" && it.confirmedOpen(now) && it.symbol == market.symbol && it.side == setup.side &&
            it.author.id == user.id && it.author.address == user.address && it.signalId.isBlank() &&
            it.setupId.isBlank() && it.opened in setup.started..now
    }
}
