package app.trigger.seeker

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ExitTest {
    private val trader = User("author", "Alice", "wallet")
    private val me = User("viewer", "Bob", "")
    private val alert = Alert("a", 900L, "Position closed", "SOL", positionId = "px-2", authorId = trader.id)
    private val p = Position("px-2", trader, "SOL", "Long", 100.0, 3.0, 110.0, 30.0, 100L, 800L, "phoenix",
        "Closed", "", emptyList())
    private val post = Post(Discussion("t", emptyList(), emptyList()), trader, "SOL", "Original thesis",
        200L, "Long", p.id)
    private val profile = Profile(trader, listOf(post), listOf(p), true, 1)

    @Test fun alertFieldsHaveNoSignalOrTicketFallback() {
        val alerts = JSONObject("""{"alerts":[
           {"id":"a","text":"close","symbol":"SOL","time":900,"authorId":"author","positionId":"px-2"},
           {"id":"a","text":"duplicate","symbol":"SOL","time":800},
           {"id":"b","text":"old","symbol":"SOL","time":700,"authorId":null}
        ]}""").alerts()
        assertEquals(2, alerts.size)
        assertTrue(alerts.first().validExit)
        assertEquals(p, alerts.first().closedPosition(profile))
        assertFalse(alerts.last().isExit)
        for (incomplete in listOf(alert.copy(authorId = ""), alert.copy(positionId = ""),
            alert.copy(authorId = "../x"), alert.copy(setupId = "SOL-breakout", signalId = "s"))) {
            assertFalse(incomplete.validExit)
            assertNull(incomplete.destination())
            assertNull(incomplete.closedPosition(profile))
        }
    }

    @Test fun exactAuthorAndClosedPositionAreRequired() {
        assertNull(alert.closedPosition(profile.copy(user = me)))
        for (other in listOf(p.copy(author = me), p.copy(id = "nearby"), p.copy(symbol = "BTC"),
            p.copy(closed = 0), p.copy(status = "Open"), p.copy(mode = "mystery"))) {
            assertNull(alert.closedPosition(profile.copy(positions = listOf(other))))
        }
        assertNull(alert.closedPosition(profile.copy(positions = listOf(p, p))))
        val paper = p.copy(mode = "paper")
        assertEquals(paper, alert.closedPosition(profile.copy(positions = listOf(paper))))
    }

    @Test fun picksFirstLinkedThesisOnly() {
        val posts = listOf(post.copy(created = 400L), post.copy(author = me, created = 101L),
            post.copy(symbol = "BTC", created = 102L), post.copy(positionId = "x", created = 103L))
        assertEquals(post, profile.copy(posts = posts + post).originalThesis(p))
        assertNull(profile.copy(posts = posts.drop(1)).originalThesis(p))
        assertNull(profile.copy(posts = listOf(post.copy(created = p.closed + 1))).originalThesis(p))
        assertNull(profile.copy(posts = listOf(post.copy(created = p.opened - 1))).originalThesis(p))
        assertEquals(post.copy(created = p.closed),
            profile.copy(posts = listOf(post.copy(created = p.closed))).originalThesis(p))
    }

    @Test fun previousRoomSnapshotCannotReopenClosedPositions() {
        val old = p.copy(status = "Open", closed = 0, verifiedAt = 12345L)
        val wrongAuthor = p.copy(author = me, closed = 900L)
        assertEquals(p, p.latestDetails(listOf(old), emptyList()))
        assertEquals(p, old.latestDetails(listOf(old, wrongAuthor), listOf(p)))
        assertEquals(p, post.linkedPosition(listOf(old, p, wrongAuthor)))
    }

    @Test fun phoenixSyncExpiresBeyondThreeMinutes() {
        val now = 1_000_000L
        assertTrue(p.copy(verifiedAt = now - 180_000L).recentSync(now))
        assertFalse(p.copy(verifiedAt = now - 180_001L).recentSync(now))
        assertFalse(p.copy(verifiedAt = now + 1).recentSync(now))
        assertFalse(p.copy(verifiedAt = 0).recentSync(now))
        assertFalse(p.copy(mode = "paper", verifiedAt = now).recentSync(now))
    }

    @Test fun stalePhoenixRemainsVisibleButCannotCountOrAttachAsConfirmedOpen() {
        val now = 1_000_000L
        val live = p.copy(status = "Open", closed = 0, verifiedAt = now)
        val delayed = live.copy(verifiedAt = now - 180_001L)
        val paper = live.copy(mode = "paper", verifiedAt = 0)
        assertTrue(delayed.open && delayed.delayed(now))
        assertFalse(p.delayed(now))
        assertFalse(paper.delayed(now))
        assertEquals(listOf(live, paper), listOf(live, delayed, paper, p).filter { it.confirmedOpen(now) })
    }

    @Test fun viewerPositionsAreAccountAndMarketSpecific() {
        val open = p.copy(id = "other", author = me, mode = "paper", status = "Open", closed = 0)
        val mine = profile.copy(user = me, positions = listOf(
            p, open, open.copy(symbol = "ETH"), open.copy(author = trader), open.copy(closed = 1),
            open.copy(author = me.copy(address = "different"))))
        assertEquals(listOf(open), mine.viewerPositions(me, "SOL"))
        assertTrue(mine.viewerPositions(trader, "SOL").isEmpty())
    }

    @Test fun liveChecksAreBoundedToOneHourAndNeverStackSlowRequests() {
        val start = 1234L
        assertEquals(20_000L, liveDelay(start, start, start))
        assertEquals(14_000L, liveDelay(start + 6_000, start, start))
        assertEquals(0L, liveDelay(start + 30_000, start, start))
        val last = start + 3_599_995L
        assertEquals(5L, liveDelay(last, start, last))
        assertEquals(0L, liveDelay(last + 6, start, last))
    }
}
