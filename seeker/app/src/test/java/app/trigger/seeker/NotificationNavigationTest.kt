package app.trigger.seeker

import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

class NotificationNavigationTest {
    private val first = Alert("a", 1, "Closed", "SOL", positionId = "one", authorId = "alice")
    private val second = first.copy(id = "b", positionId = "two")

    @Test fun latestTapWinsRegardlessOfResponseOrder() = runBlocking {
        for (reversed in listOf(false, true)) {
            val requests = mutableListOf<Continuation<List<Alert>>>()
            val opened = mutableListOf<Alert?>()
            val nav = NotificationNavigation(this)
            // suspendCoroutine models a network call that finishes even after cancellation.
            for (alert in listOf(first, second)) {
                nav.resolve(alert.id, { suspendCoroutine<List<Alert>> { requests.add(it) } }) { opened.add(it) }
                yield()
            }
            assertEquals(2, requests.size)
            for (request in if (reversed) requests.reversed() else requests) {
                request.resume(listOf(first, second))
                yield()
            }
            assertEquals(listOf(second), opened)
        }
    }

    @Test fun leavingInboxOrOpeningGenericNotificationCancelsPendingNavigation() = runBlocking {
        for (inbox in listOf(true, false)) {
            val nav = NotificationNavigation(this)
            lateinit var request: Continuation<List<Alert>>
            val opened = mutableListOf<Alert?>()
            nav.resolve(first.id, { suspendCoroutine<List<Alert>> { request = it } }) { opened.add(it) }
            yield()
            if (inbox) nav.resolve(null, { error("Unexpected fetch") }) { opened.add(it) } else nav.cancel()
            request.resume(listOf(first))
            yield()
            assertTrue(opened.isEmpty())
        }
    }
}
