package app.trigger.seeker

import android.annotation.SuppressLint
import android.content.Context
import androidx.core.content.edit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.UUID

class ServerError(val code: Int, override val message: String) : IOException(message)

class Api(val origin: String, val token: String? = null) {
    suspend fun get(path: String) = request(path, null)
    suspend fun post(path: String, vararg fields: Pair<String, Any?>) = request(path, objectOf(*fields))
    suspend fun profile(id: String) = get("profile/" + segment(id)).profile()
    suspend fun alerts(since: Long = 0L) = get("alerts?since=$since").alerts()
    suspend fun opportunities() = get("opportunities").opportunities()

    suspend fun loginNonce(): String = try {
        checkedNonce(post("nonce", "brand" to SIGN_IN_BRAND).opt("nonce"))
    } catch (e: ServerError) {
        if (e.code != 401 && e.code != 404) throw e
        throw ServerError(e.code, "This server needs an update to support wallet sign-in.")
    }

    private suspend fun request(path: String, body: JSONObject?) = withContext(Dispatchers.IO) {
        if (origin.isBlank()) throw ServerError(0, "Enter the Pings server address to continue.")
        val signingIn = path == "login" || path == "nonce"
        val connection = URL("$origin/api/$path").openConnection() as HttpURLConnection
        try {
            connection.apply {
                connectTimeout = if (signingIn) 15_000 else 5_000
                readTimeout = if (signingIn) 20_000 else 12_000
                useCaches = false
                instanceFollowRedirects = false
                setRequestProperty("Accept", "application/json")
                if (signingIn) setRequestProperty("Connection", "close")
                token?.let { setRequestProperty("Authorization", "Bearer $it") }
                if (body != null) {
                    requestMethod = "POST"
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    val payload = body.toString().encodeToByteArray()
                    // A human wallet handoff can outlast the server's idle socket.
                    // Buffer these small authentication bodies and close each connection.
                    if (!signingIn) setFixedLengthStreamingMode(payload.size)
                    outputStream.use { it.write(payload) }
                }
            }
            val code = connection.responseCode
            if (code !in 200..299) {
                val detail = connection.errorStream?.bufferedReader()?.use { it.readText().take(2048) }
                val explanation = runCatching { JSONObject(detail.orEmpty()).optString("error") }.getOrNull()
                throw ServerError(code, explanation?.take(240)?.ifBlank { null } ?: "Server returned HTTP $code")
            }
            JSONObject(connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() })
        } finally {
            connection.disconnect()
        }
    }
}

