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

    private fun split(long: Int = 1, short: Int = 7) = objectOf(
        "long" to long, "short" to short, "hyperliquid" to short, "phoenix" to long,
        "observed" to now - 297_000L, "expiresAt" to now + 3_000L)

    private fun position(status: String = "open") = objectOf(
        "status" to status, "observed" to now - 85_000L, "expiresAt" to now + 5_000L,
        "side" to "Long", "size" to 0.3, "usd" to 60.0, "entry" to 205.0, "leverage" to 4, "pnl" to -1.5)

    private fun context() = objectOf("symbol" to "SOL", "expiresAt" to now + 9_000L,
        "setups" to JSONArray().put(objectOf("name" to "Breakout", "side" to "Short")),
        "change" to -3.25, "split" to split())

    private fun enriched() = post().put("postedUsd", 50.0).put("position", position()).put("context", context())

    @Test fun splitUsesAccountsAndComplementaryRoundedPercentagesIndependentOfWhales() {
        fun sample(long: Int, short: Int) = requireNotNull(coin().put("split", split(long, short)).accountSplit(now))
        val eighth = sample(1, 7)
        assertEquals(13, eighth.longPercent)
        assertEquals(87, eighth.shortPercent)
        assertEquals("13% long, 87% short, 8 sampled accounts", eighth.description)
        assertEquals(0, sample(0, 3).longPercent)
        assertEquals(0, sample(1000, 0).shortPercent)
        assertEquals(50, sample(2, 2).shortPercent)
        val pulse = pulse(coin().put("splitStatus", "ready").put("split", split()))
        assertEquals(eighth, pulse.current(now).single().split)
        assertEquals(3_000L, pulse.nextChange(now))
        val expired = pulse.current(now + 3_000L).single()
        assertNull(expired.split)
        assertEquals(SampleStatus.Unavailable, expired.sampleStatus)
        assertEquals(1, expired.whales.size)
    }

    @Test fun unusableSplitsCannotImplyABalancedSampleOrDiscardTheCoin() {
        val invalid = listOf(split(1, 1), split(1000, 1), split(-1, 9), split().put("long", 1.1),
            split().put("long", "1"), split().put("short", "7"), split().put("phoenix", -1),
            split().put("hyperliquid", 5), split().put("hyperliquid", "7"),
            split().put("observed", now - 297_001L), split().put("expiresAt", now),
            split().put("observed", now + 5_001L).put("expiresAt", now + 12_000L),
            split().put("observed", now + 3_000L), split().put("observed", now.toString()))
        for (row in invalid) {
            val item = pulse(coin().put("split", row).put("splitStatus", "ready")).current(now).single()
            assertNull(row.toString(), item.split)
            assertEquals(SampleStatus.Unavailable, item.sampleStatus)
        }
        val legacy = pulse(coin()).current(now).single()
        assertNull(legacy.split)
        assertNull(legacy.sampleStatus)
        val limited = pulse(coin().put("split", split()).put("splitStatus", "limited")).current(now).single()
        assertNull(limited.split)
        assertEquals(SampleStatus.Limited, limited.sampleStatus)
        val checking = pulse(coin().put("splitStatus", "checking"))
        assertEquals(SampleStatus.Checking, checking.current(now).single().sampleStatus)
        assertEquals(5_000L, checking.pollDelay(false))
    }

    @Test fun homePreviewAndFeedRecomposeOnEachIndependentDeadlineWithoutLosingTheOriginal() {
        val sample = requireNotNull(feed(enriched()).calloutFeed(now))
        val home = pulse(coin().put("callouts", JSONArray().put(enriched())))
        assertEquals(30_000L, sample.pollDelay())
        fun visible(offset: Long, expectedDelay: Long): Callout {
            val at = now + offset
            assertEquals(expectedDelay, sample.nextChange(at))
            assertEquals(expectedDelay, home.nextChange(at))
            val item = sample.select(at, "SOL", false).single()
            assertEquals(home.current(at).single().callouts.single(), item)
            assertEquals(50.0, item.postedUsd!!, 0.0)
            return item
        }
        val initial = visible(0L, 3_000L)
        val open = initial.position as CallerPosition.Open
        assertEquals("Long", open.side) // The comment itself says short.
        assertEquals(60.0, open.usd, 0.0)
        assertEquals(0.3, open.size, 0.0)
        assertEquals(205.0, open.entry, 0.0)
        assertEquals(4, open.leverage)
        assertEquals(-1.5, open.pnl!!, 0.0)
        val comparison = requireNotNull(initial.context)
        assertEquals(-3.25, comparison.change!!, 0.0)
        assertEquals(8, comparison.split!!.total)
        assertEquals("Opposite", comparison.alignment(open))
        val noSplit = visible(3_000L, 2_000L)
        assertNull(noSplit.context!!.split)
        assertEquals(open, noSplit.position)
        assertEquals("Against the 24h move", noSplit.context.comparison(noSplit.position))
        val unknown = visible(5_000L, 4_000L)
        assertEquals(CallerPosition.Unavailable, unknown.position)
        assertNull(unknown.context!!.alignment(unknown.position))
        assertNull(unknown.context.comparison(unknown.position))
        assertNull(visible(9_000L, 15_000L).context)
        assertEquals(1L, sample.nextChange(now + 89_999L))
        assertTrue(sample.select(now + 90_000L, null, true).isEmpty())
    }

    @Test fun delayedEnrichmentMayBeNewerThanTheTimestampOfTheCachedFeed() {
        val update = now + 20_000L
        val post = enriched().put("position", position().put("observed", update).put("expiresAt", update + 90_000L))
            .put("context", context().put("expiresAt", update + 150_000L))
        val sample = requireNotNull(feed(post).calloutFeed(update))
        val item = sample.select(update, null, false).single()
        assertTrue(item.position is CallerPosition.Open)
        assertNotNull(item.context)
        assertNull(item.context!!.split)
        val before = sample.select(now, null, false).single()
        assertEquals(CallerPosition.Unavailable, before.position)
        assertNull(before.context)
    }

    @Test fun positionsRequireAFreshCompleteAccountObservationAndNoGuessedFields() {
        val invalid = listOf(position("other"), position().put("observed", now - 85_001L),
            position().put("expiresAt", now), position().put("observed", now + 5_001L).put("expiresAt", now + 15_000L),
            position().put("observed", now + 5_000L), position().put("expiresAt", now.toString()),
            position().put("side", "BUY"), position().put("entry", "205.0"), position().put("usd", -1),
            position().put("size", 0), position("flat").put("observed", 0), position("flat").put("expiresAt", now))
        invalid.forEach { assertEquals(it.toString(), CallerPosition.Unavailable, it.callerPosition(now)) }
        val flat = position("flat").callerPosition(now)
        assertTrue(flat is CallerPosition.Flat)
        val optional = position().put("leverage", 3.5).put("pnl", "1").callerPosition(now) as CallerPosition.Open
        assertNull(optional.leverage)
        assertNull(optional.pnl)
        assertNull((position().put("leverage", 1001).callerPosition(now) as CallerPosition.Open).leverage)
        val zero = position().put("pnl", 0).callerPosition(now) as CallerPosition.Open
        assertEquals(0.0, zero.pnl!!, 0.0)
        val pending = enriched().put("position", position("checking"))
        val sample = requireNotNull(feed(pending).calloutFeed(now))
        assertEquals(CallerPosition.Checking, sample.items.single().position)
        assertEquals(5_000L, sample.pollDelay())
        assertEquals(5_000L, pulse(coin().put("callouts", JSONArray().put(pending))).pollDelay(false))
    }

    @Test fun comparisonWorksWithoutAnyActiveSetupAndDoesNotExtrapolateThinOrMissingSamples() {
        val market = requireNotNull(context().put("setups", JSONArray()).calloutContext("SOL", now))
        val long = position().callerPosition(now)
        val short = position().put("side", "Short").callerPosition(now)
        assertNull(market.alignment(long))
        assertEquals("Against the 24h move · Against the account majority", market.comparison(long))
        assertEquals("With the 24h move · With the account majority", market.comparison(short))
        assertEquals("With the 24h move · Against the account majority", market.copy(change = 2.0).comparison(long))
        assertEquals("With the account majority", market.copy(change = 0.0).comparison(short))
        fun sample(a: Int, b: Int) = market.copy(change = null, split = coin().put("split", split(a, b)).accountSplit(now))
        assertNull(sample(1, 3).comparison(short))
        assertEquals("With the account majority", sample(3, 2).comparison(long))
        assertEquals("Even split", sample(3, 3).comparison(long))
        assertNull(market.copy(change = 0.0, split = null).comparison(long))
        assertNull(market.comparison(position("flat").callerPosition(now)))
        assertNull(market.comparison(CallerPosition.Checking))
        assertNull(market.comparison(CallerPosition.Unavailable))
    }

    @Test fun technicalComparisonRequiresExactInstrumentValidSetupSetAndOpenPosition() {
        fun setup(name: String, side: String) = objectOf("name" to name, "side" to side)
        fun parsed(vararg setups: JSONObject) = requireNotNull(context().put("setups", JSONArray(setups.toList()))
            .calloutContext("SOL", now))
        val long = setup("Breakout", "Long")
        val short = setup("Pullback", "Short")
        val open = position().callerPosition(now)
        assertEquals("Aligned", parsed(long).alignment(open))
        assertEquals("Mixed", parsed(long, short).alignment(open))
        assertNull(parsed(long).alignment(position("flat").callerPosition(now)))
        assertNull(parsed(long, setup("Breakout", "Short")).setups)
        assertNull(parsed(long, setup("fake", "Short")).setups)
        assertNull(parsed(short, setup("Momentum", "strong")).setups)
        assertTrue(parsed().setups!!.isEmpty())
        assertNull(context().put("setups", JSONObject.NULL).calloutContext("SOL", now)!!.setups)
        assertNull(context().put("change", "-1.0").calloutContext("SOL", now)!!.change)
        assertNull(context().put("expiresAt", now).calloutContext("SOL", now))
        assertNull(context().put("expiresAt", now + 155_001L).calloutContext("SOL", now))
        assertNull(context().calloutContext("BTC", now))
        val token = token().put("postedUsd", 60).put("position", position()).put("context", context())
        val perp = post(3, "xyz:OTHER", null).put("postedUsd", -1).put("position", position()).put("context", context())
        val sample = requireNotNull(feed(token, perp).calloutFeed(now))
        assertTrue(sample.select(now, null, false).isEmpty())
        val all = sample.select(now, null, true)
        assertTrue(all.all { it.context == null && it.postedUsd == null })
        assertNull(all.first().position)
        assertTrue(all.last().position is CallerPosition.Open)
        assertNull(perp.put("ticker", "SOL").callout(now))
    }

    @Test fun onlyOpaqueLocalAvatarPathsAreAccepted() {
        val path = "/api/callout-images/" + "ab".repeat(32)
        assertEquals(path, post().put("avatar", path).callout(now)!!.avatar)
        for (invalid in listOf(path + "?a=1", path + "#frag", path.dropLast(1), path.uppercase(),
            "https://pump.fun$path", "//example.test$path", "$path/..", path + "a")) {
            assertNull(post().put("avatar", invalid).callout(now)!!.avatar)
        }
    }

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
