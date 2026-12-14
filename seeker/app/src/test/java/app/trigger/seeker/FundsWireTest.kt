package app.trigger.seeker

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.Base64

// Unsigned mainnet SDK messages for a random public key. Used on web and Android.
class FundsWireTest {
    private val samples = JSONArray(requireNotNull(javaClass.getResourceAsStream("/funds-wire.json"))
        .bufferedReader().use { it.readText() })

    private fun each(block: (JSONObject, JSONObject, String, Long, ByteArray) -> Unit) {
        for (i in 0 until samples.length()) {
            val item = samples.getJSONObject(i)
            val p = item.getJSONObject("preview")
            block(p, item.getJSONObject("request"), p.getString("address"), p.getLong("expires") - 30_000L,
                Base64.getDecoder().decode(p.getString("transaction")))
        }
    }

    private fun rejected(block: suspend () -> Unit) {
        assertThrows(IllegalArgumentException::class.java) { runBlocking { block() } }
    }

    @Test fun sdkMessagesMatchThePreview() = each { p, q, address, now, raw ->
        assertArrayEquals(raw, runBlocking { checkedFunds(p, q, address, now) })
    }

    @Test fun wrongOwnerAgeAndOrderAreRejected() = each { p, q, address, now, _ ->
        rejected { checkedFunds(p, q, "11111111111111111111111111111111", now) }
        rejected { checkedFunds(p, q, address, now + 30_000) }
        rejected { checkedFunds(p, q, address, now - 16_000) }
        when (q.getString("action")) {
            "register" -> q.put("action", "withdraw")
            "close" -> q.put("netBaseLots", -q.getLong("netBaseLots"))
            else -> q.put("amountUsd", q.getDouble("amountUsd") + 0.000001)
        }
        rejected { checkedFunds(p, q, address, now) }
    }

    @Test fun swappedAccountsUnexpectedSignaturesAndEditedInstructionsAreRejected() = each { p, q, address, now, raw ->
        val header = 1 + raw[0] * 64
        val keys = raw[header + 3].toInt()
        val indexes = listOf(0, 1, header, header + 2, raw.lastIndex - 1, raw.lastIndex) +
            (0 until keys).map { header + 4 + 32 * it }
        for (i in indexes) {
            val altered = raw.copyOf()
            altered[i] = (altered[i].toInt() xor 1).toByte()
            p.put("transaction", Base64.getEncoder().encodeToString(altered))
            rejected { checkedFunds(p, q, address, now) }
        }
        p.put("transaction", Base64.getEncoder().encodeToString(raw + byteArrayOf(0)))
        rejected { checkedFunds(p, q, address, now) }
    }

    @Test fun onlyWalletSignatureSlotCanChange() = each { _, q, _, _, raw ->
        if (q.getString("action") == "register") {
            val signed = raw.copyOf().apply { fill(1, 1, 65) }
            assertArrayEquals(signed, checkedRegistrationSignature(raw, signed))
            rejected { checkedRegistrationSignature(raw, raw) }
            rejected { checkedRegistrationSignature(raw, signed.copyOf().apply { set(65, 1) }) }
            rejected { checkedRegistrationSignature(raw, signed.copyOf().apply { set(129, 1) }) }
            rejected { checkedRegistrationSignature(raw, signed + byteArrayOf(0)) }
        }
    }
}
