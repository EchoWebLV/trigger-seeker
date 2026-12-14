package app.trigger.seeker

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SolanaTest {
    private val mint = "So11111111111111111111111111111111111111112"
    private val pool = "71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2"

    private fun poolRow() = objectOf("mint" to mint, "pool" to pool, "symbol" to "SOL", "name" to "Wrapped SOL",
        "price" to .0000000012, "change" to -2.35, "volume" to 0, "liquidity" to 985.12,
        "buys" to 123, "sells" to 0)
    private fun feed(vararg rows: JSONObject) =
        objectOf("items" to JSONArray(rows), "updated" to 900L, "stale" to true)

    @Test fun onlyDecoded32ByteKeysCanBecomePoolLinks() {
        assertTrue(isSolanaKey(mint))
        assertEquals("https://www.geckoterminal.com/solana/pools/$pool", poolUrl(pool))
        for (invalid in listOf("", "SOL", "A".repeat(32), "1".repeat(33), pool + "/x", "$pool?x", "0" + mint.drop(1))) {
            assertFalse(invalid, isSolanaKey(invalid))
            assertNull(poolUrl(invalid))
        }
    }

    @Test fun nullsAreDistinctFromZeroAndChangeIsAlreadyPercentagePoints() {
        val data = feed(poolRow(), poolRow()).solanaFeed("")
        assertEquals(900L, data.updated)
        assertTrue(data.stale)
        val row = data.items.single()
        assertEquals(1.2e-9, row.price, 0.0)
        assertEquals("−2.35%", signed(row.change!!))
        assertEquals(0.0, row.volume!!, 0.0)
        assertEquals(985.12, row.liquidity!!, 0.0)
        assertEquals(123L, row.buys!!)
        assertEquals(0L, row.sells!!)
        val missing = feed(poolRow().put("liquidity", -1).put("change", JSONObject.NULL)
            .put("volume", JSONObject.NULL).put("buys", 1.5).put("sells", -1)).solanaFeed(mint).items.single()
        assertNull(missing.liquidity)
        assertNull(missing.change)
        assertNull(missing.volume)
        assertNull(missing.buys)
        assertNull(missing.sells)
    }

    @Test fun neverTrustNamesOrSimilarAddressesAsMintIdentity() {
        val data = feed(poolRow().put("mint", pool), poolRow().put("pool", "javascript:alert()"),
            poolRow().put("mint", "SOL"), poolRow().put("price", 0), poolRow().put("price", "nan"))
        assertTrue(data.solanaFeed(mint).items.isEmpty())
        assertEquals(pool, data.solanaFeed("").items.single().mint)
        assertEquals("SOL", feed(poolRow().put("symbol", "S\u202eO\nL")).solanaFeed(mint).items.single().symbol)
    }
}
