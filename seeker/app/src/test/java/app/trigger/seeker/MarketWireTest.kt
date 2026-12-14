package app.trigger.seeker

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.Base64

// Shared with the browser. No RPC, wallet or private signing material.
class MarketWireTest {
    private val samples = JSONArray(requireNotNull(javaClass.getResourceAsStream("/market-wire.json"))
        .bufferedReader().use { it.readText() })

    @Test fun optionalMarketReceiptSlotUsesOnlyPositiveSafeJsonIntegers() {
        for (i in 0 until samples.length()) {
            val item = samples.getJSONObject(i)
            val p = item.getJSONObject("preview")
            val q = item.getJSONObject("request")
            assertNull(readOrder(p, q).receiptSlot)
            assertEquals(42L, readOrder(p.put("receiptSlot", 42), q).receiptSlot)
            for (bad in listOf("42", 0, -1, 1.5, 9_007_199_254_740_992L, JSONObject.NULL)) {
                assertNull(readOrder(p.put("receiptSlot", bad), q).receiptSlot)
            }
        }
    }

    @Test fun bothDirectionsRecoverTheOriginalWireAfterAMutatingAdapterAndRestart() = runBlocking {
        for (i in 0 until samples.length()) {
            val item = samples.getJSONObject(i)
            val quote = item.getJSONObject("preview").put("receiptSlot", 123456)
            val order = readOrder(quote, item.getJSONObject("request"))
            val bytes = order.checkedBytes()
            var stored = ""
            val marker = Attempt(order.symbol, order.side, order.expires - 1000, market = true)
            dispatchOrder(marker, { stored = it.encode(); true }, {},
                MarketReceipt(order.address, order.transaction, order.receiptSlot)) {
                bytes.fill(0)
                ByteArray(64) { 7 }
            }
            val restored = Attempt.decode(stored)
            assertEquals(marker, restored.unsigned())
            assertNull(restored.signature)
            val candidate = requireNotNull(restored.candidate)
            assertEquals(quote.getString("transaction"), candidate.transaction)
            assertEquals(123456L, candidate.receiptSlot)
            restored.checkReceipt(reconcile = {
                objectOf("state" to "confirmed", "signature" to it.signature)
            }) { error("Unverified transaction reached generic lookup") }
            assertEquals(ReceiptState.Confirmed, restored.receipt)
        }
    }

    @Test fun marketMessagesMustBindTheEntryToItsOwnConditionalExits() {
        for (i in 0 until samples.length()) {
            val item = samples.getJSONObject(i)
            val p = item.getJSONObject("preview")
            val q = item.getJSONObject("request")
            val raw = Base64.getDecoder().decode(p.getString("transaction"))
            fun read(message: JSONObject, execution: String? = "market", usd: Double = q.getDouble("usd")) =
                message.checkedOrder(q.getString("address"), q.getString("symbol"), q.getString("side"),
                    Levels(q.getDouble("entry"), q.getDouble("stop"), q.getDouble("target")),
                    usd, p.getLong("expires") - 10000, execution).checkedBytes()

            assertArrayEquals(raw, read(p))
            assertThrows(IllegalArgumentException::class.java) { read(p, execution = null) }
            assertThrows(IllegalArgumentException::class.java) { read(p, usd = q.getDouble("usd") + 1) }
            for ((key, value) in listOf(
                "limitTicks" to (p.getLong("limitTicks") + 1).toString(),
                "limit" to p.getDouble("limit") + .01, "execution" to "limit",
                "createsAccount" to !p.getBoolean("createsAccount"),
                "target" to p.getDouble("target") + .01,
            )) {
                assertThrows(IllegalArgumentException::class.java) {
                    read(JSONObject(p.toString()).put(key, value))
                }
            }
            // Alter every account and the instruction bytes, not the dynamic blockhash.
            val block = 69 + raw[68].toInt() * 32
            val order = readOrder(p, q)
            for (offset in raw.indices) {
                if (offset in block until block + 32) continue
                val changed = raw.copyOf()
                changed[offset] = (changed[offset].toInt() xor 1).toByte()
                val encoded = Base64.getEncoder().encodeToString(changed)
                assertThrows("Altered byte $offset", IllegalArgumentException::class.java) {
                    order.copy(transaction = encoded).checkedBytes()
                }
            }
        }
    }

    private fun readOrder(p: JSONObject, q: JSONObject) =
        p.checkedOrder(q.getString("address"), q.getString("symbol"), q.getString("side"),
            Levels(q.getDouble("entry"), q.getDouble("stop"), q.getDouble("target")),
            q.getDouble("usd"), p.getLong("expires") - 10000, "market")
}
