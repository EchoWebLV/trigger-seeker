package app.trigger.seeker

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.Base64

// Shared with the browser. No RPC, wallet or private signing material.
class MarketWireTest {
    private val samples = JSONArray(requireNotNull(javaClass.getResourceAsStream("/market-wire.json"))
        .bufferedReader().use { it.readText() })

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
