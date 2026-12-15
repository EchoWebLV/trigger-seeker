package app.trigger.seeker

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL

internal val avatarPath = Regex("/api/callout-images/[0-9a-f]{64}")
private const val MAX_AVATAR_BYTES = 512 * 1024
private val avatarTypes = setOf("image/jpeg", "image/png", "image/webp", "image/gif")

// Use only the server's opaque image path. No wallet session, cookies from
// the WebView, external avatar hosts, redirects or on-disk cache.
internal fun fetchAvatar(origin: String, path: String): ByteArray? {
    if (!avatarPath.matches(path) || normalizeOrigin(origin, BuildConfig.DEBUG) != origin) return null
    val connection = URL(origin + path).openConnection() as HttpURLConnection
    try {
        connection.apply {
            requestMethod = "GET"
            connectTimeout = 3_000
            readTimeout = 5_000
            useCaches = false
            instanceFollowRedirects = false
            setRequestProperty("Accept", avatarTypes.joinToString())
        }
        if (connection.responseCode != 200 || connection.contentLengthLong > MAX_AVATAR_BYTES ||
            connection.contentType?.substringBefore(';')?.trim()?.lowercase() !in avatarTypes) return null
        val data = ByteArrayOutputStream()
        val chunk = ByteArray(8 * 1024)
        val start = System.nanoTime()
        connection.inputStream.use { input ->
            while (true) {
                val count = input.read(chunk)
                if (count < 0) break
                if (data.size() + count > MAX_AVATAR_BYTES || System.nanoTime() - start > 5_000_000_000L)
                    return null
                data.write(chunk, 0, count)
            }
        }
        return data.toByteArray().takeIf { it.isNotEmpty() }
    } finally {
        connection.disconnect()
    }
}

internal fun avatarSampleSize(width: Int, height: Int): Int? {
    if (width !in 1..2048 || height !in 1..2048) return null
    var sample = 1
    while (maxOf(width, height) > 128 * sample) sample *= 2
    return sample
}

private object Avatars {
    val cache = object : LruCache<String, Bitmap>(2 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount
    }
    private val slots = Semaphore(3)

    suspend fun load(origin: String, path: String): Bitmap? = slots.withPermit {
        withContext(Dispatchers.IO) {
            val key = origin + path
            cache.get(key)?.let { return@withContext it }
            val data = fetchAvatar(origin, path) ?: return@withContext null
            val info = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(data, 0, data.size, info)
            if (info.outMimeType !in avatarTypes) return@withContext null
            info.inSampleSize = avatarSampleSize(info.outWidth, info.outHeight) ?: return@withContext null
            info.inJustDecodeBounds = false
            BitmapFactory.decodeByteArray(data, 0, data.size, info)
                ?.takeIf { it.width <= 128 && it.height <= 128 }?.also { cache.put(key, it) }
        }
    }
}

internal fun authorInitials(author: String): String {
    val words = author.split(' ', '_', '-', '.').mapNotNull { word ->
        word.filter { it.isLetterOrDigit() }.takeIf { it.isNotEmpty() }
    }
    return when (words.size) {
        0 -> "?"
        1 -> words.first().take(2)
        else -> "${words.first().first()}${words.last().first()}"
    }.uppercase().take(2)
}

@Composable
internal fun CalloutAvatar(origin: String, post: Callout) {
    val path = post.avatar
    var photo by remember(origin, path) { mutableStateOf(path?.let { Avatars.cache.get(origin + it) }) }
    LaunchedEffect(origin, path) {
        if (path != null && photo == null) try {
            photo = Avatars.load(origin, path)
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            // A missing image leaves the author's initials in place.
        }
    }
    Box(Modifier.size(38.dp).clip(CircleShape).background(Line), contentAlignment = Alignment.Center) {
        val image = photo
        if (image != null) Image(image.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else Text(authorInitials(post.author), fontSize = 13.sp, fontWeight = Strong, maxLines = 1)
    }
}
