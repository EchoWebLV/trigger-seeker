package app.trigger.seeker

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.referentialEqualityPolicy
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal enum class ReceiptState { Pending, Confirmed, Failed }

// Device-only interruption marker. No balances, positions, request amounts or wire data.
internal data class FundsAttempt(val action: FundsAction, val time: Long, val signature: String? = null) {
    fun canClear(now: Long) = now - time >= UNKNOWN_WAIT_MS
    fun encode() = objectOf("action" to action.name, "time" to time, "signature" to signature).toString()

    companion object {
        fun decode(json: String): FundsAttempt = with(JSONObject(json)) {
            FundsAttempt(FundsAction.valueOf(getString("action")), getLong("time"),
                (opt("signature") as? String)?.let(::checkedTxId))
        }
    }
}

internal suspend fun pollReceipt(
    fetch: suspend () -> JSONObject,
    pause: suspend () -> Unit = { delay(2_500) },
    once: Boolean = false,
): ReceiptState {
    repeat(if (once) 1 else 8) { i ->
        if (i > 0) pause()
        try {
            val state = fetch().opt("state") as? String
            when (state) {
                "confirmed" -> return ReceiptState.Confirmed
                "failed" -> return ReceiptState.Failed
                "pending" -> Unit
                else -> return ReceiptState.Pending
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return ReceiptState.Pending
        }
    }
    return ReceiptState.Pending
}

// Only a failed local check before the first signing call is a definite refusal.
// Adapter errors, cancellations and any failure after that call stay uncertain.
internal class FundsSigningGate {
    var refused = false
        private set
    private var requested = false

    fun check(signing: Boolean = false, verify: () -> Unit) {
        require(!requested && !refused) { FUNDS_UNKNOWN }
        try {
            verify()
        } catch (e: IllegalArgumentException) {
            refused = true
            throw e
        }
        requested = signing
    }
}

// One instance per authenticated API session. Pending markers are shared only with the
// same wallet on the same origin. Older reads cannot replace more recent observations.
internal class FundsSession(
    val address: String,
    initial: FundsAttempt?,
    private val fetch: suspend () -> JSONObject,
    private val persist: suspend (FundsAttempt?) -> Boolean,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    var account by mutableStateOf<PhoenixAccount?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    var unavailable by mutableStateOf(false)
        private set
    var attempt by mutableStateOf(initial)
        private set
    var state by mutableStateOf(ReceiptState.Pending)
        private set
    val pending get() = attempt != null && state == ReceiptState.Pending
    var checking by mutableStateOf(false)
        private set
    private var revision = 0L
    private var lastTime = 0L
    private var lastRead: Long? = null
    private var submitting = false
    private var seenMarket by mutableStateOf<Attempt?>(null, referentialEqualityPolicy())

    fun current(now: Long = clock()) = account?.takeIf { it.current(address, now) }

    // Screens share the last read so switching between holdings, a ticket and the
    // account dialog does not start a new poll each time. Preflight always reads again.
    fun pollDelay(): Long {
        val last = lastRead ?: return 0L
        val interval = if (account?.positions?.isNotEmpty() == true) 5_000L else 10_000L
        return (last + interval - clock()).coerceIn(0L, interval)
    }

    // The marker is transient and compared by identity. Neither a restored receipt
    // nor a new session for the same wallet inherits a previously viewed outcome.
    fun markOutcomeSeen(marker: Attempt) {
        if (marker.market && marker.receipt != ReceiptState.Pending) seenMarket = marker
    }

    fun canReopen(marker: Attempt) = marker === seenMarket && marker.receipt != ReceiptState.Pending &&
        !marker.receiptSaveFailed && !pending

    fun forgetOutcome() { seenMarket = null }

    private fun invalidate() {
        revision++
        account = null
        lastRead = null
        loading = false
        unavailable = false
    }

    // Hide the preflight snapshot immediately, including when the adapter returned
    // no signature. The visible screen reads the account independently of receipt polling.
    fun orderReturned() {
        seenMarket = null
        invalidate()
    }

    suspend fun refresh(): PhoenixAccount? {
        val read = ++revision
        loading = true
        try {
            val value = fetch().phoenixAccount(address, clock())
            currentCoroutineContext().ensureActive()
            if (read != revision) return null
            require(value.asOf >= lastTime) { FUNDS_CHANGED }
            lastTime = value.asOf
            lastRead = clock()
            account = value
            unavailable = false
            return value
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (read == revision) {
                lastRead = clock()
                account = null
                unavailable = true
            }
            return null
        } finally {
            if (read == revision) loading = false
        }
    }

    fun requireReady(): PhoenixAccount {
        require(!pending && !submitting) { FUNDS_UNKNOWN }
        return requireNotNull(current()) { FUNDS_CHANGED }
    }

    suspend fun checkForReview(request: FundsRequest) {
        request.check(requireReady(), address, clock())
        if (request.action == FundsAction.Close) {
            requireNotNull(refresh()) { FUNDS_CHANGED }
            request.check(requireReady(), address, clock())
        }
    }

    // Only the explicit approval can run this callback. Persist before calling the adapter.
    // Unknown wallet or network errors leave a warning across process death.
    suspend fun dispatch(action: FundsAction, handoff: suspend (FundsSigningGate) -> String) {
        requireReady()
        val gate = FundsSigningGate()
        val marker = FundsAttempt(action, clock())
        submitting = true
        try {
            withContext(NonCancellable) {
                require(persist(marker)) { "Couldn’t save transaction status. No wallet request sent." }
                state = ReceiptState.Pending
                attempt = marker
            }
            currentCoroutineContext().ensureActive()
            val sent = marker.copy(signature = checkedTxId(handoff(gate)))
            withContext(NonCancellable) {
                attempt = sent
                persist(sent)
            }
        } catch (e: Exception) {
            if (gate.refused && marker === attempt) {
                withContext(NonCancellable) {
                    if (persist(null)) attempt = null
                }
            }
            throw e
        } finally {
            submitting = false
            invalidate()
        }
    }

    suspend fun checkReceipt(fetchState: suspend (String) -> ReceiptState) {
        val marker = attempt ?: return
        val signature = marker.signature ?: return
        if (!pending || submitting || checking) return
        checking = true
        try {
            val result = fetchState(signature)
            currentCoroutineContext().ensureActive()
            if (result != ReceiptState.Pending && marker === attempt) {
                invalidate()
                if (persist(null)) state = result
            }
        } finally {
            checking = false
        }
        refresh()
    }

    suspend fun acknowledge(marker: FundsAttempt) {
        require(marker === attempt && pending && !submitting && !checking &&
            marker.canClear(clock()) && current() != null) { FUNDS_UNKNOWN }
        require(persist(null)) { "Couldn’t clear transaction status." }
        attempt = null
        invalidate()
        refresh()
    }
}
