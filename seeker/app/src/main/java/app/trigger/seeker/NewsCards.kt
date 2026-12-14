package app.trigger.seeker

import kotlin.math.abs

internal const val SCAN_WINDOW = 150_000L
internal val newsSizes = listOf(10, 25, 50, 100)
internal val Story.newsMarkets get() = symbols.filter { it in phoenixMarkets && !isTokenized(it) }

internal fun newsQuotes(markets: List<Market>, room: Room?): Map<String, Market> {
    val result = markets.associateBy { it.symbol }.toMutableMap()
    if (room != null && !room.stale) {
        val quote = room.market
        val fetched = quote.fetchedAt ?: room.updated
        val listed = result[quote.symbol]
        if (listed == null || fetched >= (listed.fetchedAt ?: listed.updated))
            result[quote.symbol] = quote.copy(fetchedAt = fetched)
    }
    return result
}

// The list keeps its place by story. The controls need a separate identity so
// Compose cancels a held press when the actor, market or order changes.
internal data class NewsActionKey(
    val generation: Int, val storyId: String, val scope: String?, val symbol: String?,
    val setup: Setup?, val spot: Double?, val usd: Int?,
)

// Freeze everything the tap refers to, including which feed supplied the story.
// A tap is valid only if the exact same card still exists when it is handled.
internal data class NewsCard(
    val section: NewsSection, val scope: String?, val readyOnly: Boolean, val story: Story,
    val symbol: String?, val market: Market?, val read: StoryRead?, val cached: Boolean,
    val opportunity: Opportunity?, val reason: String?, val usd: Int,
) {
    val key get() = if (readyOnly) "${story.id}-$symbol" else story.id
    val watchId get() = symbol?.let { "$it-breakout" }

    fun actionKey(generation: Int) = NewsActionKey(
        generation, story.id, scope, symbol, opportunity?.setup,
        market?.price.takeIf { opportunity != null }, usd.takeIf { opportunity != null },
    )

    fun paperFields(): Array<Pair<String, Any?>> {
        val active = requireNotNull(opportunity)
        val setup = active.setup
        require(usd in newsSizes && active.symbol == symbol && (scope == null || scope == symbol))
        require(!cached && read?.symbol == symbol && read.tone.side == setup.side)
        val levels = Levels(requireNotNull(market).price, setup.stop, setup.target)
        val ticket = Ticket(active.symbol, setup.side, usd.toDouble(), true, setup, levels, null)
        return ticket.fields() + arrayOf("newsStoryId" to story.id, "newsScope" to scope.orEmpty())
    }
}

private fun NewsFeed?.currentStory(story: Story, now: Long): Boolean {
    val provider = if (story.kind == StoryKind.Insight) "CoinGecko AI" else "CoinGecko news"
    return this != null && !story.cached && !story.kind.isEvent && updated > 0 &&
        now - updated in 0 until story.kind.providerLifetime && now < (story.expiresAt ?: 0L) &&
        (unavailable + cached).none { it == provider || it == story.source || it == "CoinGecko" }
}

private fun Opportunity.matches(market: Market, side: String, now: Long): Boolean {
    // The setup entry is the spot rounded to seven significant figures. An
    // intervening quote change requires a new scan, even for the same signal.
    return symbol == market.symbol && destination().valid && setup.discussion.id.length > symbol.length + 1 &&
        setup.side == side && setup.active(now) &&
        price.isFinite() && price > 0 && abs(price / setup.entry - 1) < 1e-6 &&
        abs(market.price / setup.entry - 1) < 1e-6 && Levels(market.price, setup.stop, setup.target).valid(side)
}

internal fun NewsReader.cards(
    quotes: Map<String, Market>, scan: Opportunities?, now: Long, saved: List<Story> = emptyList(),
): List<NewsCard> {
    val feed = current.feed
    val scope = selected
    val ready = readyOnly && section != NewsSection.Saved
    val rows = feed?.items.orEmpty()
    val stories = when (section) {
        NewsSection.Latest -> rows.filter { it.kind == StoryKind.Article }
        NewsSection.AI -> rows.filter { it.kind == StoryKind.Insight }
        NewsSection.Saved -> saved.filter { scope == null || scope in it.symbols }.map { old ->
            rows.firstOrNull { it.id == old.id } ?: old.copy(cached = true, expiresAt = null)
        }
        NewsSection.Calendar -> emptyList()
    }
    val currentScan = scan?.takeIf { it.scanned > 0 && it.updated > 0 && now - it.updated in 0..SCAN_WINDOW }
    return buildList {
        for (story in stories) {
            val current = feed.currentStory(story, now)
            val symbols = story.newsMarkets.filter { scope == null || scope == it }
            val chosen = assets[story.id]?.takeIf { it in symbols } ?: symbols.firstOrNull()
            // For a multi-asset article the trade filter lists each eligible
            // ticker separately. No action can switch assets when a plan expires.
            for (symbol in if (ready) symbols else listOf(chosen)) {
                val read = story.reads.singleOrNull { it.symbol == symbol }
                val market = quotes[symbol]?.takeIf { it.symbol == symbol && it.quoteLifetime(now) > 0 }
                val side = read?.tone?.side
                val match = if (current && now - story.at in 0 until UTC_DAY && market != null && side != null)
                    currentScan?.items?.firstOrNull { it.matches(market, side, now) } else null
                if (ready && match == null) continue
                val reason = when {
                    match != null || symbol == null -> null
                    !current -> "Waiting for a fresh story."
                    now < story.at -> "Check the story time."
                    now - story.at >= UTC_DAY -> "Paper trades require a story under 24h old."
                    read == null -> "No Trigger read for $symbol."
                    side == null -> "Mixed signals. No trade direction."
                    market == null -> "Waiting for a fresh $symbol price."
                    currentScan == null -> "Waiting for a fresh setup scan."
                    else -> "No active $symbol ${side.lowercase()} setup matches."
                }
                add(NewsCard(section, scope, ready, story, symbol, market, read, !current, match, reason, paperSize))
            }
        }
    }
}
