package app.trigger.seeker

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

internal const val ACCOUNT_CHANGED = "Cross account exposure changed. Request a fresh preview."
internal const val DATA_CHANGED = "Market or account data changed. Request a fresh preview."

internal data class TicketLimits(
    val config: SizingConfig? = null, val account: CrossExposure? = null,
    val loading: Boolean = true, val checkingAccount: Boolean = true,
) {
    fun current(symbol: String, now: Long) = copy(
        config = config?.takeIf { it.current(symbol, now) },
        account = account?.takeIf { it.current(symbol, now) },
    )

    fun maximum(
        base: Double, entry: Double, side: String, paper: Boolean, wallet: Boolean, market: Boolean = false,
    ): Int {
        if (!paper && wallet && (account == null || base > account.collateralUsd)) return 1
        return config?.maxLeverage(base, entry, side, !paper, account?.netBaseLots ?: 0L, market) ?: 1
    }
}

// One monitor per form and identity. Polls and the preview callback update it on the main thread,
// so a network continuation reads the latest state even before Compose has recomposed.
internal class TicketMonitor {
    var limits by mutableStateOf(TicketLimits())
        private set
    var invalidation by mutableStateOf<String?>(null)
        private set
    private var configTime = 0L
    private var accountTime = 0L
    private var pending: Ticket? = null
    private var baseline: CrossExposure? = null
    private var reviewed: LivePreview? = null

    fun market(value: SizingConfig?, now: Long) {
        val accepted = value?.takeIf { it.asOf >= configTime }
        if (accepted != null) configTime = accepted.asOf
        limits = limits.copy(config = accepted, loading = false)
        observe(now)
    }

    fun exposure(value: CrossExposure?, now: Long) {
        val accepted = value?.takeIf { it.asOf >= accountTime }
        if (accepted != null) accountTime = accepted.asOf
        limits = limits.copy(account = accepted, checkingAccount = false)
        observe(now)
    }

    fun begin(ticket: Ticket, now: Long) {
        val levels = requireNotNull(ticket.levels)
        ticket.checkSizing(limits.config, limits.account, levels.entry, now)
        pending = ticket.takeIf { it.requiresExposure }
        baseline = limits.account
        reviewed = null
        invalidation = null
    }

    // Reject a late preview that predates an exposure poll, even if its own expiry is still future.
    fun bind(preview: LivePreview, now: Long) {
        if (!preview.ticket.requiresExposure) return
        require(pending === preview.ticket && preview.config == limits.config) { DATA_CHANGED }
        invalidation?.let { throw IllegalArgumentException(it) }
        require((preview.account?.asOf ?: 0L) >= accountTime) { ACCOUNT_CHANGED }
        exposure(preview.account, now)
        invalidation?.let { throw IllegalArgumentException(it) }
        reviewed = preview
        // Only a limit preview has a separate consent step. A market order must
        // continue to respect both the exposure at the tap and the quoted exposure.
        if (!preview.ticket.market) baseline = preview.account
        check(preview, now)
    }

    fun check(preview: LivePreview, now: Long = System.currentTimeMillis()) {
        preview.checkTime(now)
        if (!preview.ticket.requiresExposure) return
        require(reviewed === preview) { DATA_CHANGED }
        observe(now)
        invalidation?.let { throw IllegalArgumentException(it) }
    }

    private fun CrossExposure.changedFrom(before: CrossExposure, side: String, usd: Double) =
        netBaseLots != before.netBaseLots ||
            currentRatio - before.currentRatio >= 0.1 - 1e-12 ||
            afterFill(side, usd) - before.afterFill(side, usd) >= 0.1 - 1e-12

    // Once invalidated, an approval cannot be restored by a subsequent successful poll.
    private fun observe(now: Long) {
        val ticket = pending ?: return
        if (invalidation != null) return
        val current = limits.account
        val previous = baseline
        val usd = reviewed?.notional?.toDouble() ?: ticket.usd
        val entry = requireNotNull(ticket.levels).entry
        val config = limits.config
        invalidation = when {
            previous == null || current == null || !current.current(ticket.symbol, now) ->
                if (ticket.market) MARKET_EXPOSURE_REQUIRED else EXPOSURE_REQUIRED
            current.changedFrom(previous, ticket.side, usd) -> ACCOUNT_CHANGED
            ticket.market && reviewed?.account?.let { current.changedFrom(it, ticket.side, usd) } == true ->
                ACCOUNT_CHANGED
            else -> ticket.sizingIssue(config, current, entry, now)
                ?: reviewed?.let { ticket.sizingIssue(config, current, it.order.entry, now, it.order.baseLots) }
        }
    }
}
