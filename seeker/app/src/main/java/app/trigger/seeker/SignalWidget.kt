package app.trigger.seeker

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.widget.RemoteViews
import androidx.core.net.toUri
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

private const val REFRESH = "app.trigger.seeker.REFRESH_WIDGET"
private const val PERIODIC = "signal-widget"
private const val REQUEST = "refresh-signal-widget"

private fun Context.widgets() = AppWidgetManager.getInstance(this)
    .getAppWidgetIds(ComponentName(this, SignalWidget::class.java))

private fun Context.refreshWidget() {
    WorkManager.getInstance(this).enqueueUniqueWork(
        REQUEST, ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<WidgetWorker>().build(),
    )
}

internal fun Context.resetWidgets() {
    if (widgets().isEmpty()) return
    displayWidget(null, loading = true)
    refreshWidget()
}

class SignalWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val periodic = PeriodicWorkRequestBuilder<WidgetWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, periodic)
        context.resetWidgets()
    }

    override fun onDisabled(context: Context) {
        WorkManager.getInstance(context).apply {
            cancelUniqueWork(PERIODIC)
            cancelUniqueWork(REQUEST)
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == REFRESH) context.resetWidgets() else super.onReceive(context, intent)
    }
}

internal fun Context.displayWidget(data: Opportunities?, loading: Boolean = false) {
    val ids = widgets()
    if (ids.isEmpty()) return
    val current = data?.current(System.currentTimeMillis())?.firstOrNull()
    val setup = current?.setup
    val store = Store(this)
    val remote = RemoteViews(packageName, R.layout.signal_widget)
    val title = when {
        loading -> "Checking markets…"
        store.origin.isBlank() -> "Connect to Trigger"
        data == null -> "Scan unavailable"
        setup == null -> "No active setups"
        else -> "${current.symbol}   ${setup.name} · ${setup.side}"
    }
    val levels = when {
        setup != null && isTokenized(current.symbol) -> "Tokenized ref. ${exactUsd(setup.entry)}"
        setup != null -> "Entry ${exactUsd(setup.entry)}"
        loading -> "Looking for fresh signals"
        store.origin.isBlank() -> "Set your server in the app"
        data == null -> "Tap refresh to try again"
        else -> "${data.scanned} of ${data.total} markets scanned"
    }
    val details = if (setup != null) "TP ${exactUsd(setup.target)}   /   SL ${exactUsd(setup.stop)}"
        else "Browse Opportunities"
    val updated = if (data == null) "" else timeLabel(data.updated)
    remote.setTextViewText(R.id.widget_title, title)
    remote.setTextViewText(R.id.widget_levels, levels)
    remote.setTextViewText(R.id.widget_details, details)
    remote.setTextViewText(R.id.widget_updated, updated)
    remote.setTextColor(R.id.widget_title, when (setup?.side) {
        "Long" -> Color.rgb(55, 217, 150)
        "Short" -> Color.rgb(255, 102, 111)
        else -> Color.WHITE
    })
    val target = current?.destination()
    val open = shortcut(store.generation, "widget-${target?.signalId}", current?.symbol, target)
    remote.setOnClickPendingIntent(R.id.widget, open)
    remote.setOnClickPendingIntent(R.id.widget_source, PendingIntent.getActivity(this, 0,
        Intent(Intent.ACTION_VIEW, "https://www.coingecko.com/en/api".toUri()), PendingIntent.FLAG_IMMUTABLE))
    val intent = Intent(this, SignalWidget::class.java).setAction(REFRESH)
    remote.setOnClickPendingIntent(R.id.widget_refresh, PendingIntent.getBroadcast(
        this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    ))
    AppWidgetManager.getInstance(this).updateAppWidget(ids, remote)
}

class WidgetWorker(private val context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        if (context.widgets().isEmpty()) return Result.success()
        val store = Store(context)
        val api = store.client()
        val data = try {
            if (api.origin.isBlank()) null else api.opportunities()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        // Workers can finish after a sign-out or origin change. Only the current account may render.
        withContext(Dispatchers.Main.immediate) {
            if (store.matches(api)) context.displayWidget(data)
        }
        return Result.success()
    }
}
