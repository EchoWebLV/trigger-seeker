package app.trigger.seeker

import com.solanamobile.seekerconnect.SeekerConnectException
import com.sun.net.httpserver.HttpServer
import java.io.IOException
import java.net.InetSocketAddress
import java.util.concurrent.CancellationException
import java.util.concurrent.TimeoutException
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ContractTest {
    @Test fun loginInterruptionsDoNotMaskServerFailuresOrDeniedRequests() {
        assertTrue(interruptedWalletLogin(IOException()))
        assertTrue(interruptedWalletLogin(TimeoutException()))
        assertTrue(interruptedWalletLogin(SeekerConnectException(SeekerConnectException.Code.SESSION_CLOSED, "closed")))
        assertFalse(interruptedWalletLogin(ServerError(401, "Challenge expired")))
        assertFalse(interruptedWalletLogin(CancellationException()))
        assertFalse(interruptedWalletLogin(SeekerConnectException(SeekerConnectException.Code.AUTHORIZATION_DECLINED, "declined")))
    }

    @Test fun debugAllowsOnlyLoopbackOverHttp() {
        assertEquals(LOCAL, normalizeOrigin(" $LOCAL/ ", true))
        assertEquals("http://localhost:9000", normalizeOrigin("http://localhost:9000/", true))
        assertNull(normalizeOrigin(LOCAL, false))
        for (debug in listOf(true, false)) {
            assertEquals("https://example.test:7443", normalizeOrigin("https://example.test:7443/", debug))
            listOf(
                "http://example.test", "http://localhost.evil.test", "https://example.test?token=x",
                "https://example.test:99999", "https://name@host.test", "https://example.test/path",
                "https://example.test#fragment", "https://", "not a url", "http://127.0.0.1@other.test",
                "http://192.168.1.1:8787", "file:///localhost",
            ).forEach { assertNull(it, normalizeOrigin(it, debug)) }
        }
    }

    private val address = "11111111111111111111111111111111"
    private val message = "Sign in to Pings\nWallet: $address\nNonce: ${"0123456789ab".repeat(4)}\n" +
        "This verifies your wallet. No transaction or transfer."

    @Test fun nonceRequestAsksForThePingsWalletChallenge() = runBlocking {
        val nonce = "0123456789ab".repeat(4)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/nonce") { request ->
            val body = JSONObject(request.requestBody.bufferedReader().use { it.readText() })
            val valid = request.requestMethod == "POST" && body.opt("brand") == "Pings"
            val response = objectOf("nonce" to nonce).toString().encodeToByteArray()
            request.sendResponseHeaders(if (valid) 200 else 400, response.size.toLong())
            request.responseBody.use { it.write(response) }
        }
        server.start()
        try {
            val api = Api("http://127.0.0.1:${server.address.port}")
            assertEquals(message, challengeText(address, api.loginNonce()))
        } finally {
            server.stop(0)
        }
    }

    @Test fun prefetchedNonceAlwaysProducesTheExactPingsLoginMessage() {
        val nonce = "0123456789ab".repeat(4)
        assertEquals(message, challengeText(address, checkedNonce(nonce)))
        for (invalid in listOf(null, 1, JSONObject.NULL, nonce.uppercase(), nonce.drop(1), "$nonce\n", nonce + "a")) {
            assertThrows(IllegalArgumentException::class.java) { checkedNonce(invalid) }
        }
        assertThrows(IllegalArgumentException::class.java) { challengeText("$address\n", nonce) }
    }

    @Test fun loginRejectsOtherMessagesAndOtherWallets() {
        assertArrayEquals(message.encodeToByteArray(), validateChallenge(address, message))
        listOf(message + "\n", message.replace("0123", "ABC!"), message.replace("Pings", "Trigger"),
            message.replace("Pings", "pings"), message.replace("Pings", "Other"),
            message.replace(address, "other address"), message.substringAfter("Nonce: ").take(48)).forEach {
            assertThrows(IllegalArgumentException::class.java) { validateChallenge(address, it) }
        }
    }

    @Test fun detachedOrCombinedSignaturesMustBelongToRequestedMessage() {
        val bytes = message.encodeToByteArray()
        val signature = ByteArray(64) { it.toByte() }
        assertArrayEquals(signature, detachedSignature(bytes, bytes + signature))
        assertArrayEquals(signature, detachedSignature(bytes, signature))
        assertThrows(IllegalArgumentException::class.java) {
            detachedSignature(bytes, bytes.reversedArray() + signature)
        }
        assertThrows(IllegalArgumentException::class.java) { detachedSignature(bytes, ByteArray(63)) }
    }

    @Test fun roomAndSocialFlagsSurviveParsing() {
        val author = """{"id":"u","name":"reader","address":""}"""
        val doc = JSONObject("""{
            "market":{"symbol":"SOL","name":"Solana","price":150.1,"change":-1.26,
                "volume":2100000,"mark":150,"funding":0.001,"openInterest":100000,"spark":[150.1,151.2]},
            "chart":[[1000,150.1],[2000,151.2]],"updated":2000,"stale":true,
            "people":[$author],"following":["u"],"watching":["SOL-breakout"],
            "strategies":[{"id":"SOL-breakout","name":"Breakout","side":"Long","entry":151,"stop":149,
                "target":155,"reason":"test","status":"Watching","reactions":[{"emoji":"🔥","count":1,"mine":true}],
                "comments":[{"id":"c","author":$author,"text":"plan","created":1000}]}],
            "posts":[{"id":"t","author":$author,"symbol":"SOL","text":"update","side":"Neutral",
                "positionId":"","created":1000,"thread":"","reactions":[],"comments":[]}],
            "positions":[{"id":"p","author":$author,"symbol":"SOL","side":"Long","entry":150,
                "size":1.5,"mark":0,"pnl":0,"opened":1000,"closed":0,"mode":"paper","status":"Open","signature":"",
                "events":[{"time":1000,"text":"paper"}]}]
        }""")
        val room = doc.room()
        assertTrue(room.stale)
        assertEquals(151.2, room.chart.last().value, 1e-8)
        assertEquals(listOf(150.1,151.2), room.market.spark)
        assertTrue(room.strategies.first().discussion.reactions.single().mine)
        assertEquals("plan", room.strategies.first().discussion.comments.single().text)
        assertEquals(setOf("u"), room.following)
        assertEquals(setOf("SOL-breakout"), room.watching)
        assertFalse(room.people.single().wallet)
        assertEquals("Neutral", room.posts.single().side)
        val position = room.positions.single()
        assertTrue(position.open && position.paper)
        assertEquals("N/A", position.pnlText())
        val closed = position.copy(mode = "phoenix", status = "Closed", closed = 10L, mark = 152.0, pnl = 3.0)
        assertFalse(closed.open || closed.paper)
        assertEquals("+$3.00", closed.pnlText())
    }

    @Test fun priceDisplayPreservesPercentUnitsAndSmallValues() {
        assertEquals("−1.26%", signed(-1.26))
        assertEquals("+0.0010%", signed(.001, places = 4))
        assertEquals("$0.0012350", money(.001235))
        assertEquals("$100,000.00", money(100000.0))
        assertEquals("N/A", compact(0.0))
        assertEquals("$2.50M", compact(2500000.0))
        assertEquals("1.52", quantity(1.52000))
    }

    @Test fun alertsUseDescendingTimeOrder() {
        val items = JSONObject("""{"alerts":[{"id":"a","text":"a","symbol":"SOL","time":10},
             {"id":"b","text":"b","symbol":"BTC","time":20}]}""").alerts()
        assertEquals(listOf("b", "a"), items.map { it.id })
    }

    @Test fun replayUsesPercentUnitsAndShowsNewestOccurrenceFirst() {
        val replay = JSONObject("""{
            "updated":4000,
            "trades":[
                {"ts":1000,"end":1100,"px":50,"exit":51,"side":"Long","net":1.90},
                {"ts":2000,"end":2200,"px":51,"exit":51.5,"side":"Short","net":-1.10},
                {"ts":3000,"end":3300,"px":51,"exit":51,"side":"Long","net":0}
            ]
        }""").replay()
        assertEquals(3000L, replay.trades.first().start)
        assertEquals(100.0 / 3, replay.positive!!, 1e-8)
        assertEquals(0.8 / 3, replay.mean!!, 1e-8)
        val empty = JSONObject("""{"updated":10,"trades":[]}""").replay()
        assertNull(empty.positive)
        assertNull(empty.mean)
    }
}
