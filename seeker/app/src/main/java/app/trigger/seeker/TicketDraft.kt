package app.trigger.seeker

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

// Owned by TriggerModel for a single visit. Activity recreation only reads the
// existing draft. Navigation and identity changes explicitly start a new visit.
internal class TicketVisit {
    private var draft by mutableStateOf<TicketDraft?>(null)

    fun open(page: Page, symbol: String, quote: Market?) {
        draft = (page as? Page.Trade)?.let { TicketDraft(it, symbol, quote) }
    }

    fun current(page: Page, symbol: String): TicketDraft? =
        draft?.takeIf { it.page === page && it.symbol == symbol }
}

// Only editable fields survive configuration changes. Reviews, unsigned packets,
// balances and approval callbacks never belong to this object or saved state.
internal class TicketDraft(val page: Page.Trade, val symbol: String, quote: Market?) {
    private val initialSide get() = page.source?.side ?: page.setup?.side ?: "Long"
    private val initialStop get() = page.setup?.stop?.let(::priceInput).orEmpty()
    private val initialTarget get() = page.setup?.target?.let(::priceInput).orEmpty()
    private val initialAmount get() = (page.newsAmount ?: 10).toString()
    private fun initialLimit(quote: Market?) = if (paper) "" else page.source?.passiveInput(quote).orEmpty()

    var venue by mutableStateOf(page.firstVenue(symbol, quote))
        private set
    val paper get() = venue == "Paper"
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
        if (next == venue) return
        venue = next
        if (page.setup == null) mode = "Order size"
        limit = initialLimit(quote)
        resetSizing()
    }

    fun chooseSide(next: String) {
        if (next == side || page.setup != null || page.source != null) return
        side = next
        limit = ""
        stop = ""
        target = ""
    }

    fun chooseMode(next: String) {
        if (next == mode) return
        mode = next
        resetSizing()
    }

    fun reset(quote: Market?) {
        venue = page.firstVenue(symbol, quote)
        side = initialSide
        mode = "Order size"
        amount = ""
        leverage = "1"
        limit = ""
        stop = initialStop
        target = initialTarget
    }
}
