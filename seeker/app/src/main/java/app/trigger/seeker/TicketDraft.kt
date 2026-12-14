package app.trigger.seeker

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.math.BigDecimal
import java.math.RoundingMode

// Owned by TriggerModel for a single visit. Activity recreation only reads the
// existing draft. Navigation and identity changes explicitly start a new visit.
internal class TicketVisit {
    private var draft by mutableStateOf<TicketDraft?>(null)

    fun open(page: Page, symbol: String, quote: Market?, reopening: Boolean = false, addingTo: HoldingKey? = null) {
        draft = (page as? Page.Trade)?.let { TicketDraft(it, symbol, quote, reopening, addingTo = addingTo) }
    }

    fun current(page: Page, symbol: String): TicketDraft? =
        draft?.takeIf { it.page === page && it.symbol == symbol }

    // Replace the entire form, including its tap callbacks. An acknowledgement
    // starts blank and cannot carry the previous order's amount or approval.
    fun restart(previous: TicketDraft, marker: Attempt, quote: Market?, automatic: Boolean) {
        if (previous !== draft) return
        val note = if (!marker.market) null else {
            val status = when (marker.receipt) {
                ReceiptState.Confirmed -> "filled"
                ReceiptState.Failed -> "failed"
                ReceiptState.Pending -> "still unconfirmed"
            }
            "Last Phoenix Live order · ${marker.symbol} ${marker.side.lowercase()} $status · ${timeLabel(marker.time)}"
        }
        draft = TicketDraft(previous.page, previous.symbol, quote, lastOutcome = note,
            addingTo = previous.addingTo.takeIf { automatic }).apply {
            if (previous.copyRejected) rejectCopy()
            if (!automatic) {
                amount = ""
                limit = ""
            }
        }
    }
}

// Only editable fields survive configuration changes. Reviews, unsigned packets,
// balances and approval callbacks never belong to this object or saved state.
internal class TicketDraft(
    val page: Page.Trade, val symbol: String, quote: Market?,
    reopening: Boolean = false, val lastOutcome: String? = null,
    // Private state for this visit only. A changed holding cannot turn Add into a new entry.
    val addingTo: HoldingKey? = null,
) {
    init {
        if (addingTo != null) require(addingTo.symbol == symbol && addingTo.lots != 0L && page.setup == null && page.source == null &&
            page.startPhoenix && phoenixMarkets[symbol]?.liveEnabled == true)
    }

    var reopening by mutableStateOf(reopening)
    private val initialSide get() = page.source?.side ?: page.setup?.side ?: if ((addingTo?.lots ?: 0L) < 0) "Short" else "Long"
    private val initialStop get() = page.setup?.stop?.let(::priceInput).orEmpty()
    private val initialTarget get() = page.setup?.target?.let(::priceInput).orEmpty()
    private val initialAmount get() = (page.newsAmount ?: 10).toString()
    private fun initialLimit(quote: Market?) = if (paper) "" else page.source?.passiveInput(quote).orEmpty()

    var venue by mutableStateOf(if (addingTo == null) page.firstVenue(symbol, quote) else "Phoenix")
        private set
    val paper get() = venue == "Paper"
    var execution by mutableStateOf("Market")
        private set
    val isMarket get() = !paper && execution == "Market"
    var side by mutableStateOf(initialSide)
        private set
    var mode by mutableStateOf("Order size")
        private set
    val byRisk get() = mode == "Dollar risk"
    var limit by mutableStateOf(initialLimit(quote))
    var stop by mutableStateOf(initialStop)
    var target by mutableStateOf(initialTarget)
    var leverage by mutableStateOf("1")
    var amount by mutableStateOf(initialAmount)

    fun additionMatches(account: PhoenixAccount?) = addingTo == null ||
        account?.holding(symbol) == addingTo

    var copyRejected by mutableStateOf(false)
        private set
    fun rejectCopy() {
        if (page.source != null) copyRejected = true
    }

    private var needsDefaults = page.setup == null

    // Seed once, then leave edited or cleared values alone across quote refreshes and funding.
    fun seedExits(quote: Market?, now: Long, reset: Boolean = false) {
        if (!isMarket || page.setup != null || !reset && !needsDefaults ||
            quote == null || !quote.freshMark(symbol, now) || quote.quoteLifetime(now) == 0L) return
        needsDefaults = false
        if (!reset && (target.isNotEmpty() || stop.isNotEmpty())) return
        val tick = requireNotNull(phoenixMarkets[symbol]).tick
        fun level(percent: Int): String {
            val value = BigDecimal.valueOf(quote.mark) * BigDecimal.valueOf(percent.toLong(), 2)
            return (value.divide(tick, 0, RoundingMode.HALF_UP) * tick).stripTrailingZeros().toPlainString()
        }
        target = level(if (side == "Long") 104 else 96)
        stop = level(if (side == "Long") 98 else 102)
    }

    // Reject a queued click from an older composition, including a change of side,
    // draft, execution type, exits, amount, or multiplier between drawing and tapping.
    fun matchesMarket(ticket: Ticket) = !copyRejected && isMarket && ticket.market && !byRisk && !ticket.paper &&
        (addingTo == null || ticket.reviewedHolding == addingTo) &&
        ticket.symbol == symbol && ticket.original == page.setup && ticket.source == page.source &&
        ticket.side == side && ticket.levels?.stop == stop.toDoubleOrNull() &&
        ticket.levels?.target == target.toDoubleOrNull() &&
        amount.toDoubleOrNull() == (ticket.sizing?.sizingUsd ?: ticket.usd) &&
        leverage.toIntOrNull() == (ticket.sizing?.leverage ?: 1)

    val sizingUsd: Double? get() {
        if (paper || byRisk) return null
        val base = amount.toDoubleOrNull() ?: return null
        val multiplier = leverage.toIntOrNull() ?: return null
        return base.takeIf { validAmount(it, false) && validAmount(positionValue(it, multiplier), false) }
    }

    private fun resetSizing() {
        leverage = "1"
        amount = if (byRisk) "" else initialAmount
    }

    fun chooseVenue(next: String, quote: Market?) {
        if (addingTo != null || next == venue) return
        venue = next
        execution = "Market"
        mode = "Order size"
        limit = initialLimit(quote)
        resetSizing()
    }

    fun chooseSide(next: String) {
        if (addingTo != null || next == side || page.setup != null || page.source != null) return
        side = next
        limit = ""
        stop = ""
        target = ""
        needsDefaults = true
    }

    fun chooseExecution(next: String) {
        if (addingTo != null || paper || next == execution || next !in listOf("Market", "Limit")) return
        execution = next
        if (isMarket && byRisk) chooseMode("Order size")
    }

    fun chooseMode(next: String) {
        if (addingTo != null || next == mode) return
        if (next == "Dollar risk" && isMarket) chooseExecution("Limit")
        mode = next
        resetSizing()
    }
}