fun segment(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")

// Account state is private to this install. Neither wallet authorizations nor private keys are persisted.
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("trigger", Context.MODE_PRIVATE)
    private val savedNews = context.getSharedPreferences("news_bookmarks", Context.MODE_PRIVATE)
    private val bookmarkKey get() = origin + "/" + (session?.user?.id ?: "anonymous")
    internal fun bookmarks() = decodeBookmarks(savedNews.getString(bookmarkKey, null) ?: "[]")
    internal fun saveBookmarks(items: List<Story>) {
        savedNews.edit { putString(bookmarkKey, items.encodeBookmarks()) }
    }
    private val submissions = context.getSharedPreferences("trade_status", Context.MODE_PRIVATE)
    val origin: String get() = prefs.getString("origin", null)?.let { normalizeOrigin(it, BuildConfig.DEBUG) }
        ?: BuildConfig.TRIGGER_ORIGIN.ifBlank { if (BuildConfig.DEBUG) LOCAL else "" }
    val session: Session? get() = prefs.getString("session", null)?.let {
        runCatching { JSONObject(it).session() }.getOrNull()
    }
    val notifications get() = prefs.getBoolean("notifications", false)
    val lockScreenSignals get() = prefs.getBoolean("show_signals", false)
    // Opaque local generation for pending intents. Never include a bearer, wallet or URL in an intent.
    val generation: String get() = synchronized(prefs) {
        prefs.getString("generation", null) ?: UUID.randomUUID().toString().also { id ->
            prefs.edit { putString("generation", id) }
        }
    }
    internal fun client() = synchronized(prefs) { Api(origin, session?.token) }
    internal fun matches(api: Api) = synchronized(prefs) { origin == api.origin && session?.token == api.token }
    val lastSeen get() = prefs.getLong("seen", 0)
    val lastNotified get() = prefs.getLong("notified", 0)

    internal fun lastAttempt(origin: String, user: User?): Attempt? {
        if (user?.wallet != true) return null
        val saved = submissions.getString(attemptKey(origin, user), null) ?: return null
        return Attempt.decode(saved)
    }

    // The KTX helper discards commit's result. Signing requires a durable warning first.
    @SuppressLint("UseKtx")
    private fun saveStatus(key: String, value: String?) = submissions.edit().putString(key, value).commit()

    internal suspend fun saveAttempt(key: String, attempt: Attempt): Boolean = withContext(Dispatchers.IO) {
        synchronized(submissions) {
            // A second Activity must never overwrite an outstanding attempt. A receipt
            // may upgrade only its own previously persisted unsigned marker.
            val current = submissions.getString(key, null)?.let { Attempt.decode(it) }
            attempt.canPersistOver(current) && saveStatus(key, attempt.encode())
        }
    }

    internal suspend fun clearAttempt(api: Api, user: User, expected: Attempt): Boolean = withContext(Dispatchers.IO) {
        synchronized(prefs) {
            if (!matches(api) || session?.user?.id != user.id || session?.user?.address != user.address)
                return@withContext false
            val key = attemptKey(api.origin, user)
            synchronized(submissions) {
                val current = submissions.getString(key, null)?.let { Attempt.decode(it) }
                expected.canClearSaved(current) && saveStatus(key, null)
            }
        }
    }

    internal fun fundsSession(api: Api, user: User?): FundsSession? {
        if (user?.wallet != true || api.token == null) return null
        val key = "phoenix-" + attemptKey(api.origin, user)
        val marker = submissions.getString(key, null)?.let { FundsAttempt.decode(it) }
        // The same wallet may be restored in a second activity. Only replace our
        // own durable marker, never a newer in-flight transaction.
        var saved = marker
        return FundsSession(user.address, marker, fetch = {
            require(matches(api))
            api.get("phoenix-account").also { require(matches(api)) }
        }, persist = { value ->
            withContext(Dispatchers.IO) {
                synchronized(submissions) {
                    val current = submissions.getString(key, null)?.let { FundsAttempt.decode(it) }
                    if (current != saved) false
                    else saveStatus(key, value?.encode()).also {
                        if (it) saved = value
                    }
                }
            }
        })
    }

    fun setSession(session: Session?, origin: String = this.origin) = synchronized(prefs) {
        val prior = this.session
        prefs.edit {
            if (prior?.user?.id != session?.user?.id || prior?.user?.address != session?.user?.address ||
                prior?.token != session?.token || origin != this@Store.origin) clear()
            putString("origin", origin)
            putString("session", session?.let { (token, user) ->
                objectOf("token" to token,
                    "user" to objectOf("id" to user.id, "name" to user.name, "address" to user.address)).toString()
            })
        }
    }

    fun setNotifications(enabled: Boolean) = prefs.edit {
        putBoolean("notifications", enabled)
        if (enabled) putLong("notified", System.currentTimeMillis())
        else remove("show_signals")
    }
    fun setLockScreenSignals(enabled: Boolean) = prefs.edit { putBoolean("show_signals", enabled && notifications) }
    fun markSeen(time: Long) = prefs.edit { putLong("seen", maxOf(lastSeen, time)) }
    fun markNotified(time: Long) = prefs.edit { putLong("notified", maxOf(lastNotified, time)) }

    // Only the last chart and quote are saved for an offline restart.
    fun saveChart(doc: JSONObject, range: String) = prefs.edit {
        val quote = objectOf(
            "market" to doc.getJSONObject("market"), "chart" to doc.getJSONArray("chart"),
            "strategies" to org.json.JSONArray(), "updated" to doc.getLong("updated"), "stale" to true,
        )
        putString("snapshot", quote.toString())
        putString("range", range)
    }
    fun lastChart(): Room? = runCatching { JSONObject(prefs.getString("snapshot", "").orEmpty()).room() }.getOrNull()
    val range get() = prefs.getString("range", "1D") ?: "1D"
}
