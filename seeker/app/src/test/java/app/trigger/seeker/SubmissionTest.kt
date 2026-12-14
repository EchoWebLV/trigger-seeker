package app.trigger.seeker

import com.solana.mobilewalletadapter.common.util.Base58
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

class SubmissionTest {
    private val pending = Attempt("SOL", "Long", 123L)
    private var persisted: String? = null
    private var current: Attempt? = null

    private suspend fun dispatch(wallet: suspend () -> ByteArray) {
        dispatchOrder(
            pending,
            persist = { persisted = it.encode(); true },
            update = { current = it },
            signAndSend = wallet,
        )
    }

    // RFC 8032 section 7.1, test 2. Public verification data only.
    private val signer = Base58.encode(
        "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c".hexToByteArray())
    private val proof = ("92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da" +
        "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00").hexToByteArray()
    private fun packet(message: Byte) = byteArrayOf(1) + ByteArray(64) + byteArrayOf(message)

    @Test fun marketReceiptVerifiesAnImmutableCopyOfTheExactMessage() = runBlocking {
        val bytes = packet(0x72)
        val marker = pending.copy(market = true)
        dispatchOrder(marker, { persisted = it.encode(); true }, { current = it }, MarketReceipt(signer, bytes)) {
            bytes[65] = 0x73
            proof
        }
        assertEquals(marker.copy(signature = Base58.encode(proof)), current)
        assertEquals(current, Attempt.decode(persisted!!))
    }

    @Test fun unrelatedMarketReceiptsRemainUncertainAndCannotUnlockOrPollAnotherOrder() {
        val marker = pending.copy(market = true)
        val other = Base58.encode(ByteArray(32) { 8 })
        for ((key, bytes, signature) in listOf(
            Triple(signer, packet(0x73), proof),
            Triple(other, packet(0x72), proof),
            Triple(signer, packet(0x72), ByteArray(64) { 7 }),
            Triple(signer, packet(0x72), ByteArray(63)),
        )) {
            var requests = 0
            val error = assertThrows(IllegalArgumentException::class.java) {
                runBlocking {
                    dispatchOrder(marker, { persisted = it.encode(); true }, { current = it }, MarketReceipt(key, bytes)) {
                        requests++
                        signature
                    }
                }
            }
            assertTrue(error.message!!.contains("unknown"))
            assertEquals(1, requests)
            assertEquals(marker, current)
            val restored = Attempt.decode(persisted!!)
            assertEquals(marker, restored)
            assertFalse(marker.canPersistOver(restored))
            assertFalse(restored.canClear(marker.time))
            runBlocking { restored.checkReceipt { error("Unverified transaction reached receipt polling") } }
            assertEquals(ReceiptState.Pending, restored.receipt)
        }
    }

    @Test fun marketWithoutReceiptBindingNeverRequestsTheWallet() {
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking {
                dispatchOrder(pending.copy(market = true), { true }, { current = it }) {
                    error("Missing binding reached the adapter")
                }
            }
        }
        assertNull(current)
    }

    @Test fun signatureUpgradesPersistedAttemptAfterWalletAcknowledgement() = runBlocking {
        dispatch {
            assertEquals(pending, current)
            assertEquals(pending, Attempt.decode(persisted!!))
            ByteArray(64) { it.toByte() }
        }
        assertNotNull(current?.signature)
        assertEquals(current, Attempt.decode(persisted!!))
    }

    @Test fun interruptedActivityLeavesUnknownStatusAcrossRestarts() = runBlocking {
        val scope = launch { dispatch { awaitCancellation() } }
        yield()
        scope.cancelAndJoin()
        assertTrue(scope.isCancelled)
        assertEquals(pending, current)
        assertEquals(pending, Attempt.decode(persisted!!))
    }

    @Test fun walletExceptionsAndInvalidResponsesCannotClearThePendingWarning() {
        for (error in listOf(IOException("wallet transport"), CancellationException("wallet closed"))) {
            assertThrows(error.javaClass) { runBlocking { dispatch { throw error } } }
            assertEquals(pending, Attempt.decode(persisted!!))
        }
        assertThrows(IllegalArgumentException::class.java) { runBlocking { dispatch { ByteArray(63) } } }
        assertEquals(pending, current)
    }

    @Test fun failedPersistenceBlocksTheWalletCall() {
        var called = false
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking {
                dispatchOrder(pending, persist = { false }, update = { current = it }) {
                    called = true
                    ByteArray(64)
                }
            }
        }
        assertFalse(called)
        assertNull(current)
    }

    @Test fun attemptsAreBoundToWalletUserAndServerButSurviveAHandleChange() {
        val account = User("id", "first", "walletA")
        val key = attemptKey(LOCAL, account)
        assertEquals(key, attemptKey(LOCAL, account.copy(name = "second")))
        assertNotEquals(key, attemptKey(LOCAL, account.copy(id = "other")))
        assertNotEquals(key, attemptKey(LOCAL, account.copy(address = "walletB")))
        assertNotEquals(key, attemptKey("https://example.test", account))
    }

    @Test fun failedOrSupersededRequestsKeepTheDisplayedChartInterval() {
        val cached = ChartRange("1D")
        val loading = cached.copy(requested = "1M")
        assertEquals("1D", loading.displayed)
        assertEquals(cached, loading.completed("1M", false))
        val next = loading.copy(requested = "1W")
        assertEquals(next, next.completed("1M", true))
        assertEquals(ChartRange("1W"), next.completed("1W", true))
    }
}
