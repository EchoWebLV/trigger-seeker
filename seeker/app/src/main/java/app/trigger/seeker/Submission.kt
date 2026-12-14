package app.trigger.seeker

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.google.crypto.tink.subtle.Ed25519Verify
import com.solana.mobilewalletadapter.common.util.Base58
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.security.MessageDigest
import java.util.Base64

// An unreadable success response can still represent an open position. Do not retry the POST.
internal suspend fun paperReceipt(post: suspend () -> JSONObject): JSONObject? = try {
    post()
} catch (e: ServerError) {
    throw e
} catch (_: IOException) {
    null
} catch (_: JSONException) {
    null
}

internal fun attemptKey(origin: String, user: User): String {
    val scope = listOf(origin, user.id, user.address).joinToString("\u0000")
    return MessageDigest.getInstance("SHA-256").digest(scope.encodeToByteArray()).toHexString()
}

internal const val UNKNOWN_WAIT_MS = 90_000L
internal const val RECEIPT_POLL_MS = 10_000L

// Kept under its own key. An older APK sees only the unsigned warning and cannot
// accidentally confirm an unrelated transaction through its signature-only endpoint.
internal data class OrderCandidate(val signature: String, val transaction: String, val receiptSlot: Long?) {
    fun fields(): Array<Pair<String, Any?>> = arrayOf(
        "signature" to signature, "transaction" to transaction, "receiptSlot" to receiptSlot,
    )

    companion object {
        fun decode(json: JSONObject): OrderCandidate? = runCatching {
            val id = checkedTxId(json.getString("signature"))
            val transaction = json.getString("transaction")
            val bytes = Base64.getDecoder().decode(transaction)
            require(bytes.size in 66..1232 && bytes[0] == 1.toByte() && (1..64).all { bytes[it] == 0.toByte() })
            OrderCandidate(id, transaction, json.receiptSlot())
        }.getOrNull()
    }
}

// Only RPC can settle an order. Restoring a saved signature starts a fresh status check.
internal data class Attempt(
    val symbol: String, val side: String, val time: Long, val signature: String? = null, val market: Boolean = false,
    val candidate: OrderCandidate? = null,
) {
    init {
        require(candidate == null || market && signature == null)
    }
    val walletSignature get() = signature ?: candidate?.signature
    val canPoll get() = signature != null || candidate?.receiptSlot != null
    // Transient warning for this screen. The durable marker may still be unsigned.
    var receiptSaveFailed by mutableStateOf(false)
    var receipt by mutableStateOf(ReceiptState.Pending)
        private set
    private var nextPoll = 0L

    fun receiptPollDelay() = (nextPoll - System.currentTimeMillis()).coerceIn(0L, RECEIPT_POLL_MS)

    // Only a matching first response can skip the receipt on a new visit. A
    // changed or uncertain result gets a new identity and stays on screen,
    // even if the ordinary status poll subsequently confirms it.
    suspend fun recheckOutcome(
        current: () -> Attempt?,
        reconcile: suspend (OrderCandidate) -> JSONObject,
        fetch: suspend (String) -> JSONObject,
    ): Attempt {
        require(this === current() && market && canPoll && !receiptSaveFailed && receipt != ReceiptState.Pending)
        val latest = pollReceipt(once = true, fetch = {
            if (candidate != null) {
                reconcile(candidate).also { require(it.opt("signature") == candidate.signature) }
            } else {
                fetch(requireNotNull(signature)).also {
                    require(!it.has("signature") || it.opt("signature") == signature)
                }
            }
        })
        require(this === current()) { "Order status changed. Review the latest transaction." }
        if (latest == receipt) return this
        return copy().also {
            it.receipt = latest
            if (latest == ReceiptState.Pending) it.nextPoll = System.currentTimeMillis() + RECEIPT_POLL_MS
        }
    }

    suspend fun checkReceipt(
        reconcile: (suspend (OrderCandidate) -> JSONObject)? = null,
        fetchState: suspend (String) -> ReceiptState,
    ) {
        if (receipt != ReceiptState.Pending) return
        val result = when {
            candidate?.receiptSlot != null && reconcile != null -> pollReceipt({
                reconcile(candidate).also { require(it.opt("signature") == candidate.signature) }
            })
            signature != null -> fetchState(signature)
            else -> ReceiptState.Pending
        }
        // A poll from a previous screen can finish after a newer one has settled.
        if (receipt == ReceiptState.Pending) receipt = result
    }

    fun unsigned() = copy(signature = null, candidate = null)
    fun canPersistOver(current: Attempt?) = if (walletSignature == null) current == null
        else current == unsigned()

    fun canClearSaved(current: Attempt?) = current == this || receiptSaveFailed && current == unsigned()
    fun canClear(now: Long) = receipt != ReceiptState.Pending || now - time >= UNKNOWN_WAIT_MS

    // A refresh can outlive a session or be superseded by a signed receipt.
    suspend fun checkClear(
        wallet: String, current: () -> Attempt?, refresh: suspend () -> PhoenixAccount?,
        clock: () -> Long = System::currentTimeMillis,
    ) {
        require(this === current()) { "Order status changed. Review the latest transaction." }
        val before = receipt
        if (!market && before != ReceiptState.Pending) return
        require(canClear(clock())) { "Wait 90 seconds before starting another order." }
        val account = refresh()
        require(this === current() && before == receipt && canClear(clock())) {
            "Order status changed. Review the latest transaction."
        }
        require(account?.current(wallet, clock()) == true) { "Couldn’t refresh Phoenix. Check your connection and try again." }
    }

    fun encode(): String = objectOf("symbol" to symbol, "side" to side, "time" to time,
        "signature" to signature, "execution" to "market".takeIf { market },
        "candidate" to candidate?.let { objectOf(*it.fields()) }).toString()

    companion object {
        private val legacyFields = setOf("symbol", "side", "time", "execution", "signature")

        fun decode(json: String): Attempt = with(JSONObject(json)) {
            val market = opt("execution") == "market"
            // Only the original marker shape can authorize a signature-only lookup.
            val legacy = (!has("execution") || market) && keys().asSequence().all { it in legacyFields }
            val exact = if (!legacy) null else (opt("signature") as? String)?.let {
                runCatching { checkedTxId(it) }.getOrNull()
            }
            val candidate = if (!market) null else optJSONObject("candidate")?.let(OrderCandidate::decode)?.let {
                if (has("signature")) it.copy(receiptSlot = null) else it
            }
            Attempt(getString("symbol"), getString("side"), getLong("time"),
                exact, market, candidate)
        }
    }
}

