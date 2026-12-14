package app.trigger.seeker

import com.solana.mobilewalletadapter.common.util.Base58
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.util.Base64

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

    private fun receipt(key: String, bytes: ByteArray, slot: Long? = null) =
        MarketReceipt(key, Base64.getEncoder().encodeToString(bytes), slot)

    @Test fun reopeningRequiresOneFreshMatchingReceiptBeforeAutomaticClear() = runBlocking {
        val signature = Base58.encode(proof)
        val candidate = OrderCandidate(signature, Base64.getEncoder().encodeToString(packet(0x73)), 42L)
        for (bound in listOf(false, true)) for (state in listOf("confirmed", "failed")) {
            val marker = pending.copy(market = true, signature = signature.takeUnless { bound },
                candidate = candidate.takeIf { bound })
            marker.checkReceipt(reconcile = { objectOf("state" to state, "signature" to signature) }) {
                if (state == "confirmed") ReceiptState.Confirmed else ReceiptState.Failed
            }
            val session = FundsSession(signer, null, { error("No account read") }, { error("No write") })
            session.markOutcomeSeen(marker)
            suspend fun verify(response: () -> JSONObject): Attempt {
                var reads = 0
                val latest = marker.recheckOutcome({ marker }, reconcile = {
                    assertTrue(bound)
                    assertSame(candidate, it)
                    reads++
                    response()
                }, fetch = {
                    assertFalse(bound)
                    assertEquals(signature, it)
                    reads++
                    response()
                })
                assertEquals(1, reads)
                return latest
            }
            assertSame(marker, verify { objectOf("state" to state, "signature" to signature) })
            if (!bound) assertSame(marker, verify { objectOf("state" to state) })
            val other = if (state == "confirmed") ReceiptState.Failed else ReceiptState.Confirmed
            val changed = verify { objectOf("state" to other.name.lowercase(), "signature" to signature) }
            assertEquals(other, changed.receipt)
            assertFalse(session.canReopen(changed))
            for (reply in listOf<() -> JSONObject>(
                { objectOf("state" to "pending", "signature" to signature) },
                { throw IOException() },
                { objectOf("state" to true, "signature" to signature) },
                { objectOf("state" to state, "signature" to "unrelated") },
                { objectOf("state" to if (bound) state else "unknown") },
            )) {
                val fresh = verify(reply)
                assertNotSame(marker, fresh)
                assertEquals(marker.encode(), fresh.encode())
                assertEquals(ReceiptState.Pending, fresh.receipt)
                assertFalse(session.canReopen(fresh))
                assertFalse(fresh.canClear(marker.time))
                assertTrue(fresh.receiptPollDelay() > 0L)
            }
        }
    }

    @Test fun detachedReceiptRecheckCannotUpdateAReplacementSession() {
        val marker = pending.copy(market = true, signature = Base58.encode(proof))
        var active: Attempt? = marker
        runBlocking { marker.checkReceipt { ReceiptState.Confirmed } }
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking {
                marker.recheckOutcome({ active }, { error("Unexpected reconciliation") }) {
                    active = marker.copy()
                    objectOf("state" to "confirmed")
                }
            }
        }
        assertEquals(ReceiptState.Pending, active?.receipt)
    }

    @Test fun marketReceiptVerifiesAnImmutableCopyOfTheExactMessage() = runBlocking {
        val bytes = packet(0x72)
        val marker = pending.copy(market = true)
        dispatchOrder(marker, { persisted = it.encode(); true }, { current = it }, receipt(signer, bytes)) {
            bytes[65] = 0x73
            proof
        }
        assertEquals(marker.copy(signature = Base58.encode(proof)), current)
        assertEquals(current, Attempt.decode(persisted!!))
        val exact = requireNotNull(current)
        assertFalse(exact.receiptSaveFailed)
        exact.checkReceipt(reconcile = { throw AssertionError("Exact proof does not need reconciliation") }) {
            assertEquals(Base58.encode(proof), it)
            ReceiptState.Confirmed
        }
        assertEquals(ReceiptState.Confirmed, exact.receipt)
    }

    @Test fun mismatchesStayUnverifiedAcrossRestartWithAnOldServer() = runBlocking {
        val marker = pending.copy(market = true)
        val other = Base58.encode(ByteArray(32) { 8 })
        for ((key, bytes, signature) in listOf(
            Triple(signer, packet(0x73), proof),
            Triple(other, packet(0x72), proof),
            Triple(signer, packet(0x72), ByteArray(64) { 7 }),
        )) {
            var requests = 0
            dispatchOrder(marker, { persisted = it.encode(); true }, { current = it }, receipt(key, bytes)) {
                requests++
                signature
            }
            assertEquals(1, requests)
            val stored = JSONObject(persisted!!)
            assertFalse(stored.has("signature")) // Older APKs must only see a pending warning.
            assertEquals(Base58.encode(signature), stored.getJSONObject("candidate").getString("signature"))
            val restored = Attempt.decode(persisted!!)
            assertEquals(current, restored)
            assertFalse(marker.canPersistOver(restored))
            assertTrue(restored.canPersistOver(marker))
            assertFalse(restored.canClear(marker.time))
            assertFalse(restored.canPoll)
            restored.checkReceipt(reconcile = { throw AssertionError("Missing preview slot") }) {
                error("Unverified transaction reached receipt polling")
            }
            assertEquals(ReceiptState.Pending, restored.receipt)
        }
    }

    @Test fun changedMessageRequiresARestoredBoundReceiptAndMatchingResponse() = runBlocking {
        val marker = pending.copy(market = true)
        val bytes = packet(0x73)
        val transaction = Base64.getEncoder().encodeToString(bytes)
        val signature = Base58.encode(proof)
        val binding = receipt(signer, bytes, 42L)
        dispatchOrder(marker, { persisted = it.encode(); true }, { current = it }, binding) {
            bytes[65] = 0x72 // Adapter must not change the comparison or reconciliation payload.
            proof
        }
        val restored = Attempt.decode(persisted!!)
        assertEquals(current, restored)
        assertNull(restored.signature)
        assertEquals(signature, restored.walletSignature)
        assertFalse(requireNotNull(current).receiptSaveFailed)
        assertFalse(restored.canPersistOver(marker.copy(time = 124L)))
        assertFalse(restored.canPersistOver(restored))
        assertEquals(marker, restored.unsigned())
        var checks = 0
        suspend fun check(attempt: Attempt, reply: () -> JSONObject) {
            attempt.checkReceipt(reconcile = { candidate ->
                checks++
                val body = objectOf(*candidate.fields())
                assertEquals(3, body.length())
                assertEquals(signature, body.getString("signature"))
                assertEquals(42L, body.getLong("receiptSlot"))
                assertEquals(transaction, body.getString("transaction"))
                reply()
            }) { error("A changed message must never reach the generic receipt endpoint") }
        }
        for (result in listOf(
            objectOf("state" to "confirmed"),
            objectOf("state" to "confirmed", "signature" to checkedTxId(ByteArray(64) { 1 })),
            objectOf("state" to "failed", "signature" to "wrong"),
            objectOf("state" to "unmatched", "signature" to signature),
            objectOf("state" to true, "signature" to signature),
        )) {
            check(restored) { result }
            assertEquals(ReceiptState.Pending, restored.receipt)
            assertFalse(restored.canClear(marker.time))
        }
        check(restored) { throw IOException() }
        assertEquals(ReceiptState.Pending, restored.receipt)
        check(restored) { objectOf("state" to "confirmed", "signature" to signature) }
        assertEquals(ReceiptState.Confirmed, restored.receipt)
        check(restored) { error("Already settled") }
        val retry = Attempt.decode(restored.encode())
        assertEquals(ReceiptState.Pending, retry.receipt)
        check(retry) { objectOf("state" to "failed", "signature" to signature) }
        assertEquals(ReceiptState.Failed, retry.receipt)
        assertEquals(8, checks)
    }

    @Test fun onlyOriginalLegacyFieldsAllowSignatureOnlyLookups() = runBlocking {
        val signature = Base58.encode(proof)
        val wire = Base64.getEncoder().encodeToString(packet(0x73))
        for (marker in listOf(pending, pending.copy(market = true))) {
            val legacy = marker.copy(signature = signature)
            assertEquals(legacy, Attempt.decode(legacy.encode()))
            for (extra in listOf(
                objectOf("transaction" to wire, "receiptSlot" to 42),
                objectOf("transaction" to wire), objectOf("receiptSlot" to 42), objectOf("version" to 2),
            )) {
                val encoded = JSONObject(legacy.encode())
                extra.keys().forEach { encoded.put(it, extra.get(it)) }
                val restored = Attempt.decode(encoded.toString())
                assertEquals(marker, restored)
                assertFalse(restored.canPoll)
                assertFalse(restored.canClear(marker.time))
                restored.checkReceipt { error("Flattened candidate reached generic lookup") }
                assertEquals(ReceiptState.Pending, restored.receipt)
            }
        }
        val malformed = JSONObject(pending.copy(signature = signature).encode()).put("execution", "unknown")
        assertEquals(pending, Attempt.decode(malformed.toString()))
    }

    @Test fun incompleteOrAmbiguousCandidatesNeverUseTheLegacySignaturePath() = runBlocking {
        val marker = pending.copy(market = true)
        val signature = Base58.encode(proof)
        val transaction = Base64.getEncoder().encodeToString(packet(0x73))
        val invalidLegacy = Attempt.decode(JSONObject(marker.encode()).put("signature", "bad").toString())
        assertNull(invalidLegacy.walletSignature)
        assertFalse(invalidLegacy.canPoll)
        for (candidate in listOf(
            objectOf("signature" to signature, "transaction" to transaction, "receiptSlot" to 42),
            JSONObject.NULL, objectOf("signature" to signature, "transaction" to transaction),
            objectOf("signature" to signature, "transaction" to transaction, "receiptSlot" to "42"),
            objectOf("signature" to signature, "receiptSlot" to 42),
            objectOf("transaction" to transaction, "receiptSlot" to 42),
            objectOf("signature" to "bad", "transaction" to transaction, "receiptSlot" to 42),
        )) {
            val encoded = JSONObject(marker.encode()).put("candidate", candidate).put("signature", signature)
            val restored = Attempt.decode(encoded.toString())
            assertNull(restored.signature)
            assertFalse(restored.canPoll)
            restored.checkReceipt(reconcile = { throw AssertionError("Incomplete binding") }) { error("Unsafe fallback") }
            assertEquals(ReceiptState.Pending, restored.receipt)
        }
    }

    @Test fun malformedWalletResponsesPreserveTheUnsignedWarning() {
        val marker = pending.copy(market = true)
        for (invalid in listOf(ByteArray(63), ByteArray(64), ByteArray(65))) {
            assertThrows(IllegalArgumentException::class.java) {
                runBlocking {
                    dispatchOrder(marker, { persisted = it.encode(); true }, { current = it },
                        receipt(signer, packet(0x72))) { invalid }
                }
            }
            assertEquals(marker, current)
            assertEquals(marker, Attempt.decode(persisted!!))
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

    @Test fun failedReceiptSaveKeepsTheWalletResultVisibleAndTheUnsignedWarningOnDisk() = runBlocking {
        val marker = pending.copy(market = true)
        for (message in listOf(0x72, 0x73)) {
            var requests = 0
            var writes = 0
            dispatchOrder(marker, persist = {
                writes++
                if (writes == 1) persisted = it.encode()
                writes == 1
            }, update = { current = it }, marketReceipt = receipt(signer, packet(message.toByte()), 42L)) {
                requests++
                proof
            }
            val sent = requireNotNull(current)
            assertTrue(sent.receiptSaveFailed)
            assertEquals(Base58.encode(proof), sent.walletSignature)
            assertEquals(message == 0x73, sent.candidate != null)
            assertTrue(sent.canPoll)
            assertEquals(ReceiptState.Pending, sent.receipt)
            val restored = Attempt.decode(persisted!!)
            assertEquals(marker, restored)
            assertFalse(restored.canClear(marker.time))
            assertEquals(2, writes)
            assertEquals(1, requests)
        }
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
