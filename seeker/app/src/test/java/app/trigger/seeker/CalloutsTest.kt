package app.trigger.seeker

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CalloutsTest {
    private val now = 1_800_000_000_000L
    private val solMint = "So11111111111111111111111111111111111111112"
    private fun post(n: Int = 1, mint: String = "SOL", symbol: String? = "SOL"): JSONObject {
        val uuid = "fc443220-f0ec-44a7-a7b1-" + n.toString().padStart(12, '0')
        return objectOf(
            "id" to "pump:$uuid", "asset" to "perp", "network" to "Hyperliquid", "mint" to mint,
            "symbol" to (symbol ?: JSONObject.NULL), "ticker" to mint.substringAfterLast(':'),
            "url" to "https://pump.fun/callouts/$mint/$uuid", "text" to "Seeing a short?",
            "author" to "observer", "at" to now - n * 1_000L, "expiresAt" to now + 90_000L)
    }

    private fun token() = post(2, solMint, null).put("asset", "token")
        .put("network", "Solana").put("ticker", "SOL").put("author", "tokenwatch")

    private fun feed(vararg posts: JSONObject) = objectOf("status" to "ready", "updated" to now,
        "expiresAt" to now + 90_000L, "items" to JSONArray(posts.toList()))

    private fun coin() = objectOf("symbol" to "SOL", "expiresAt" to now + 130_000L, "price" to 123.0,
        "whales" to JSONArray().put(objectOf("id" to "p", "observed" to now, "usd" to 33_500,
            "side" to "Long", "venue" to "Phoenix")))

    private fun pulse(coin: JSONObject, partial: JSONArray = JSONArray()) = objectOf("updated" to now,
        "partial" to partial, "coins" to JSONArray().put(coin)).homePulse(now)

    @Test fun marketsAreMatchedByExactContractAndTokenTickerCannotMasqueradeAsAPerp() {
        val feed = requireNotNull(feed(token(), post(), post(), post(3, "xyz:TSLA", "TSLA"),
            post(4, "TSLA", null)).calloutFeed(now))
        assertEquals(listOf("SOL", "TSLA"), feed.select(now, null, false).map { it.symbol })
        assertEquals(listOf("SOL", null, "TSLA", null), feed.select(now, null, true).map { it.symbol })
        assertEquals("observer", feed.select(now, "SOL", true).single().author)
        assertEquals("xyz:TSLA", feed.select(now, "TSLA", false).single().mint)
        assertEquals(solMint, feed.select(now, null, true, "  tokenWATCH ").single().mint)
        assertTrue(feed.select(now, null, false, "TokenWatch").isEmpty())
        assertEquals(2, feed.select(now, null, false, "short").size)
        assertEquals(post().getString("url"), feed.items.first().url)
        assertNull(token().put("symbol", "SOL").callout(now))
        assertNull(post(mint = "xyz:SOL").callout(now))
        assertNull(post(mint = "TSLA", symbol = "TSLA").callout(now))
        assertNull(post(mint = "xyz:SPY", symbol = "SPY").callout(now))
        assertNull(post(mint = "xyz:NVDA", symbol = "TSLA").callout(now))
        assertNull(post().put("ticker", "BTC").callout(now))
        assertNull(post().put("network", "Solana").callout(now))
        assertNull(token().put("network", "Base").callout(now))
    }

    @Test fun sourceCannotRedirectTheReaderOrInjectControlCharacters() {
        val url = post().getString("url")
        for (invalid in listOf(
            url.replace("pump.fun", "pump.fun.example"), url.replace("pump.fun", "pump.fun@other.test"),
            url.replace("https", "http"), url.replace("SOL", "BTC"), url + "?next=evil", url + "/..",
            post(2).getString("url"), "javascript:alert(0)")) {
            assertNull(post().put("url", invalid).callout(now))
        }
        assertNull(post().put("id", "pump:bogus").callout(now))
        assertNull(post(mint = "../SOL", symbol = null).callout(now))
        assertNull(post().put("author", "a" + 0x202e.toChar()).callout(now))
        assertNull(post().put("text", "").callout(now))
        assertNull(post().put("ticker", "x".repeat(25)).callout(now))
        assertNull(post().put("text", "x".repeat(561)).callout(now))
    }

    @Test fun discussionCountsIncludeEachFreshMarketPostOnceAndIgnoreLookalikeTokens() {
        val btc = post(3, "BTC", "BTC")
        val eth = post(4, "ETH", "ETH")
        val extra = post(5, "ETH", "ETH").put("expiresAt", now + 5_000L)
        val sample = requireNotNull(feed(post(), post(), token(), btc, eth, extra).calloutFeed(now))
        assertEquals(listOf("ETH" to 2, "BTC" to 1, "SOL" to 1), sample.mostDiscussed(now).map { it.toPair() })
        assertEquals(listOf("BTC", "ETH", "SOL"), sample.mostDiscussed(now + 5_000L).map { it.key })
        assertTrue(sample.mostDiscussed(now + 90_000L).isEmpty())
    }

    @Test fun clockSkewAndExpiryBoundBothPostsAndTheOverallSample() {
        val almostOld = post(2).put("at", now - UTC_DAY + 1_000L)
        val sample = requireNotNull(feed(post(), almostOld).calloutFeed(now))
        assertEquals(1_000L, sample.nextChange(now))
        assertEquals(1, sample.select(now + 1_000L, null, false).size)
        assertEquals(2L, sample.nextChange(now + 89_998L))
        assertTrue(sample.select(now + 90_000L, null, false).isEmpty())
        assertTrue(sample.select(now - 5_001L, null, false).isEmpty())
        assertNull(post().put("at", now + 5_001L).callout(now))
        assertNull(post().put("at", now - UTC_DAY).callout(now))
        assertNull(post().put("expiresAt", now + 90_001L).callout(now))
        assertNull(post().put("expiresAt", now.toString()).callout(now))
        assertNull(feed(post()).calloutFeed(now + 90_000L))
        assertNull(feed(post()).put("expiresAt", now + 90_001L).calloutFeed(now))
        assertNull(feed(post()).put("status", "unavailable").calloutFeed(now))
        assertNotNull(feed().calloutFeed(now))
    }

    @Test fun aNeutralSatelliteOpensOnlyExactFreshPostsAndDoesNotAffectWhales() {
        val rows = JSONArray().put(post()).put(token()).put(post(4, "BTC", "BTC")).put(post())
        val pulse = pulse(coin().put("callouts", rows).put("calloutCount", 3))
        assertTrue(pulse.supportsCallouts)
        val item = pulse.current(now).single()
        assertEquals(3, item.calloutCount)
        assertEquals("SOL", item.callouts.single().symbol)
        assertEquals(Satellite.Callouts, item.satellites(PulseFilter.Callouts).single())
        assertNull(Satellite.Callouts.side)
        assertEquals(listOf(PulseFilter.Callouts, PulseFilter.Whales),
            item.sections(PulseFilter.All, Satellite.Callouts))
        assertEquals(7L, pulse.nextChange(now + 89_993L))
        val expired = pulse.current(now + 90_000L).single()
        assertTrue(expired.callouts.isEmpty())
        assertEquals(0, expired.calloutCount)
        assertEquals(listOf(Satellite.WhaleLong), expired.satellites(PulseFilter.All))
    }

    @Test fun legacyAndUnavailableSourcesHaveDistinctStates() {
        assertFalse(pulse(coin()).supportsCallouts)
        val empty = pulse(coin().put("callouts", JSONArray()))
        assertTrue(empty.supportsCallouts)
        assertTrue(empty.current(now).single().unavailable(PulseFilter.Callouts, empty.partial).isEmpty())
        val outage = pulse(coin().put("callouts", JSONArray().put(post())), JSONArray().put("callouts"))
        val item = outage.current(now).single()
        assertTrue(outage.supportsCallouts)
        assertTrue(item.callouts.isEmpty())
        assertEquals(listOf(PulseFilter.Callouts), item.unavailable(PulseFilter.All, outage.partial))
    }
}
