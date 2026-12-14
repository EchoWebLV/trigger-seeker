package app.trigger.seeker

import com.solana.mobilewalletadapter.common.util.Base58
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64

class PhoenixTest {
    // Real, unsigned Rise SDK packet. The time is frozen for offline tests.
    private val fixture = JSONObject(requireNotNull(javaClass.getResource("/sol-unsigned.json")).readText())
    private val address = fixture.getString("address")
    private val now = fixture.getLong("expires") - 30_000
    private val raw = Base64.getDecoder().decode(fixture.getString("transaction"))
    private val ask = "5f2d44a8e8dad25c0101c914000000000000770100000000000001000000000000000000000000000000000000000000000000000000000100000044160000000000007d1600000000000001010001ec13000000000000ec13000000000000".hexToByteArray()
    // 12 keys, a blockhash and an optional account-creation instruction.
    private val instructionCountOffset = 485
    private val finalInstructionOffset = 506
    private val accountsOffset = finalInstructionOffset + 2
    private val marketKeyOffset = 69 + 4 * 32

    private fun bytes(long: Boolean, create: Boolean = true): ByteArray {
        val wire = raw.clone()
        if (!long) ask.copyInto(wire, wire.size - ask.size)
        if (create) return wire
        return wire.copyOfRange(0, instructionCountOffset) + 1.toByte() + wire.copyOfRange(finalInstructionOffset, wire.size)
    }

    private fun quote(long: Boolean = true, create: Boolean = true, wire: ByteArray = bytes(long, create)) =
        JSONObject(fixture.toString()).apply {
            put("transaction", Base64.getEncoder().encodeToString(wire))
            put("createsAccount", create)
            if (!long) {
                put("side", "Short")
                put("stop", 57.00)
                put("target", 51.00)
                put("stopTicks", "5700")
                put("targetTicks", "5100")
            }
        }

    private fun validate(doc: JSONObject, long: Boolean = true, symbol: String = "SOL"): Order {
        val setup = Setup(Discussion("$symbol-breakout", listOf(), listOf()), "Breakout", if (long) "Long" else "Short",
            53.21, if (long) 51.00 else 57.00, if (long) 57.00 else 51.00, "", "Triggered")
        return doc.checkedOrder(address, symbol, setup, 200.0, now)
    }

    @Test fun authenticPhoenixInstructionsValidateBothDirectionsAndOptionalSetup() {
        assertEquals(3.75, validate(fixture).size, 0.0)
        for (long in listOf(true, false)) for (create in listOf(false, true)) {
            assertArrayEquals(bytes(long, create), validate(quote(long, create), long).checkedBytes())
        }
    }

    @Test fun passiveLimitIsValidatedIndependentlyOfSpotEstimate() {
        val signal = Setup(Discussion("SOL-momentum", emptyList(), emptyList()), "Momentum", "Long",
            53.25, 51.00, 57.00, "", "Triggered", limit = 53.21)
        assertThrows(IllegalArgumentException::class.java) {
            fixture.checkedOrder(address, "SOL", signal, 200.0, now)
        }
        val order = fixture.checkedOrder(address, "SOL", signal.copy(entry = signal.limit), 200.0, now)
        assertEquals(53.21, order.entry, 0.0)
    }

    @Test fun changingSignerProgramTransferSideOrOrderBytesIsRejected() {
        val sensitive = listOf(0, 1, 65, 66, 67, 68, 69, 389, instructionCountOffset, finalInstructionOffset,
            accountsOffset + 3, accountsOffset + 8) + (raw.size - 95 until raw.size)
        sensitive.forEach { index ->
            val bad = raw.clone()
            bad[index] = (bad[index] + 1).toByte()
            assertThrows("Mutation $index", IllegalArgumentException::class.java) {
                validate(quote(wire = bad))
            }
        }
        assertThrows(IllegalArgumentException::class.java) { validate(quote(wire = raw + 0.toByte())) }
        assertThrows(IllegalArgumentException::class.java) { validate(quote(wire = bytes(false))) }
    }

    @Test fun unknownOrSubstitutedMarketsAreRejectedEvenWithMatchingTickAndLotScales() {
        // AAVE and SOL share the same precision. Checking conversions alone cannot tell them apart.
        val changedKey = raw.clone()
        Base58.decode(phoenixMarkets.getValue("AAVE").publicKey).copyInto(changedKey, marketKeyOffset)
        assertThrows(IllegalArgumentException::class.java) { validate(quote(wire = changedKey)) }
        assertThrows(IllegalArgumentException::class.java) { validate(quote().put("symbol", "AAVE"), symbol = "AAVE") }
        assertThrows(IllegalArgumentException::class.java) { validate(quote().put("symbol", "OTHER"), symbol = "OTHER") }
        val swapped = raw.clone()
        swapped[accountsOffset + 8] = 3
        assertThrows(IllegalArgumentException::class.java) { validate(quote(wire = swapped)) }
        val wrongSigner = raw.clone()
        wrongSigner[accountsOffset + 3] = 1
        assertThrows(IllegalArgumentException::class.java) { validate(quote(wire = wrongSigner)) }
    }

    @Test fun lotsAndPriceScalesComeFromThePinnedMarket() {
        assertEquals(42, phoenixMarkets.size)
        assertEquals(42, phoenixMarkets.values.map { it.publicKey }.toSet().size)
        assertEquals(phoenixMarkets.keys, marketLogos.keys)
        assertEquals("0.001", phoenixMarkets.getValue("NVDA").units(1).toPlainString())
        assertEquals("$1.23", exactUsd(phoenixMarkets.getValue("SPY").price(123)))
        assertEquals("$1.234", exactUsd(phoenixMarkets.getValue("SOXL").price(1234)))
        val sol = phoenixMarkets.getValue("SOL")
        assertEquals("3.75", sol.units(375).toPlainString())
        assertEquals("$53.21", exactUsd(sol.price(5321)))
        val pump = phoenixMarkets.getValue("PUMP")
        assertEquals("37500", pump.units(375).toPlainString())
        assertEquals("$0.0000001", exactUsd(pump.price(1)))
        assertEquals("0.0001", phoenixMarkets.getValue("BTC").units(1).toPlainString())
        val xrp = phoenixMarkets.getValue("XRP")
        assertEquals("$1.00", exactUsd(xrp.price(1000)))
        assertEquals("$1.004", exactUsd(xrp.price(1004)))
        val order = validate(fixture)
        assertThrows(IllegalArgumentException::class.java) { order.copy(size = .375, usd = 19.95375).checkedBytes() }
        assertThrows(IllegalArgumentException::class.java) {
            order.copy(entry = 5.321, target = 5.7, stop = 5.1).checkedBytes()
        }
        val forged = raw.clone()
        forged[forged.size - 95 + 18] = 0x78
        assertThrows(IllegalArgumentException::class.java) {
            validate(quote(wire = forged).put("baseLots", "376"))
        }
    }

    @Test fun alteredDetailsAndExpiredQuotesAreRejected() {
        listOf("entry" to 53.2, "stop" to 40.0, "target" to 55.0, "symbol" to "ETH", "address" to "different",
            "side" to "Short", "fee" to -1.0, "usd" to 201.0, "entryTicks" to "5300", "baseLots" to "374",
            "expires" to now, "expires" to now + 120_000L, "createsAccount" to false).forEach { (field, value) ->
            assertThrows(field, IllegalArgumentException::class.java) { validate(quote().put(field, value)) }
        }
    }
}
