package app.trigger.seeker

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class CalloutAvatarTest {
    @Test fun avatarsHaveBoundedDimensionsAndReadableInitialsOnFailure() {
        assertEquals("AA", authorInitials("@alice_ardent"))
        assertEquals("SO", authorInitials("@sofia"))
        assertEquals("?", authorInitials("🐋"))
        assertNull(avatarSampleSize(-1, 100))
        assertNull(avatarSampleSize(100, 0))
        assertNull(avatarSampleSize(2049, 2048))
        assertNull(avatarSampleSize(128, Int.MAX_VALUE))
        assertEquals(1, avatarSampleSize(32, 128))
        assertEquals(2, avatarSampleSize(129, 128))
        assertEquals(16, avatarSampleSize(1025, 2048))
    }

    @Test fun avatarFetchIsAnonymousSameOriginOnlyAndRejectsRedirectsSvgAndChunkedOversize() {
        // The JVM test server listens over HTTP, permitted only in debug builds.
        assumeTrue(BuildConfig.DEBUG)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val origin = "http://127.0.0.1:${server.address.port}"
        val prefix = "/api/callout-images/"
        val valid = prefix + "a".repeat(64)
        val redirect = prefix + "b".repeat(64)
        val svg = prefix + "c".repeat(64)
        val chunked = prefix + "d".repeat(64)
        val reads = AtomicInteger()
        val sample = "public image".encodeToByteArray()
        server.createContext("/") { request ->
            reads.incrementAndGet()
            val path = request.requestURI.path
            request.responseHeaders.add("Content-Type", if (path == svg) "image/svg+xml" else "image/jpeg")
            if (request.requestMethod != "GET" || request.requestHeaders.containsKey("Authorization") ||
                request.requestHeaders.containsKey("Cookie")) request.sendResponseHeaders(401, -1)
            else if (path == redirect) {
                request.responseHeaders.add("Location", origin + valid)
                request.sendResponseHeaders(302, -1)
            } else {
                val data = if (path == chunked) ByteArray(512 * 1024 + 1) else sample
                request.sendResponseHeaders(200, if (path == chunked) 0 else data.size.toLong())
                request.responseBody.use { it.write(data) }
            }
            request.close()
        }
        server.start()
        try {
            assertNull(fetchAvatar(origin + "/path", valid))
            assertNull(fetchAvatar(origin, valid + "?auth=bogus"))
            assertNull(fetchAvatar(origin, origin + valid))
            assertEquals(0, reads.get())
            assertArrayEquals(sample, fetchAvatar(origin, valid))
            assertNull(fetchAvatar(origin, redirect))
            assertNull(fetchAvatar(origin, svg))
            assertNull(fetchAvatar(origin, chunked))
            assertEquals(4, reads.get())
        } finally {
            server.stop(0)
        }
    }
}
