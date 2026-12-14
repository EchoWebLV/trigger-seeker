package app.trigger.seeker

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProfileRoutingTest {
    private val author = User("author", "Alice", "")
    private val details = Page.Details(Position("p", author, "BTC", "Long", 100.0,
        1.0, 100.0, 0.0, 1, 0, "paper", "Open", "", emptyList()))
    private val thesis = Page.Thesis(Post(Discussion("t", emptyList(), emptyList()),
        author, "BTC", "Watching", 1, "Long", "p"))

    @Test fun ownOffMarketDetailsUseAuthorWithoutTraderPage() {
        assertEquals(author.id, Page.Home(Tab.Profile).profileToRefresh("SOL", author.id))
        assertEquals(author.id, details.profileToRefresh("SOL", author.id))
        assertEquals(author.id, thesis.profileToRefresh("SOL", author.id))
    }

    @Test fun otherUserDetailsRefreshTheirProfileOnlyWhenOutsideRoom() {
        assertEquals(author.id, Page.Trader(author).profileToRefresh("SOL", "viewer"))
        assertEquals(author.id, details.profileToRefresh("SOL", "viewer"))
        assertEquals(author.id, thesis.profileToRefresh("SOL", null))
        assertNull(details.profileToRefresh("BTC", "viewer"))
        assertNull(thesis.profileToRefresh("BTC", author.id))
        assertNull(Page.Home(Tab.Profile).profileToRefresh("SOL", null))
    }
}
