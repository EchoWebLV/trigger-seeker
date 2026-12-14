package app.trigger.seeker

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.SystemClock
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.IOException
import org.json.JSONException

internal const val LIVE_CHANNEL = "live-alerts"
private const val STOP = "app.trigger.seeker.STOP_LIVE"
internal const val LIVE_HOUR_MS = 60 * 60 * 1_000L
internal const val LIVE_INTERVAL_MS = 20_000L

internal fun liveDelay(now: Long, started: Long, lastCheck: Long): Long {
    val remaining = started + LIVE_HOUR_MS - now
    return minOf(remaining, lastCheck + LIVE_INTERVAL_MS - now).coerceAtLeast(0)
}

// Session state is deliberately process-local. Neither a reboot nor a killed
// service may resume an opt-in hour or transfer it to another account.
class LiveAlertsService : Service() {
    companion object {
        private val running = MutableStateFlow(false)
        val active = running.asStateFlow()

        fun start(context: Context, generation: String): Boolean {
            if (!context.canNotify() || !context.channelEnabled(LIVE_CHANNEL)) return false
            return try {
                context.startForegroundService(Intent(context, LiveAlertsService::class.java)
                    .putExtra("generation", generation)) != null
            } catch (_: IllegalStateException) {
                false // The activity left the foreground or the system denied more background time.
            } catch (_: SecurityException) {
                false
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val store = Store(this)
        val api = store.client()
        val generation = intent?.getStringExtra("generation")
        fun allowed() = generation == store.generation && api.token != null && store.matches(api) &&
            store.notifications && canNotify() && channelEnabled(LIVE_CHANNEL)

        if (intent?.action == STOP || generation == null || !allowed()) {
            finish()
            return START_NOT_STICKY
        }
        if (running.value) return START_NOT_STICKY
        val started = SystemClock.elapsedRealtime()
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(LIVE_CHANNEL, "Live alerts", NotificationManager.IMPORTANCE_LOW))
        val stop = PendingIntent.getService(this, 0,
            Intent(this, LiveAlertsService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val ongoing = NotificationCompat.Builder(this, LIVE_CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Trigger · Live alerts")
            .setContentText("Checking for updates every 20 seconds")
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .setContentIntent(alertIntent(generation))
            .setWhen(System.currentTimeMillis() + LIVE_HOUR_MS)
            .setUsesChronometer(true).setChronometerCountDown(true)
            .setOngoing(true).setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(R.drawable.ic_notification, "Stop", stop)
            .build()
        try {
            ServiceCompat.startForeground(this, 11, ongoing,
                if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0)
        } catch (_: RuntimeException) {
            Toast.makeText(this, "Android could not start live alerts.", Toast.LENGTH_SHORT).show()
            finish()
            return START_NOT_STICKY
        }
        running.value = true
        // Stop independently of a slow request. Recheck elapsed time after sleep
        // and after network I/O so an expired session can never deliver alerts.
        fun inTime() = SystemClock.elapsedRealtime() - started < LIVE_HOUR_MS
        scope.launch {
            delay(LIVE_HOUR_MS)
            finish()
        }
        scope.launch {
            while (isActive && inTime() && allowed()) {
                val lastCheck = SystemClock.elapsedRealtime()
                try {
                    val alerts = api.alerts(store.lastNotified)
                    if (isActive && inTime() && allowed()) notifyAlerts(api, alerts)
                } catch (e: ServerError) {
                    if (e.code == 401 || e.code == 403) break
                } catch (_: IOException) {
                    // Retry at the next interval. Scheduled alerts remain independent.
                } catch (_: JSONException) {
                    break
                }
                delay(liveDelay(SystemClock.elapsedRealtime(), started, lastCheck))
            }
            finish()
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) = finish()

    private fun finish() {
        scope.cancel()
        running.value = false
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        scope.cancel()
        running.value = false
        super.onDestroy()
    }
}