private const val UNCERTAIN_ORDER = "Order status unknown. Check your live positions and orders before retrying."

// Order.checkedBytes() already verified one signer and an empty signature slot.
// Solana signs the remaining message, including the blockhash and all instructions.
// Read the immutable preview separately from the mutable buffer passed to the adapter.
// The server binds the exact original base64 string, including any padding.
internal class MarketReceipt(address: String, private val transaction: String, private val receiptSlot: Long? = null) {
    private val signer = Base58.decode(address)
    private val message = Base64.getDecoder().decode(transaction).let { it.copyOfRange(65, it.size) }

    fun candidate(signature: ByteArray): OrderCandidate? = try {
        Ed25519Verify(signer).verify(signature, message)
        null
    } catch (_: Exception) {
        OrderCandidate(checkedTxId(signature), transaction, receiptSlot)
    }
}

// Commit a durable warning before the signing request. Cancellation or an invalid wallet response
// leaves it intact. Only a wallet signature can upgrade that warning to a submission receipt.
internal suspend fun dispatchOrder(
    pending: Attempt,
    persist: suspend (Attempt) -> Boolean,
    update: (Attempt) -> Unit,
    marketReceipt: MarketReceipt? = null,
    signAndSend: suspend () -> ByteArray,
) {
    require(pending.walletSignature == null && pending.market == (marketReceipt != null))
    withContext(NonCancellable) {
        require(persist(pending)) { "Couldn’t save order status. No wallet request sent." }
        update(pending)
    }
    currentCoroutineContext().ensureActive()
    val signature = signAndSend().copyOf()
    require(signature.size == 64 && signature.any { it != 0.toByte() }) { UNCERTAIN_ORDER }
    withContext(NonCancellable) {
        val candidate = marketReceipt?.let { withContext(Dispatchers.Default) { it.candidate(signature) } }
        val sent = if (candidate == null) pending.copy(signature = checkedTxId(signature))
            else pending.copy(candidate = candidate)
        update(sent)
        // If this write fails, the durable warning still prevents an automatic retry on restart.
        var saved = false
        try {
            saved = persist(sent)
        } finally {
            sent.receiptSaveFailed = !saved
        }
    }
}
