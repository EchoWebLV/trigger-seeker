package app.trigger.seeker

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.solana.mobilewalletadapter.common.util.Base58
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.security.MessageDigest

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

// Only RPC can settle an order. Restoring a saved signature starts a fresh status check.
internal data class Attempt(val symbol: String, val side: String, val time: Long, val signature: String? = null) {
    var receipt by mutableStateOf(ReceiptState.Pending)
        private set

    suspend fun checkReceipt(fetchState: suspend (String) -> ReceiptState) {
        val id = signature ?: return
        if (receipt == ReceiptState.Pending) receipt = fetchState(id)
    }

    fun canClear(now: Long) = receipt != ReceiptState.Pending || now - time >= UNKNOWN_WAIT_MS

    // A refresh can outlive a session or be superseded by a signed receipt.
    suspend fun checkClear(
        wallet: String, current: () -> Attempt?, refresh: suspend () -> PhoenixAccount?,
        clock: () -> Long = System::currentTimeMillis,
    ) {
        require(this === current()) { "Order status changed. Review the latest transaction." }
        if (receipt != ReceiptState.Pending) return
        require(canClear(clock())) { "Wait 90 seconds before clearing an uncertain order." }
        val account = refresh()
        require(this === current() && canClear(clock())) { "Order status changed. Review the latest transaction." }
        require(account?.current(wallet, clock()) == true) { "Couldn’t refresh Phoenix. Your order warning is still active." }
    }

    fun encode(): String = objectOf("symbol" to symbol, "side" to side, "time" to time, "signature" to signature).toString()

    companion object {
        fun decode(json: String): Attempt = with(JSONObject(json)) {
            Attempt(getString("symbol"), getString("side"), getLong("time"),
                optString("signature").takeIf { it.isNotBlank() })
        }
    }
}

// Commit a durable warning before the signing request. Cancellation or an invalid wallet response
// leaves it intact. Only a wallet signature can upgrade that warning to a submission receipt.
internal suspend fun dispatchOrder(
    pending: Attempt,
    persist: suspend (Attempt) -> Boolean,
    update: (Attempt) -> Unit,
    signAndSend: suspend () -> ByteArray,
) {
    withContext(NonCancellable) {
        require(persist(pending)) { "Couldn’t save order status. No wallet request sent." }
        update(pending)
    }
    currentCoroutineContext().ensureActive()
    val signature = signAndSend()
    require(signature.size == 64 && signature.any { it != 0.toByte() }) {
        "Submission status unknown. Check Phoenix before retrying."
    }
    val sent = pending.copy(signature = Base58.encode(signature))
    withContext(NonCancellable) {
        update(sent)
        // If this write fails, the durable warning still prevents an automatic retry on restart.
        persist(sent)
    }
}
