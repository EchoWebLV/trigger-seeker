package app.trigger.seeker

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.util.concurrent.TimeUnit

private const val CHANNEL = "setup-alerts"
internal const val OPEN_SHORTCUT = "app.trigger.seeker.OPEN_SHORTCUT"
internal const val OPEN_ALERT = "app.trigger.seeker.OPEN_ALERT"

internal fun Context.shortcut(
    generation: String, key: String, symbol: String?, target: SignalTarget?,
): PendingIntent {
    // Data keeps different notifications distinct. The activity ignores all inbound prices and amounts.
    val intent = Intent(this, MainActivity::class.java).setAction(OPEN_SHORTCUT)
        .setData(Uri.Builder().scheme("trigger").authority("open").appendPath(generation).appendPath(key).build())
        .putExtra("generation", generation).putExtra("symbol", symbol)
        .putExtra("setup", target?.setupId).putExtra("signal", target?.signalId)
    return PendingIntent.getActivity(this, 0, intent,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
}

internal fun Context.alertIntent(generation: String, alertId: String? = null): PendingIntent {
    // The exported activity re-resolves this opaque id against the signed-in inbox.
    // No names, position data, prices or trade destinations travel through this intent.
    val intent = Intent(this, MainActivity::class.java).setAction(OPEN_ALERT)
        .setData(Uri.Builder().scheme("trigger").authority("inbox").appendPath(generation)
            .appendPath(alertId.orEmpty()).build())
        .putExtra("generation", generation).putExtra("alertId", alertId)
    return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
}

internal fun Context.channelEnabled(name: String) =
    getSystemService(NotificationManager::class.java).getNotificationChannel(name)?.importance != NotificationManager.IMPORTANCE_NONE

fun Context.canNotify(): Boolean = (Build.VERSION.SDK_INT < 33 ||
    ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
    NotificationManagerCompat.from(this).areNotificationsEnabled() && channelEnabled(CHANNEL)

fun Context.scheduleAlerts(enable: Boolean) {
    val manager = WorkManager.getInstance(this)
    if (!enable) {
        stopService(Intent(this, LiveAlertsService::class.java))
        manager.cancelUniqueWork(CHANNEL)
        getSystemService(NotificationManager::class.java).cancelAll()
        return
    }
    val periodic = PeriodicWorkRequestBuilder<AlertWorker>(15, TimeUnit.MINUTES)
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .build()
    manager.enqueueUniquePeriodicWork(CHANNEL, ExistingPeriodicWorkPolicy.KEEP, periodic)
}

@Synchronized
fun Context.notifyAlerts(api: Api, alerts: List<Alert>) {
    val store = Store(this)
    if (!store.notifications || !store.matches(api) || !canNotify()) return
    val newer = alerts.filter { it.time > store.lastNotified }.sortedByDescending { it.time }
    if (newer.isEmpty()) return
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(NotificationChannel(CHANNEL, "Trigger alerts", NotificationManager.IMPORTANCE_DEFAULT))
    try {
        // Deliver distinct destinations for simultaneous setup alerts. The complete list stays in the inbox.
        newer.take(8).asReversed().forEach { alert ->
            val destination = alert.destination()
            val showSignal = store.lockScreenSignals && destination?.valid == true
            val target = alertIntent(store.generation, alert.id)
            val notification = NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Trigger / ${alert.symbol}")
                .setContentText(alert.text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(alert.text))
                .setVisibility(if (showSignal) NotificationCompat.VISIBILITY_PUBLIC else NotificationCompat.VISIBILITY_SECRET)
                .setContentIntent(target)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .build()
            manager.notify(alert.id, 10, notification)
        }
        store.markNotified(newer.first().time)
    } catch (_: SecurityException) {
        // Permission can be revoked while the background check runs.
    }
}

class AlertWorker(private val context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val store = Store(context)
        val api = store.client()
        if (api.token == null) return Result.success()
        if (!store.notifications || !context.canNotify() || LiveAlertsService.active.value) return Result.success()
        return try {
            val alerts = api.alerts(store.lastNotified)
            withContext(Dispatchers.Main.immediate) { context.notifyAlerts(api, alerts) }
            Result.success()
        } catch (e: ServerError) {
            if (e.code == 401) Result.success() else Result.retry()
        } catch (_: IOException) {
            Result.retry()
        } catch (_: org.json.JSONException) {
            Result.failure()
        }
    }
}
