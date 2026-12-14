package app.trigger.seeker

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SignalTest {
    private val clock = 4_000_000L
    private val setupJson = """{"id":"SOL-momentum","signalId":"one","name":"Momentum","side":"Long",
        "entry":100,"limit":99.95,"stop":99,"target":102,"reason":"Trend","ta":"Higher EMA",
        "status":"Triggered","started":3500000,"expires":4100000,
        "score":{"trades":8,"winRate":62.5,"mean":0.41,"drawdown":1.24},
        "indicators":{"rsi":58.4,"ema9":98.5,"ema21":97.8,"support":95.8,"resistance":101.9,
           "volumeRatio":null,"volatility":0.67},"conviction":{"phoenix":1,"paper":1}}"""
    private val room = JSONObject("""{
        "market":{"symbol":"SOL","name":"Solana","price":100,"change":1,"volume":100000,"updated":4000000},
        "chart":[[3800000,98],[4000000,100]],"updated":4000000,"stale":false,"strategies":[$setupJson],
        "history":[{"id":"old","setupId":"SOL-momentum","symbol":"SOL","name":"Momentum","side":"Long",
            "entry":99,"target":101,"stop":98,"started":1000,"expires":8800000,"ended":3000000,
            "exit":101.1,"status":"Target","ta":"Higher EMA"}]
    }""").room()
    private val setup = room.strategies.single()
    private val wallet = User("wallet", "Ada", "verified")
    private val position = Position("p", wallet, "SOL", "Long", 99.95, 2.0, 100.0, .1,
        3600000, 0, "phoenix", "Open", "", emptyList(), verifiedAt = clock)

    @Test fun roomReflectsHistoryScoreAndAbsentVolumeWithoutFabrication() {
        assertEquals(Score(8, 62.5, .41, 1.24), setup.score)
        assertEquals(Conviction(1, 1), setup.conviction)
        assertEquals(Indicators(58.4, 98.5, 97.8, null, .67, 95.8, 101.9), setup.indicators)
        assertEquals(101.1, room.history.single().exit!!, 0.0)
        val empty = JSONObject("""{"trades":[],"updated":4000000,
            "score":{"trades":0,"winRate":0,"mean":0,"drawdown":0}}""").replay()
        assertEquals(Score(0, null, null, null), empty.score)
    }

    @Test fun feedAndAlertsCanOnlyResolveTheExactCurrentSignal() {
        val feed = JSONObject("""{"items":[{"symbol":"SOL","price":100,"rank":1,"setup":$setupJson}],
            "updated":4000000,"scanned":12,"total":20}""").opportunities()
        assertEquals(12, feed.scanned)
        assertEquals(20, feed.total)
        val target = feed.current(clock).single().destination()
        assertEquals(setup, target.match(room, clock))
        val alerts = JSONObject("""{"alerts":[
          {"time":4,"id":"a","text":"Trigger","symbol":"SOL","setupId":"SOL-momentum","signalId":"one"},
          {"time":2,"id":"b","text":"Reply","symbol":"SOL"}]}""").alerts()
        assertEquals(target, alerts.first().destination())
        assertNull(alerts.last().destination())
        assertNull(target.match(room, setup.expires))
        assertNull(target.match(room, setup.started - 1))
        assertTrue(feed.current(setup.expires).isEmpty())
        assertNull(target.match(room.copy(stale = true), clock))
        assertNull(target.match(room.copy(strategies = listOf(setup.copy(status = "Watching"))), clock))
        assertNull(target.match(room.copy(strategies = listOf(setup.copy(signalId = "two"))), clock))
        assertNull(target.match(room.copy(strategies = listOf(setup, setup)), clock))
        assertNull(target.copy(symbol = "BTC").match(room, clock))
        assertNull(target.copy(setupId = "SOL-reversal").match(room, clock))
        assertNull(target.copy(signalId = "").match(room, clock))
    }

    @Test fun linkingRequiresAnOpenMatchingSharedPositionAndWallet() {
        val choices = room.copy(positions = listOf(
            position, position.copy(mode = "paper"), position.copy(side = "Short"),
            position.copy(signalId = "prior"), position.copy(symbol = "BTC"), position.copy(closed = 3830000),
            position.copy(opened = setup.started - 1), position.copy(author = wallet.copy(id = "other")),
            position.copy(author = wallet.copy(address = "other")),
        ))
        assertEquals(listOf(position), choices.linkable(setup, wallet, clock))
        assertTrue(choices.linkable(setup, wallet.copy(address = ""), clock).isEmpty())
        assertTrue(choices.linkable(setup, wallet, setup.expires).isEmpty())
        assertTrue(choices.linkable(setup.copy(signalId = "prior"), wallet, clock).isEmpty())
        assertTrue(choices.copy(stale = true).linkable(setup, wallet, clock).isEmpty())
    }

    @Test fun opportunityDetailsKeepTheSignalAndRefreshOnlyDiscussionAfterReplacement() {
        val selected = Page.Strategy(setup, pinSignal = true)
        val refreshed = setup.copy(entry = 100.1)
        assertEquals(refreshed, selected.displaySetup(room.copy(strategies = listOf(refreshed)), clock))
        val reply = Comment("reply", wallet, "Updated", clock)
        val thread = setup.discussion.copy(comments = listOf(reply))
        val replacement = setup.copy(signalId = "two", discussion = thread, entry = 100.4, target = 103.0)
        val next = room.copy(strategies = listOf(replacement), positions = listOf(position))
        val shown = selected.displaySetup(next, clock)
        assertEquals(setup.signalId, shown.signalId)
        assertEquals(setup.entry, shown.entry, 0.0)
        assertEquals(UNAVAILABLE_SIGNAL, shown.status)
        assertFalse(shown.tradable)
        assertNull(shown.conviction)
        assertEquals(thread, shown.discussion)
        assertTrue(next.linkable(shown, wallet, clock).isEmpty())
        assertFalse(selected.displaySetup(room.copy(stale = true), clock).tradable)
        assertFalse(selected.displaySetup(room, setup.expires).tradable)
        assertFalse(selected.displaySetup(room.copy(strategies = emptyList()), clock).tradable)
    }

    @Test fun ordinaryWatchlistDetailsContinueFollowingTheStrategyWhenItTriggersAgain() {
        val watching = setup.copy(signalId = "", status = "Watching", started = 0, expires = 0)
        val page = Page.Strategy(watching)
        val later = setup.copy(signalId = "two")
        val next = room.copy(strategies = listOf(later), positions = listOf(position))
        assertEquals(setup, page.displaySetup(room, clock))
        assertEquals(later, page.displaySetup(next, clock))
        assertEquals(listOf(position), next.linkable(page.displaySetup(next, clock), wallet, clock))
    }

    @Test fun displayedSignalCountsExpireOfflineAndNeverReuseAnUnrelatedRoom() {
        val linked = position.copy(signalId = setup.signalId, setupId = setup.discussion.id, verifiedAt = clock - 180_000)
        val paper = linked.copy(id = "paper", mode = "paper")
        val current = room.copy(positions = listOf(linked, paper, paper.copy(id = "duplicate")))
        assertEquals(Conviction(1, 1), setup.currentCounts(current, "SOL", clock, null))
        assertEquals(Conviction(0, 1), setup.currentCounts(current, "SOL", clock + 1, null))
        assertEquals(Conviction(0, 1), current.linked(setup, clock + 1).countTraders())
        assertNull(setup.currentCounts(current, "BTC", clock, null))
        assertNull(setup.currentCounts(null, "SOL", clock, clock - 180_001))
        assertEquals(setup.conviction, setup.currentCounts(null, "SOL", clock, clock - 15_000))
        assertNull(setup.currentCounts(current, "SOL", setup.expires, null))
    }

    @Test fun profileOpenCountsMatchFreshRowsWithoutChangingClosedOutcomes() {
        val stats = RecordStats(2, 1, 50.0, 10.0, 1)
        val record = Reputation(stats, stats, 3, 5)
        val profile = Profile(wallet, emptyList(), listOf(position, position.copy(mode = "paper", id = "paper")),
            true, 1, record)
        assertEquals(record, profile.currentReputation(clock))
        val after = profile.currentReputation(clock + 180_001)
        assertEquals(stats.copy(open = 0), after?.phoenix)
        assertEquals(stats, after?.paper)
        assertEquals(3, after?.completedTheses)
        assertNull(after?.openTheses)
    }

    @Test fun traderListDeduplicatesWithinModeAndIgnoresUnverifiedOrOldLinks() {
        val linked = position.copy(signalId = setup.signalId, setupId = setup.discussion.id)
        val paper = linked.copy(id = "paper", mode = "paper")
        val room = room.copy(positions = listOf(linked, paper, paper.copy(id = "paper-2"),
            linked.copy(author = wallet.copy(id = "old"), signalId = "prior"),
            linked.copy(author = wallet.copy(id = "expired"), verifiedAt = clock - 181000),
            linked.copy(author = wallet.copy(id = "closed"), closed = 3800000)))
        assertEquals(listOf(linked, paper), room.linked(setup, clock))
        assertTrue(room.linked(setup.copy(signalId = ""), clock).isEmpty())
    }

    @Test fun sharedRecordSeparatesPaperAndLiveAndPreservesThesisOutcome() {
        val user = """{"id":"wallet","name":"Ada","address":"verified"}"""
        val profile = JSONObject("""{"user":$user,"reputation":{
            "phoenix":{"closed":0,"wins":0,"open":1,"netPnl":0,"winRate":0},
            "paper":{"closed":1,"wins":1,"open":0,"netPnl":6.2,"winRate":100},
            "completedTheses":1,"openTheses":0},
            "posts":[{"id":"post","author":$user,"symbol":"SOL","side":"Long","text":"Plan",
                "created":3600100,"positionId":"paper"}],
            "positions":[{"id":"paper","author":$user,"symbol":"SOL","side":"Long","entry":100,
                "size":2,"mark":103.1,"pnl":6.2,"opened":3600000,"closed":3800000,"mode":"paper",
                "status":"Closed","custom":true,"closeReason":"Target","signalId":"one"}]}""").profile()
        assertEquals(RecordStats(0, 0, 0.0, 0.0, 1), profile.reputation?.phoenix)
        assertEquals(RecordStats(1, 1, 100.0, 6.2, 0), profile.reputation?.paper)
        assertEquals(1, profile.reputation?.completedTheses)
        val post = profile.posts.single()
        val trade = requireNotNull(post.linkedPosition(profile.positions))
        assertEquals("Target", trade.closeReason)
        assertTrue(trade.custom && !trade.open)
        assertNull(post.copy(author = wallet.copy(id = "other")).linkedPosition(profile.positions))
    }
}
