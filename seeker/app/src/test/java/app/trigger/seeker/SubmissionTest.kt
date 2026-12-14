package app.trigger.seeker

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
