package org.hinoka.tpbus

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.AlarmManager
import android.app.ApplicationExitInfo
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.KeyguardManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.Icon
import androidx.annotation.RequiresApi
import android.location.Location
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.AtomicFile
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject
import java.io.File
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt

internal object RideMatcher {
    init { System.loadLibrary("tpbus_ride_matcher") }
    external fun create(coordinates: DoubleArray, vertices: IntArray, metres: DoubleArray, destination: Int, boarding: Int, stopSequence: Boolean): Long
    external fun markPassBy(handle: Long, stop: Int)
    /** The road shape is complete: the alert also follows the stops in order, for a position beside the road. */
    external fun useLegs(handle: Long)
    /** The road shape has gaps: the alert also follows the stops in order. */
    external fun useRoadGaps(handle: Long)
    external fun createProximity(lon: Double, lat: Double, fromLon: Double, fromLat: Double): Long
    /** How far out a location-only alert may go, in metres. */
    external fun warnWithin(handle: Long, metres: Double)
    external fun readyWithin(handle: Long, metres: Double)
    external fun ready(handle: Long): Boolean
    external fun destroy(handle: Long)
    external fun change(handle: Long, destination: Int, now: Double): Boolean
    external fun fix(handle: Long, lon: Double, lat: Double, accuracy: Double, at: Double, now: Double, speed: Double, heading: Double): DoubleArray
    /** When the alert goes out without another good fix, on the ride's clock; 0: it is not waiting for one. */
    external fun alertBy(handle: Long): Double
    /** Seconds to the stop for the rider to read, as of the latest fix; negative: not known. */
    external fun secondsLeft(handle: Long): Double
    /** That alert, in `fix`'s form, once its time has come; else no alert. */
    external fun silent(handle: Long, now: Double): DoubleArray
}

/** After the alert: whether the bus has carried the rider past the stop (native/ride-reminder/passed.h). */
internal object RidePassed {
    init { System.loadLibrary("tpbus_ride_matcher") }
    /** The rider has most likely got off: nothing more is to be said. */
    const val OFF = -2
    /** The route's stops in order, longitude then latitude, and which of them is the get-off stop; 0: it can never tell there. */
    external fun create(stops: DoubleArray, destination: Int): Long
    /** The next stop the bus comes to once it has passed the get-off stop (the number of stops: none left), else negative. */
    external fun fix(handle: Long, lon: Double, lat: Double, accuracy: Double, at: Double, speed: Double): Int
    external fun destroy(handle: Long)
}

/**
 * The ride's tracking card. Default importance without sound or vibration, not low: Android counts a low-importance notification as
 * "silent", and a Lock Screen that hides silent notifications (the default on some builds) would hide the card, which iOS always shows.
 * A new id, since a channel's importance cannot be raised once created; the earlier low-importance one is deleted.
 */
private const val TRACKING = "ride_reminder_progress"
private const val OLD_TRACKING = "ride_reminder_tracking"
/**
 * The get-off alert, and the notice of a ride that ended without it. A new id again: a channel's vibration is fixed when it is created,
 * and the earlier channel had the phone's one short buzz.
 */
private const val ALERT = "ride_reminder_get_off"
/**
 * The alert's own group. Android 16 puts an app's ungrouped notifications together once there are two, and mutes the one just posted: the
 * alert, with the ride's card up, came without a sound. One that names a group is left out of that until 3 s later.
 */
private const val ALERT_GROUP = "ride_reminder_alert"
/** The same for the early step. Not the alert's: it is another notice. */
private const val READY_GROUP = "ride_reminder_ready"
private const val OLD_ALERT = "ride_reminder_alert"
/** The early "get ready" step of a GPS alert: a channel of its own, as it vibrates once. */
private const val READY = "ride_reminder_get_ready"
private const val EXTRA_SESSION = "org.hinoka.tpbus.RIDE_SESSION"
private const val ACTION_STOP = "org.hinoka.tpbus.RIDE_STOP"
private const val ACTION_WATCH = "org.hinoka.tpbus.RIDE_WATCH"
private const val ACTION_SEEN = "org.hinoka.tpbus.RIDE_SEEN"
private const val ACTION_OPEN = "org.hinoka.tpbus.RIDE_OPEN"
private const val FOREGROUND_ID = 1421
private const val ALERT_ID = 1422
private const val READY_ID = 1423
/** The journey's brown (the iOS card's and the journey bar's): the stop line and its stops. The get-off stop is the end icon. */
private const val RIDE_COLOR = 0xFF9E5426.toInt()
/** Inside the bus and the get-off ring (the iOS card's light fill). */
private const val RIDE_FILL = 0xFFFFF2D9.toInt()
/** The bar's one dot, the stop where the get-off alert fires: amber, warmer than the ride's brown. */
private const val RIDE_ALERT = 0xFFF08000.toInt()
private fun trackColor(kind: RideTrack.Kind) = when (kind) {
    RideTrack.Kind.ROUTE -> RIDE_COLOR
    // The stop before the get-off stop, where the alert fires.
    RideTrack.Kind.ALERT -> RIDE_ALERT
    // The empty bar shown without fresh progress.
    RideTrack.Kind.GAP -> 0xFFE6DCD2.toInt()
}
private const val MAX_DURATION = 3 * 60 * 60 * 1000L

private fun json(source: JSONObject) = JSObject(source.toString())
private fun reason(code: String) = JSObject().put("reason", code)
private fun response(status: JSONObject) = JSObject().put("status", json(status))
private fun nowMs() = System.currentTimeMillis()

private fun JSONObject.exactInt(key: String): Int {
    val value = get(key) as? Number ?: throw IllegalArgumentException(key)
    val integer = value.toInt()
    require(value.toDouble() == integer.toDouble()) { key }
    return integer
}

private class Ride(val config: JSONObject, val status: JSONObject, var handle: Long = 0) {
    var startedAt = 0L
    /** The ride's trace on the device, when the rider asked for one (`config.trace`, debug builds). */
    var trace: RideTrace? = null
    /** The last fix's ride time, for the longest gap in `rideStats` (not kept across a restart: that first gap is not counted). */
    var lastFixAt: Long? = null
    /** Where the ride's bar begins: the boarding stop, or the earliest last-stop-passed (-1 before the first) trusted progress gave. */
    var origin: Int? = null
    /** The rider has left the boarding stop: the card never goes back to waiting for the bus. */
    var departed = false
    val id: String get() = config.getString("sessionId")
    val route: JSONObject get() = config.getJSONObject("route")
    val expires: Long get() = config.getLong("expiresAtMs")
    val active: Boolean get() = RideReminderPolicy.active(status.optString("state"))
    val zh: Boolean get() = config.optString("language") == "zh-Hant"
    /** Which stops the bus only drives past, as the page marked them (none from an older page). The route never changes in a session. */
    val passBy: List<Boolean> by lazy { route.getJSONArray("stops").let { stops -> List(stops.length()) { stops.getJSONObject(it).optBoolean("passBy") } } }
    /** Where the get-off stop is, as [longitude, latitude]. */
    fun destinationPoint(): DoubleArray? = runCatching {
        val vertex = if (route.optString("mode") == "proximity") 0
        else route.getJSONArray("stops").getJSONObject(status.getInt("destinationOccurrence")).getInt("vertex")
        route.getJSONArray("coordinates").getJSONArray(vertex).let { doubleArrayOf(it.getDouble(0), it.getDouble(1)) }
    }.getOrNull()
    /** The stops around the get-off stop, as the page sent them (`way`), with its place among them; null when it sent none. */
    fun way(): Pair<List<JSONObject>, Int>? = runCatching {
        val way = route.getJSONArray("way").let { stops -> List(stops.length()) { stops.getJSONObject(it) } }
        way to way.indexOfFirst { it.getInt("occurrence") == status.getInt("destinationOccurrence") }
    }.getOrNull()?.takeIf { it.second >= 0 }
    fun stopName(occurrence: Int) = route.getJSONArray("stops").getJSONObject(occurrence).getString("name")
    fun free() {
        if (handle != 0L) RideMatcher.destroy(handle)
        handle = 0L
    }

    companion object {
        fun parse(config: JSONObject): Ride? {
            val id = config.getString("sessionId")
            if (UUID.fromString(id).toString() != id.lowercase()) return null
            if (config.getString("language") !in setOf("en", "zh-Hant")) return null
            val now = nowMs()
            val expiry = config.getLong("expiresAtMs")
            if (expiry <= now || expiry > now + MAX_DURATION + 10_000) return null
            val route = config.getJSONObject("route")
            if (route.exactInt("version") != 1 || route.exactInt("direction") !in 0..1 ||
                route.getString("routeId").isBlank() || route.getString("routeName").isBlank() ||
                route.getString("directionName").isBlank()) return null
            val stops = route.getJSONArray("stops")
            val points = route.getJSONArray("coordinates")
            if (stops.length() !in 2..1000 || points.length() !in 1..50000) return null
            val destination = config.exactInt("destinationOccurrence")
            val boarding = if (config.has("boardingOccurrence")) config.exactInt("boardingOccurrence") else -1
            if (destination !in 1 until stops.length() || boarding < -1 || boarding >= destination) return null
            val stopSequence = route.optString("mode") == "stop-sequence"
            val roadGaps = route.optString("mode") == "road-gaps"
            val proximity = route.optString("mode") == "proximity"
            if (route.has("mode") && !stopSequence && !roadGaps && !proximity) return null
            val target = stops.getJSONObject(destination)
            if (target.exactInt("occurrence") != destination || target.getString("name").isBlank() || target.getString("stopId").isBlank()) return null
            val coordinates = DoubleArray(points.length() * 2)
            for (i in 0 until points.length()) {
                val point = points.getJSONArray(i)
                if (point.length() != 2) return null
                coordinates[i * 2] = point.getDouble(0)
                coordinates[i * 2 + 1] = point.getDouble(1)
            }
            val handle = if (proximity) {
                if (route.exactInt("proximityOccurrence") != destination || config.has("boardingOccurrence") || points.length() > 2) return null
                RideMatcher.createProximity(coordinates[0], coordinates[1], coordinates.getOrElse(2) { Double.NaN }, coordinates.getOrElse(3) { Double.NaN })
                    .also {
                        if (it == 0L) return@also
                        RideMatcher.warnWithin(it, route.optDouble("alertWithinM"))
                        RideMatcher.readyWithin(it, route.optDouble("getReadyWithinM"))
                    }
            } else {
                val vertices = IntArray(stops.length())
                val metres = DoubleArray(stops.length())
                for (i in 0 until stops.length()) {
                    val stop = stops.getJSONObject(i)
                    if (stop.exactInt("occurrence") != i || stop.getString("stopId").isBlank() || stop.getString("name").isBlank()) return null
                    vertices[i] = stop.exactInt("vertex")
                    metres[i] = stop.getDouble("distanceM")
                }
                RideMatcher.create(coordinates, vertices, metres, destination, boarding, stopSequence).also {
                    if (it != 0L) for (i in 0 until stops.length()) if (stops.getJSONObject(i).optBoolean("passBy")) RideMatcher.markPassBy(it, i)
                    if (it != 0L && roadGaps) RideMatcher.useRoadGaps(it)
                    else if (it != 0L && !stopSequence) RideMatcher.useLegs(it)
                }
            }
            if (handle == 0L) return null
            val status = JSONObject().put("sessionId", id).put("destinationRevision", 0)
                .put("routeId", route.getString("routeId")).put("direction", route.exactInt("direction"))
                .put("routeName", route.getString("routeName")).put("destinationOccurrence", destination)
                .put("destinationName", stops.getJSONObject(destination).getString("name")).put("expiresAtMs", expiry)
                .put("state", "acquiring").put("confidence", "low").put("notificationSubmission", "none")
            if (stopSequence || roadGaps || proximity) status.put("mode", route.getString("mode"))
            return Ride(config, status, handle)
        }
    }
}

/** All calls are on the main looper. The service owns the location client, which outlives the WebView. */
private object RideRuntime {
    val main = Handler(Looper.getMainLooper())
    lateinit var app: Context
    private lateinit var file: AtomicFile
    var current: Ride? = null
    var pending: Pair<Ride, PluginCall>? = null
    var service: RideReminderService? = null
    var listener: ((JSONObject) -> Unit)? = null
    var opened: String? = null
    var openedListener: ((String) -> Unit)? = null
    private var lastWrite = 0L

    /** `tell`: the system started this process because the ride's was gone, not the rider by opening the app. */
    fun init(context: Context, tell: Boolean = false) {
        if (::app.isInitialized) return
        app = context.applicationContext
        file = AtomicFile(File(app.noBackupFilesDir, "ride-reminder-v1.json"))
        current = runCatching {
            val saved = JSONObject(file.readFully().decodeToString())
            Ride(saved.getJSONObject("config"), saved.getJSONObject("status"))
        }.getOrNull()
        // A session from a process that ended (this runs at every launch).
        current?.takeIf { it.active }?.let { ride ->
            runCatching { notificationManager(app).cancel(FOREGROUND_ID) } // the ride's card, should it have outlived its process
            RideReminderPolicy.endingAtLaunch(
                ride.status.optString("state"), ride.status.optString("notificationSubmission"), ride.expires, nowMs(), tell && !stoppedByRider(),
            )
                ?.let { terminal(ride, it.state, it.reason, it.submission, it.announce) }
        }
    }

    private fun stoppedByRider(): Boolean {
        if (Build.VERSION.SDK_INT < 30) return false
        // Newest first; the WebView's own processes are listed too.
        val ends = runCatching { app.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(null, 0, 10) }.getOrNull()
        val end: ApplicationExitInfo = ends?.firstOrNull { it.processName == app.packageName } ?: return false
        return RideReminderPolicy.stoppedByRider(end.reason, end.description)
    }

    private fun watchIntent() = PendingIntent.getBroadcast(
        app, 0, Intent(app, RideWatch::class.java).setAction(ACTION_WATCH), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** Asks the system to start [RideWatch] in a while, whether or not this process still lives. Inexact, so it needs no permission. */
    private fun watch() {
        runCatching {
            app.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(
                AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + RideReminderPolicy.WATCH_EVERY_MS, watchIntent(),
            )
        }
    }

    private fun endWatch() { runCatching { app.getSystemService(AlarmManager::class.java).cancel(watchIntent()) } }

    /** Sets the next check while the ride is tracked. An active ride that nothing tracks is over. */
    fun checkWatch() {
        checkExpiry()
        val ride = current?.takeIf { it.active } ?: return
        if (service != null) watch() else terminal(ride, "failed", "session-interrupted")
    }

    fun persist(ride: Ride): Boolean {
        val data = JSONObject().put("config", ride.config).put("status", ride.status).toString().encodeToByteArray()
        val success = runCatching {
            val stream = file.startWrite()
            try {
                stream.write(data)
                file.finishWrite(stream)
            } catch (error: Exception) {
                file.failWrite(stream)
                throw error
            }
        }.isSuccess
        if (success) lastWrite = nowMs()
        return success
    }

    fun clearProgress(ride: Ride) {
        for (key in listOf("lastPassedOccurrence", "nextOccurrence", "remainingStops", "remainingDistanceM", "estimatedSeconds")) {
            ride.status.remove(key)
        }
    }

    /**
     * Ends the session. A ride that fails or passes its stop never ends silently (design review v2): with `announce`, a notification says
     * so when the app isn't in front (the journey bar shows it there), unless notifications are what failed.
     */
    fun terminal(ride: Ride, state: String, why: String? = null, submission: String? = null, announce: Boolean = true) {
        if (current !== ride) return
        ride.status.put("state", state).put("reason", why).put("confidence", "low").put("endedAtMs", nowMs())
        if (submission != null) ride.status.put("notificationSubmission", submission)
        ride.trace?.write(JSONObject().put("k", "end").put("at", nowMs()).put("state", state).put("reason", why ?: JSONObject.NULL)
            .put("submission", ride.status.optString("notificationSubmission")))
        ride.trace = null
        clearProgress(ride)
        ride.free()
        clearReady(ride)
        persist(ride)
        endWatch()
        service?.endTracking()
        listener?.invoke(ride.status)
        if (RideReminderPolicy.announcesEnd(state, why, announce, inForeground())) announceEnd(ride, state == "missed")
    }

    /** "Get ready" is over: the alert has come, or the ride has ended. */
    fun clearReady(ride: Ride) { runCatching { notificationManager(app).cancel(ride.id, READY_ID) } }

    internal fun inForeground(): Boolean {
        val info = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(info)
        return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }

    /** The notification for a ride that ended without its alert, in the alert's slot (a tap opens the journey as the alert does). */
    private fun announceEnd(ride: Ride, missed: Boolean) {
        if (!NotificationManagerCompat.from(app).areNotificationsEnabled()) return
        ensureChannels(app)
        val (title, body) = RideReminderPolicy.endText(
            missed, ride.zh, ride.status.optString("destinationName"),
            again = ride.status.optString("reason") == "session-interrupted" && ride.route.optString("mode") != "proximity",
        )
        val open = Intent(app, MainActivity::class.java).setAction(ACTION_OPEN)
            .setData(Uri.parse("tpbus-ride:/open/${ride.id}")).putExtra(EXTRA_SESSION, ride.id)
        val n = NotificationCompat.Builder(app, ALERT).setGroup(ALERT_GROUP).setSmallIcon(R.drawable.ic_ride_bus).setColor(RIDE_COLOR)
            .setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSubText(ride.route.optString("routeName")).setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(app, 0, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_SOUND).setVibrate(RideReminderPolicy.ALERT_VIBRATION).build() // before Android 8
        runCatching { notificationManager(app).notify(ride.id, ALERT_ID, n) }
    }

    /** The rider has seen the alert of ride `id` (its button, or swiped away): it goes, and does not come again. */
    fun seen(id: String?) {
        id ?: return
        runCatching { notificationManager(app).cancel(id, ALERT_ID) }
        service?.endRepeats(id)
    }

    fun checkExpiry() {
        current?.takeIf { RideReminderPolicy.expired(it.status.optString("state"), it.expires, nowMs()) }?.let { terminal(it, "expired") }
    }

    fun publish(ride: Ride, oldState: String) {
        if (RideReminderPolicy.persistAfterFix(ride.status.optString("state") != oldState, nowMs(), lastWrite)) persist(ride)
        listener?.invoke(ride.status)
    }

    fun noteIntent(intent: Intent?) {
        if (intent?.action == ACTION_OPEN) {
            service?.endRepeats()
            opened = intent.getStringExtra(EXTRA_SESSION)?.takeIf { it == current?.id }
            intent.removeExtra(EXTRA_SESSION)
            opened?.let { openedListener?.invoke(it) }
        }
    }
}

private fun notificationManager(context: Context) = context.getSystemService(NotificationManager::class.java)
private fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT >= 26) {
        val manager = notificationManager(context)
        manager.deleteNotificationChannel(OLD_TRACKING)
        // What the rider chose for the earlier alert channel (off, quieter, another sound, no vibration) goes for the new one too.
        val chosen = manager.getNotificationChannel(OLD_ALERT)
        manager.createNotificationChannels(listOf(
            NotificationChannel(TRACKING, context.getString(R.string.ride_tracking_channel), NotificationManager.IMPORTANCE_DEFAULT).apply {
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            },
        ))
        fun alerts(id: String, name: Int, vibration: LongArray, sound: Boolean) = manager.createNotificationChannel(NotificationChannel(
            id, context.getString(name), chosen?.importance ?: NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            vibrationPattern = vibration // also turns vibration on
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            if (chosen != null) {
                enableVibration(chosen.shouldVibrate())
                if (sound) setSound(chosen.sound, chosen.audioAttributes)
            }
        })
        for ((id, name, vibration) in listOf(
            Triple(ALERT, R.string.ride_alert_channel, RideReminderPolicy.ALERT_VIBRATION),
            Triple(READY, R.string.ride_ready_channel, RideReminderPolicy.READY_VIBRATION),
        )) {
            // Newer Android refuses a sound file this app may not read, such as one of the rider's own: then the phone's usual sound.
            runCatching { alerts(id, name, vibration, sound = true) }.onFailure { alerts(id, name, vibration, sound = false) }
        }
        manager.deleteNotificationChannel(OLD_ALERT)
    }
}

private fun readiness(context: Context): String? {
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
        return if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED)
            "permission-precise" else "permission-location"
    }
    val locations = context.getSystemService(LocationManager::class.java)
    if (!runCatching { locations.isProviderEnabled(LocationManager.GPS_PROVIDER) }.getOrDefault(false)) return "location-disabled"
    val manager = notificationManager(context)
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled() ||
        (Build.VERSION.SDK_INT >= 26 && listOf(ALERT, TRACKING).any {
            (manager.getNotificationChannel(it)?.importance ?: 0) == NotificationManager.IMPORTANCE_NONE
        })) {
        return "permission-notification"
    }
    return null
}

@CapacitorPlugin(
    name = "RideReminder",
    permissions = [
        Permission(alias = "preciseRideLocation", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION]),
        Permission(alias = "rideNotifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    ],
)
class RideReminderPlugin : Plugin() {
    private var startInProgress = false
    private val publish: (JSONObject) -> Unit = {
        if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) notifyListeners("statusChanged", json(it))
    }

    private val publishOpened: (String) -> Unit = { notifyListeners("sessionOpened", JSObject().put("sessionId", it)) }

    override fun load() {
        activity.runOnUiThread {
            RideRuntime.init(context)
            ensureChannels(context)
            RideRuntime.listener = publish
            RideRuntime.openedListener = publishOpened
            RideRuntime.noteIntent(activity.intent)
            LeaveNotice.clear(context) // a new page has no trip
        }
    }

    override fun handleOnNewIntent(intent: Intent) {
        if (intent.action == LeaveNotice.ACTION_OPEN) notifyListeners("leaveOpened", JSObject())
    }

    // Status changes while paused are not published (`publish`), and the WebView may see no visibility change on return: hand it the
    // current status, so a ride that ended in the background never still reads as running in the journey bar.
    override fun handleOnResume() {
        RideRuntime.init(context)
        // Not when the app only comes up behind the lock screen: nobody has seen the alert yet.
        if (!context.getSystemService(KeyguardManager::class.java).isKeyguardLocked) RideReminderService.noteTouch()
        RideRuntime.current?.let { notifyListeners("statusChanged", json(it.status)) }
    }

    override fun handleOnDestroy() {
        RideRuntime.main.post {
            if (RideRuntime.listener === publish) RideRuntime.listener = null
            if (RideRuntime.openedListener === publishOpened) RideRuntime.openedListener = null
        }
    }

    @PluginMethod
    fun getCapabilities(call: PluginCall) = call.resolve(JSObject().put("version", 1).put("backgroundTracking", true)
        .put("stopSequence", true).put("roadGaps", true).put("proximity", true).put("repeatedAlert", true).put("getReady", true).put("carriedPast", true))

    @PluginMethod
    fun getStatus(call: PluginCall) = ui {
        RideRuntime.checkExpiry()
        val ride = RideRuntime.current
        if (ride == null) call.resolve() else call.resolve(json(ride.status))
    }

    @PluginMethod
    fun getRouteSnapshot(call: PluginCall) = ui {
        val ride = RideRuntime.current?.takeIf { it.id == call.getString("sessionId") }
        if (ride == null) call.resolve() else call.resolve(json(ride.route))
    }

    @PluginMethod
    fun getOpenedSession(call: PluginCall) = ui {
        val id = RideRuntime.opened
        RideRuntime.opened = null
        if (id == null) call.resolve() else call.resolve(JSObject().put("sessionId", id))
    }

    @PluginMethod
    fun openSettings(call: PluginCall) = ui {
        val code = call.getString("reason")
        val intent = when {
            code == "location-disabled" -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            code == "permission-notification" && Build.VERSION.SDK_INT >= 26 ->
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
        }
        runCatching { activity.startActivity(intent) }.onSuccess { call.resolve() }.onFailure { call.reject("settings-unavailable") }
    }

    @PluginMethod
    fun stop(call: PluginCall) = ui {
        RideRuntime.checkExpiry()
        val ride = RideRuntime.current
        if (ride == null || RideReminderPolicy.stopConflicts(ride.id, ride.active, call.getString("sessionId"))) call.resolve(reason("session-conflict"))
        else {
            RideRuntime.terminal(ride, "cancelled")
            call.resolve(response(ride.status))
        }
    }

    /** The page closed an ended ride's card: its notification goes too. */
    @PluginMethod
    fun clearEnded(call: PluginCall) = ui {
        RideRuntime.current?.takeIf { !it.active && it.id == call.getString("sessionId") }
            // Not while the rider may still be carried past the stop: a page off the screen does not know whether they are awake.
            ?.takeIf { RideRuntime.inForeground() || !(it.status.has("carriedPastAtMs") || RideRuntime.service?.follows(it.id) == true) }
            ?.let { ride -> RideRuntime.seen(ride.id) }
        call.resolve()
    }

    /** "Leave now" for a started trip (LeaveNotice.kt); `set`: whether it will come. */
    @PluginMethod
    fun setLeaveNotice(call: PluginCall) = ui { LeaveNotice.set(context, call) }

    @PluginMethod
    fun clearLeaveNotice(call: PluginCall) = ui {
        LeaveNotice.clear(context)
        call.resolve()
    }

    /** The kept ride traces (RideTrace), newest first, offered to the system share sheet. */
    @PluginMethod
    fun shareTraces(call: PluginCall) = ui {
        RideTrace.flush()
        val files = RideTrace.files(context)
        if (files.isEmpty()) { call.resolve(JSObject().put("count", 0)); return@ui }
        runCatching {
            val uris = ArrayList(files.map { FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", it) })
            val send = Intent(Intent.ACTION_SEND_MULTIPLE).setType("application/json")
                .putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            send.clipData = android.content.ClipData.newRawUri("", uris[0]).also { clip -> uris.drop(1).forEach { clip.addItem(android.content.ClipData.Item(it)) } }
            activity.startActivity(Intent.createChooser(send, null))
        }.onSuccess { call.resolve(JSObject().put("count", files.size)) }.onFailure { call.reject("share-unavailable") }
    }

    @PluginMethod
    fun updateDestination(call: PluginCall) = ui {
        RideRuntime.checkExpiry()
        val ride = RideRuntime.current
        val occurrence = call.getInt("occurrence") ?: -1
        val rejection = RideReminderPolicy.destinationChangeRejection(
            ride?.id, ride?.active == true, ride?.status?.optInt("destinationRevision") ?: 0, call.getString("sessionId"),
            call.getInt("destinationRevision"), occurrence, ride?.route?.getJSONArray("stops")?.length() ?: 0,
        )
        if (ride == null || rejection != null) call.resolve(reason(rejection ?: "session-conflict"))
        else if (!RideMatcher.change(ride.handle, occurrence, (RideRuntime.service?.rideNowMs() ?: nowMs()).toDouble()).also { ok ->
                ride.trace?.write(JSONObject().put("k", "destination").put("at", nowMs()).put("occurrence", occurrence).put("ok", ok))
            }) call.resolve(reason("destination-passed"))
        else {
            ride.config.put("destinationOccurrence", occurrence)
            ride.status.put("destinationOccurrence", occurrence).put("destinationName", ride.stopName(occurrence))
                .put("destinationRevision", ride.status.optInt("destinationRevision") + 1)
                .put("state", "acquiring").put("confidence", "low").remove("reason")
            RideRuntime.clearProgress(ride)
            RideRuntime.service?.disarmSilentAlert() // it was to the old stop
            if (!RideRuntime.persist(ride)) RideRuntime.terminal(ride, "failed", "start-failed")
            else RideRuntime.service?.refreshTrackingNotice()
            RideRuntime.listener?.invoke(ride.status)
            call.resolve(response(ride.status))
        }
    }

    @PluginMethod
    fun start(call: PluginCall) = ui {
        RideRuntime.checkExpiry()
        if (startInProgress || RideRuntime.pending != null || conflicts(call)) {
            call.resolve(reason("session-conflict"))
        } else {
            startInProgress = true
            if (readiness(context) in setOf("permission-precise", "permission-location") &&
                getPermissionState("preciseRideLocation") != PermissionState.DENIED) {
                requestPermissionForAlias("preciseRideLocation", call, "rideLocationResult")
            } else requestNotifications(call)
        }
    }

    @PermissionCallback
    private fun rideLocationResult(call: PluginCall) = ui { requestNotifications(call) }

    @PermissionCallback
    private fun rideNotificationResult(call: PluginCall) = ui { startService(call) }

    private fun requestNotifications(call: PluginCall) {
        if (readiness(context) == "permission-notification" && Build.VERSION.SDK_INT >= 33 &&
            getPermissionState("rideNotifications") in setOf(PermissionState.PROMPT, PermissionState.PROMPT_WITH_RATIONALE)) {
            requestPermissionForAlias("rideNotifications", call, "rideNotificationResult")
        } else startService(call)
    }

    private fun conflicts(call: PluginCall): Boolean {
        val ride = RideRuntime.current
        return RideReminderPolicy.startConflicts(ride?.id, ride?.active == true, call.getString("replaceSessionId"), call.getString("sessionId"))
    }

    private fun startService(call: PluginCall, retries: Int = 12) {
        RideRuntime.checkExpiry()
        val failure = readiness(context)
        if (failure == null && !conflicts(call) && activity.lifecycle.currentState == Lifecycle.State.STARTED && retries > 0) {
            RideRuntime.main.postDelayed({ startService(call, retries - 1) }, 150)
            return
        }
        if (failure != null || conflicts(call) || !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            startInProgress = false
            call.resolve(reason(failure ?: if (conflicts(call)) "session-conflict" else "start-failed"))
            return
        }
        val ride = runCatching { Ride.parse(JSONObject(call.data.toString())) }.getOrNull()
        startInProgress = false
        if (ride == null) {
            call.resolve(reason("unsupported-snapshot"))
            return
        }
        val candidate = ride to call
        RideRuntime.pending = candidate
        val intent = Intent(context, RideReminderService::class.java).putExtra(EXTRA_SESSION, ride.id)
        val started = runCatching { ContextCompat.startForegroundService(context, intent) }.isSuccess
        if (!started) {
            RideRuntime.pending = null
            ride.free()
            call.resolve(reason("start-failed"))
            return
        }
        RideRuntime.main.postDelayed({
            if (RideRuntime.pending === candidate) {
                RideRuntime.pending = null
                ride.free()
                call.resolve(reason("start-failed"))
            }
        }, 10_000)
    }

    private fun ui(action: () -> Unit) = activity.runOnUiThread { RideRuntime.init(context); action() }
}

/**
 * The ride's watch: an alarm the system holds, so it comes even when the app's process has ended and the service was not started again
 * (START_STICKY is the quick way, but some phones leave it out). Starting this process then ends the ride and tells the rider. Neither
 * comes after a force stop, which also drops the app's alarms, or a restart of the phone.
 */
class RideWatch : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        RideRuntime.init(context, tell = true)
        RideRuntime.checkWatch()
    }
}

/** The alert's "Got it" button, and the alert swiped away: the rider is awake. */
class RideSeen : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        RideRuntime.init(context)
        RideRuntime.seen(intent.getStringExtra(EXTRA_SESSION))
    }
}

class RideReminderService : Service() {
    private val locations get() = LocationService.get(this)
    private val locationLease = Any()
    private var subscribed = false
    private var interval = 0L
    /** The ride's clock (RideReminderPolicy.rideClockBase), set by the first fixes of the tracking it serves. */
    private var clockBase: Long? = null

    /** "Now" on the ride's clock, for the matcher (the wall clock before the first fixes). */
    internal fun rideNowMs(): Long = clockBase?.let { it + SystemClock.elapsedRealtime() } ?: nowMs()
    private var foreground = false
    private var owner: String? = null
    private val expire = Runnable { RideRuntime.checkExpiry() }
    /** What the tracking notification shows now, so a fix that changes nothing on it does not post it again. */
    private var shown: RideCard? = null
    private val expireProgress = Runnable { showProgress() }
    private val silentAlert = Runnable { alertInSilence() }
    private val silentAlarm = AlarmManager.OnAlarmListener { alertInSilence() }
    /**
     * The stale timer is a Handler delay, which stops counting while the device sleeps. Waking the screen re-renders the card from the
     * wall clock, so a count from before a long sleep is never shown on the Lock Screen or the chip as fresh.
     */
    private val screenOn = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = showProgress()
    }

    /** An alert while it may still come again: the get-off alert, or the one that the stop is passed (`past`). */
    private class Repeat(val ride: Ride, val text: RideReminderPolicy.Text, val past: Boolean, val alert: () -> Notification) {
        val since = SystemClock.elapsedRealtime()
        var sent = 0
        val stop = if (past) null else ride.destinationPoint()
        /** The phone was locked when the alert first came. */
        var locked = false
        /** How near the stop the bus has come, in metres. */
        var nearest = Float.POSITIVE_INFINITY
    }
    private var repeat: Repeat? = null
    /** After the get-off alert, for a rider who has not answered it: whether the bus carries them past the stop. */
    private class Past(val ride: Ride, val stops: List<JSONObject>, val handle: Long) {
        val until = SystemClock.elapsedRealtime() + RideReminderPolicy.PAST_WATCH_MS
        /** The phone was locked when the alert came. */
        var locked = false
    }
    private var past: Past? = null
    private val endPast = Runnable { stopPast() }
    /** The same for a phone that sleeps, where a Handler's delay does not count on. */
    private val endPastAlarm = AlarmManager.OnAlarmListener { stopPast() }
    /** The location while either of these runs. The service stays in the foreground for that long, or Android would freeze the app. */
    private val repeatLease = Any()
    private val again = Runnable { alertAgain() }
    private val againAlarm = AlarmManager.OnAlarmListener { alertAgain() }
    private val unlocked = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = endRepeats()
    }

    override fun onCreate() {
        super.onCreate()
        // The process is new only when the system restarts the service after the ride's process ended (START_STICKY).
        RideRuntime.init(this, tell = true)
        RideRuntime.service = this
        ensureChannels(this)
        ContextCompat.registerReceiver(this, screenOn, IntentFilter(Intent.ACTION_SCREEN_ON), ContextCompat.RECEIVER_NOT_EXPORTED)
        // Exported: this one comes from System UI, which is an app of its own to Android. No other app may send it.
        ContextCompat.registerReceiver(this, unlocked, IntentFilter(Intent.ACTION_USER_PRESENT), ContextCompat.RECEIVER_EXPORTED)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val id = intent?.getStringExtra(EXTRA_SESSION)
        if (intent?.action == ACTION_STOP) {
            RideRuntime.current?.takeIf { it.active && it.id == id && owner == id }
                ?.let { RideRuntime.terminal(it, "cancelled") }
            if (!foreground) stopSelf(startId)
            return keep()
        }
        val pending = RideRuntime.pending?.takeIf { it.first.id == id }
        if (pending == null) {
            if (!foreground) stopSelf(startId)
            return keep()
        }
        RideRuntime.pending = null
        clearRepeats() // a new ride: the rider is awake
        val (candidate, call) = pending
        val previous = RideRuntime.current?.takeIf { it.active }
        val preflight = readiness(this)
        val replace = candidate.config.optString("replaceSessionId").ifEmpty { null }
        var failed = preflight ?: if (replace != previous?.id) "session-conflict" else null
        if (failed == null && !runCatching {
                // Keep the old subscription and its stop action until candidate setup and persistence succeed.
                promote(candidate)
                if (!subscribed) subscribe(2000)
            }.isSuccess) failed = "start-failed"
        if (failed == null && !RideRuntime.persist(candidate)) failed = "start-failed"
        if (failed != null) {
            candidate.free()
            if (previous == null) endTracking()
            else if (!runCatching { promote(previous) }.isSuccess) RideRuntime.terminal(previous, "failed", "start-failed")
            call.resolve(reason(failed))
            return keep()
        }
        previous?.free()
        // A new ride makes the last one's notification (its alert, or that it ended without one) out of date.
        RideRuntime.current?.let {
            runCatching { notificationManager(this).cancel(it.id, ALERT_ID) }
            RideRuntime.clearReady(it)
        }
        RideRuntime.current = candidate
        owner = candidate.id
        candidate.startedAt = nowMs()
        disarmSilentAlert() // the replaced ride's
        clockBase = null // a replacement ride takes the ride clock afresh, matching its startedAt
        if (candidate.config.optBoolean("trace")) candidate.trace = RideTrace.open(this, candidate.id)?.also {
            it.write(JSONObject().put("k", "start").put("v", 1).put("at", candidate.startedAt).put("platform", "android")
                .put("session", candidate.id).put("destination", candidate.config.optInt("destinationOccurrence", -1))
                .put("boarding", candidate.config.optInt("boardingOccurrence", -1)).put("expiresAtMs", candidate.expires)
                .put("route", candidate.route))
        }
        RideRuntime.main.removeCallbacks(expire)
        RideRuntime.main.postDelayed(expire, (candidate.expires - nowMs()).coerceAtLeast(0))
        RideRuntime.checkWatch()
        call.resolve(response(candidate.status))
        RideRuntime.listener?.invoke(candidate.status)
        return keep()
    }

    /**
     * While a ride is tracked, the system starts the service again if it ends the process. The new one cannot go on with the ride: Android
     * lets no service started from the background read the location. It tells the rider (`RideRuntime.init`) and stops.
     */
    private fun keep() = if (foreground) START_STICKY else START_NOT_STICKY

    private fun tap(ride: Ride): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).setAction(ACTION_OPEN)
            .setData(Uri.parse("tpbus-ride:/open/${ride.id}")).putExtra(EXTRA_SESSION, ride.id)
        return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun promote(ride: Ride) {
        val card = card(ride)
        ServiceCompat.startForeground(this, FOREGROUND_ID, trackingNotification(ride, card), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        foreground = true
        shown = card
        scheduleProgressExpiry(card)
    }

    /** The boarding stop while the rider has not left it: the matcher has not counted it passed. Null for a ride started on board. */
    /** Fresh, high-confidence progress: what may move the bar's start or end the boarding card. */
    private fun trusted(ride: Ride, now: Long): Boolean {
        val status = ride.status
        val fix = if (status.has("lastFixAtMs")) status.optLong("lastFixAtMs") else return false
        return status.optString("state") in setOf("tracking", "approaching") && status.optString("confidence") == "high" &&
            now - fix in -1000..RIDE_CARD_FRESH_MS
    }

    private fun boardingStop(ride: Ride): Int? =
        if (ride.config.has("boardingOccurrence")) stopNumber(ride.config.opt("boardingOccurrence")) else null

    /**
     * The boarding stop while the rider has not left it. The matcher counts a stop passed a few metres past its pole, which a rider
     * waiting down a long stop (or GPS drift) also is, so leaving takes trusted progress past the next stop, or 60 m beyond the
     * boarding stop's pole where the route has distances; once left, the card does not go back to waiting. Null for a ride started on board.
     */
    private fun boarding(ride: Ride, last: Int?, destination: Int?, now: Long): RideCard.Companion.Boarding? {
        val boarding = boardingStop(ride)
        if (ride.departed || boarding == null || destination == null || boarding >= destination) return null
        if (trusted(ride, now) && last != null && last >= boarding) {
            val stops = ride.route.getJSONArray("stops")
            fun at(i: Int) = stops.getJSONObject(i).optDouble("distanceM").takeIf { it.isFinite() }
            val from = at(boarding)
            val end = at(destination)
            val remaining = ride.status.optDouble("remainingDistanceM").takeIf { it.isFinite() }
            val beyond = if (from != null && end != null && remaining != null) end - remaining - from else null
            if (last > boarding || beyond == null || beyond > 60) {
                ride.departed = true
                return null
            }
        }
        return RideCard.Companion.Boarding(
            ride.stopName(boarding), destination - boarding - RideReminderPolicy.passBysBetween(ride.passBy, boarding, destination),
        )
    }

    /**
     * Stops from where the ride began to the get-off stop (RideTrack's whole-ride bar): from the boarding stop, or else from the
     * earliest stop trusted progress put the bus at, so one doubtful early match cannot fix the scale.
     */
    private fun rideStops(ride: Ride, destination: Int?, now: Long): Int? {
        destination ?: return null
        val boarding = boardingStop(ride)
        val remaining = stopNumber(ride.status.opt("remainingStops"))
        if (boarding != null && boarding < destination) ride.origin = boarding
        else if (remaining != null && trusted(ride, now)) ride.origin = minOf(ride.origin ?: Int.MAX_VALUE, destination - remaining)
        return ride.origin?.let { destination - it - RideReminderPolicy.passBysBetween(ride.passBy, it, destination) }?.takeIf { it >= 1 }
    }

    /** The ride's card from its status: counts and the line only while the latest fix is fresh (RideLiveUpdate.kt). */
    private fun card(ride: Ride, now: Long = nowMs()): RideCard {
        val status = ride.status
        val stops = ride.route.getJSONArray("stops")
        val destination = stopNumber(status.opt("destinationOccurrence"))
        val last = stopNumber(status.opt("lastPassedOccurrence"))
        // Stops the bus serves only: the matcher's rows include points on freeways it just drives past.
        val served = RideReminderPolicy.served(
            last, stopNumber(status.opt("nextOccurrence")), stopNumber(status.opt("remainingStops")), destination, ride.passBy,
        )
        val next = served.next
        val remainingDistance = status.optDouble("remainingDistanceM").takeIf { it.isFinite() }
        val fraction = if (ride.route.optString("mode") == "proximity") null else RideCard.busFraction(
            served.lastPassed, next, destination, remainingDistance,
            List(stops.length()) { stops.getJSONObject(it).optDouble("distanceM").takeIf { d -> d.isFinite() } },
        )
        return RideCard.make(
            destination = status.optString("destinationName"), state = status.optString("state"),
            nextStop = next?.takeIf { it != destination && it < stops.length() }?.let { ride.stopName(it) },
            remainingStops = served.remaining,
            estimatedSeconds = status.optDouble("estimatedSeconds").takeIf { it.isFinite() },
            highConfidence = status.optString("confidence") == "high",
            fixMs = if (status.has("lastFixAtMs")) status.optLong("lastFixAtMs") else null, expiresMs = ride.expires, nowMs = now,
            locationOnly = ride.route.optString("mode") == "proximity", passed = last != null, busFraction = fraction,
            boarding = boarding(ride, last, destination, now), rideStops = rideStops(ride, destination, now), remainingDistance = remainingDistance,
            countless = status.optString("mode") in setOf("stop-sequence", "road-gaps") && status.optString("reason") == "off-route",
        ).withoutExpiredProgress(now)
    }

    /**
     * The tracking notification: a progress-centric Live Update on Android 16 and later, which the system may promote to the status
     * bar chip and the top of the Lock Screen; an ongoing notification with a plain progress bar before that. Updates are silent. Public:
     * it holds only the route and stop names, and a Lock Screen that hides private content would otherwise show just the app name.
     */
    private fun trackingNotification(ride: Ride, card: RideCard): Notification {
        val stop = Intent(this, RideReminderService::class.java).setAction(ACTION_STOP)
            .setData(Uri.parse("tpbus-ride:/stop/${ride.id}")).putExtra(EXTRA_SESSION, ride.id)
        val action = PendingIntent.getService(this, 0, stop, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val copy = RideCardCopy(card, ride.zh)
        val route = ride.route.optString("routeName")
        val label = ride.route.optJSONArray("routeLabel")?.let { lines -> List(lines.length()) { lines.optString(it) } }
            ?.filter { it.isNotBlank() }?.takeIf { it.size in 1..2 } ?: listOf(route)
        val boarding = card.phase == RideCardPhase.BOARDING
        val end = if (ride.zh) "結束" else "End"
        val track = RideTrack.of(card)
        if (Build.VERSION.SDK_INT >= 36) {
            // Without the line (no fresh progress) the bus pill is not drawn, so the subtext names the route instead of the next stop.
            val builder = Notification.Builder(this, TRACKING).setSmallIcon(R.drawable.ic_ride_bus)
                .setContentTitle(copy.title).setContentText(copy.body)
                .setSubText(if (boarding) copy.boardingLine(route, ride.route.optString("directionName")) else copy.nextStop ?: route)
                .setVisibility(Notification.VISIBILITY_PUBLIC).setOngoing(true).setOnlyAlertOnce(true)
                .setContentIntent(tap(ride)).setColor(RIDE_COLOR).setCategory(Notification.CATEGORY_NAVIGATION)
                .addAction(Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_ride_bus), end, action).build())
                .setShortCriticalText(copy.chip)
            // Notification.EXTRA_REQUEST_PROMOTED_ONGOING, public from API 36.1; the system, the rider and the OEM decide on promotion.
            builder.extras.putBoolean("android.requestPromotedOngoing", true)
            val style = Notification.ProgressStyle()
            if (track != null) {
                style.setProgressSegments(track.segments.map { Notification.ProgressStyle.Segment(it.length).setColor(trackColor(it.kind)) })
                    .setProgressPoints(track.points.map { Notification.ProgressStyle.Point(it.position).setColor(trackColor(it.kind)) })
                    .setProgress(track.progress)
                    // Waiting at the stop: the rider, not yet a bus, at the start of the line.
                    .setProgressTrackerIcon(if (boarding) Icon.createWithResource(this, R.drawable.ic_ride_waiting) else busPill(label))
                    .setProgressEndIcon(Icon.createWithResource(this, R.drawable.ic_ride_get_off))
            } else {
                // No fresh position: an empty bar, never a guessed one.
                style.setProgressSegments(listOf(Notification.ProgressStyle.Segment(1).setColor(trackColor(RideTrack.Kind.GAP)))).setProgress(0)
            }
            return builder.setStyle(style).build()
        }
        val builder = NotificationCompat.Builder(this, TRACKING).setSmallIcon(R.drawable.ic_ride_bus)
            .setContentTitle(copy.title).setContentText(copy.body)
            .setSubText(if (boarding) copy.boardingLine(route, ride.route.optString("directionName")) else listOfNotNull(route, copy.nextStop).joinToString(" · "))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setColor(RIDE_COLOR).setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setOngoing(true).setOnlyAlertOnce(true).setPriority(NotificationCompat.PRIORITY_DEFAULT).setSilent(true).setContentIntent(tap(ride))
            .addAction(0, end, action)
        if (track != null) builder.setProgress(track.max, track.progress, false)
        return builder.build()
    }

    private var pill: Pair<List<String>, Icon>? = null

    /**
     * The bus carrying its route, as on the iOS card (BusPill in RideReminderWidget.swift): heavy type in a cream box with a brown
     * outline. One look on light and dark cards (it reads on both, like the cream get-off ring), so a theme switch mid-ride, which
     * re-inflates the card without a new post, cannot leave a stale colour. Drawn once per route.
     *
     * The system fits the tracker into 40 × 20 dp, so the box is drawn that size at most: one line in type up to 13 sp, or two lines (a
     * label from `rideRouteLabel`, short-name.ts, such as 市民小巴 / 12) as large as fit. A line still too wide ends in "…".
     */
    @RequiresApi(36)
    private fun busPill(label: List<String>): Icon {
        pill?.takeIf { it.first == label }?.let { return it.second }
        val dp = resources.displayMetrics.density
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.create(Typeface.DEFAULT, 900, false)
            color = 0xFF1C1B1F.toInt()
            textAlign = Paint.Align.CENTER
        }
        val stroke = 1.75f * dp
        val height = 20 * dp
        val maxWidth = 40 * dp
        val padX = (if (label.size == 1) 4.5f else 3f) * dp
        val padY = 1.5f * dp
        val room = maxWidth - 2 * padX - 2 * stroke
        val lineRoom = (height - 2 * padY - 2 * stroke) / label.size
        // Type as large as fits: a line's height (the em box, which holds a Chinese character) and the widest line's width.
        text.textSize = 100f
        val widest = label.maxOf { text.measureText(it) }
        val size = minOf(13 * dp, lineRoom / 1.04f, room * 100f / widest).coerceAtLeast(6 * dp)
        text.textSize = size
        val lines = label.map { line ->
            var shown = line
            while (shown.length > 1 && text.measureText(shown) > room) shown = shown.dropLast(if (shown.endsWith("…")) 2 else 1) + "…"
            shown
        }
        val width = max(30 * dp, lines.maxOf { text.measureText(it) } + 2 * padX + 2 * stroke).coerceAtMost(maxWidth)
        val bitmap = Bitmap.createBitmap(width.roundToInt(), height.roundToInt(), Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val box = RectF(stroke / 2, stroke / 2, bitmap.width - stroke / 2, bitmap.height - stroke / 2)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val corner = 5 * dp
        canvas.drawRoundRect(box, corner, corner, paint.apply { style = Paint.Style.FILL; color = RIDE_FILL })
        canvas.drawRoundRect(box, corner, corner, paint.apply { style = Paint.Style.STROKE; strokeWidth = stroke; color = RIDE_COLOR })
        val top = stroke + padY
        val each = (bitmap.height - 2 * top) / lines.size
        lines.forEachIndexed { i, line ->
            canvas.drawText(line, bitmap.width / 2f, top + each * (i + 0.5f) - (text.ascent() + text.descent()) / 2, text)
        }
        return Icon.createWithBitmap(bitmap).also { pill = label to it }
    }

    /** Re-posts the tracking notification when what it shows changed (not for every fix), and hides old progress when it goes stale. */
    private fun showProgress() {
        val ride = RideRuntime.current?.takeIf { it.active && it.id == owner && foreground } ?: return
        val card = card(ride)
        if (shown?.sameDisplay(card) != true) {
            runCatching { notificationManager(this).notify(FOREGROUND_ID, trackingNotification(ride, card)) }
            shown = card
        }
        scheduleProgressExpiry(card)
    }

    private fun scheduleProgressExpiry(card: RideCard) {
        RideRuntime.main.removeCallbacks(expireProgress)
        card.validUntilMs?.let { RideRuntime.main.postDelayed(expireProgress, (it - nowMs()).coerceAtLeast(0) + 50) }
    }

    private fun subscribe(ms: Long) {
        locations.listen(locationLease, LocationService.Client(ms, gpsOnly = true, fix = ::processFixes, unavailable = {
            RideRuntime.current?.takeIf { it.active && it.id == owner }
                ?.let { RideRuntime.terminal(it, "failed", "location-disabled") }
        }))
        subscribed = true
        interval = ms
    }

    internal fun refreshTrackingNotice() {
        RideRuntime.current?.takeIf { it.active && it.id == owner }?.let { ride ->
            if (!runCatching { promote(ride) }.isSuccess) RideRuntime.terminal(ride, "failed", "start-failed")
        }
    }

    private fun processFixes(fixes: List<Location>) {
        RideRuntime.checkExpiry()
        val ride = RideRuntime.current?.takeIf { it.active && it.id == owner } ?: return
        readiness(this)?.let { RideRuntime.terminal(ride, "failed", it); return }
        val base = clockBase ?: RideReminderPolicy.rideClockBase(nowMs(), SystemClock.elapsedRealtime()).also { clockBase = it }
        val now = base + SystemClock.elapsedRealtime()
        val matched = ArrayList<Pair<Long, DoubleArray>>()
        for (fix in fixes) {
            val time = RideReminderPolicy.fixRideMs(base, fix.elapsedRealtimeNanos) ?: continue
            if (time < ride.startedAt) continue
            val speed = if (fix.hasSpeed() && (Build.VERSION.SDK_INT < 26 || !fix.hasSpeedAccuracy() || fix.speedAccuracyMetersPerSecond <= 3))
                fix.speed.toDouble() else Double.NaN
            val bearing = if (fix.hasBearing() && (Build.VERSION.SDK_INT < 26 || !fix.hasBearingAccuracy() || fix.bearingAccuracyDegrees <= 45))
                fix.bearing.toDouble() else Double.NaN
            val result = RideMatcher.fix(ride.handle, fix.longitude, fix.latitude, fix.accuracy.toDouble(), time.toDouble(), now.toDouble(), speed, bearing)
            matched.add(time to result)
            val stats = ride.status.optJSONObject("rideStats")?.let { o -> o.keys().asSequence().associateWith { o.optDouble(it, 0.0) } } ?: emptyMap()
            val counted = RideReminderPolicy.countFix(stats, result[1].toInt(), ride.lastFixAt?.let { maxOf(0L, time - it) })
            ride.status.put("rideStats", JSONObject().apply { for ((key, value) in counted) put(key, value) })
            ride.lastFixAt = time
            ride.trace?.fix(time, now, fix, speed, bearing, result, !RideRuntime.inForeground())
        }
        // Several fixes can come at once; an alert raised by an earlier one is not lost to a later one that stopped moving.
        val (fixTime, r) = RideReminderPolicy.decisive(matched.map { it.second })?.let { matched[it] } ?: return
        val progress = when (val outcome = RideReminderPolicy.outcome(r)) {
            RideReminderPolicy.Outcome.Missed -> { RideRuntime.terminal(ride, "missed", "destination-passed"); return }
            is RideReminderPolicy.Outcome.Alert -> { alert(ride, r, outcome.next); return }
            is RideReminderPolicy.Outcome.Progress -> outcome
        }
        val old = ride.status.optString("state")
        val state = progress.state
        RideRuntime.clearProgress(ride)
        ride.status.put("state", state).put("reason", progress.reason).put("confidence", progress.confidence)
        // Published on the wall clock, which the card and the page compare it with; only the matcher uses the ride clock.
        ride.status.put("lastFixAtMs", fixTime + (nowMs() - rideNowMs()))
        for ((key, value) in progress.values) ride.status.put(key, value)
        // The rider reads the steady estimate; the one at the bus's present speed only sets the sampling below.
        val left = RideMatcher.secondsLeft(ride.handle)
        if (left >= 0) ride.status.put("estimatedSeconds", left) else ride.status.remove("estimatedSeconds")
        val wanted = RideReminderPolicy.samplingIntervalMs(state, r)
        if (wanted != interval) ride.trace?.write(JSONObject().put("k", "sampling").put("at", nowMs()).put("intervalMs", wanted))
        if (wanted != interval && !runCatching { subscribe(wanted) }.isSuccess) {
            RideRuntime.terminal(ride, "failed", "permission-location")
            return
        }
        val ready = RideMatcher.ready(ride.handle) && !ride.status.optBoolean("getReady")
        if (ready) ride.status.put("getReady", true) // saved below or not, it is given once: no ride goes on in a new process
        RideRuntime.publish(ride, old)
        showProgress()
        armSilentAlert(ride)
        if (ready) getReady(ride)
    }

    /** The early step of a GPS alert, about a minute out: once, and gone when the alert comes or the ride ends. */
    private fun getReady(ride: Ride) {
        val (title, body) = RideReminderPolicy.readyText(ride.zh, ride.status.optString("destinationName"))
        val n = NotificationCompat.Builder(this, READY).setGroup(READY_GROUP).setSmallIcon(R.drawable.ic_ride_bus).setColor(RIDE_COLOR)
            .setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSubText(ride.route.optString("routeName")).setContentIntent(tap(ride)).setAutoCancel(true).setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_SOUND).setVibrate(RideReminderPolicy.READY_VIBRATION) // before Android 8
            .setTimeoutAfter(RideReminderPolicy.READY_NOTICE_MS).build()
        val sent = runCatching { notificationManager(this).notify(ride.id, READY_ID, n) }.isSuccess
        ride.trace?.write(JSONObject().put("k", "ready").put("at", nowMs()).put("posted", sent))
    }

    /**
     * On a long last leg the alert waits until the stop is near, and GPS can be lost until past it. The matcher sets a time by which the
     * alert goes out without another good fix; each good fix moves it. A fix that is no good raises it by itself, this timer when none
     * comes at all: an alarm, which also wakes a sleeping device, and a Handler in case the system refuses or delays the alarm.
     */
    private fun armSilentAlert(ride: Ride) {
        disarmSilentAlert()
        val by = RideMatcher.alertBy(ride.handle)
        if (by <= 0) return
        val wait = (by.toLong() - rideNowMs()).coerceAtLeast(0) + 250
        RideRuntime.main.postDelayed(silentAlert, wait)
        // An exact alarm with a listener needs no permission.
        runCatching {
            getSystemService(AlarmManager::class.java)
                .setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + wait, "tpbus:ride-alert", silentAlarm, RideRuntime.main)
        }
    }

    internal fun disarmSilentAlert() {
        RideRuntime.main.removeCallbacks(silentAlert)
        runCatching { getSystemService(AlarmManager::class.java).cancel(silentAlarm) }
    }

    private fun alertInSilence() {
        RideRuntime.checkExpiry()
        val ride = RideRuntime.current?.takeIf { it.active && it.id == owner && it.handle != 0L } ?: return
        val r = RideMatcher.silent(ride.handle, rideNowMs().toDouble())
        if (r[2] > 0) alert(ride, r, next = false) else armSilentAlert(ride)
    }

    private fun alert(ride: Ride, r: DoubleArray, next: Boolean) {
        if (!RideReminderPolicy.mayAlert(ride.status.optString("notificationSubmission"))) return
        for ((key, value) in RideReminderPolicy.alertValues(r, stopNumber(ride.status.opt("destinationOccurrence")), ride.passBy)) ride.status.put(key, value)
        ride.status.put("notificationSubmission", "pending")
        if (!RideRuntime.persist(ride)) { RideRuntime.terminal(ride, "failed", "notification-failed", "failed"); return }
        val text = RideReminderPolicy.alertText(next, ride.route.optString("mode") == "proximity", ride.zh, ride.status.optString("destinationName"))
        val timeout = RideReminderPolicy.alertNoticeMs(ride.status.optDouble("alertDistanceM"), ride.status.optDouble("alertSeconds"))
        val repeat = strongAlert(ride, text, timeout)
        ride.status.put("alert", RideReminderPolicy.alertKind(next))
        val sent = post(repeat)
        ride.trace?.write(JSONObject().put("k", "alert").put("at", nowMs()).put("kind", RideReminderPolicy.alertKind(next))
            .put("via", "notification").put("posted", sent)
            .put("channelEnabled", NotificationManagerCompat.from(this).areNotificationsEnabled()))
        if (sent) {
            val sinceTouch = touchedAt?.let { SystemClock.elapsedRealtime() - it }
            if (foreground && RideReminderPolicy.repeats(RideRuntime.inForeground(), sinceTouch)) {
                watchPast(ride)
                repeatAlert(repeat)
            }
            RideRuntime.terminal(ride, "alerted", submission = "submitted")
        } else RideRuntime.terminal(ride, "failed", "notification-failed", "failed")
    }

    private fun strongAlert(ride: Ride, text: RideReminderPolicy.Text, timeout: Long, past: Boolean = false): Repeat {
        val (title, body) = text
        val seen = seenIntent(ride)
        val at = nowMs()
        return Repeat(ride, text, past) {
            NotificationCompat.Builder(this, ALERT).setGroup(ALERT_GROUP).setSmallIcon(R.drawable.ic_ride_bus).setColor(RIDE_COLOR)
                .setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setSubText(ride.route.optString("routeName")).setContentIntent(tap(ride)).setAutoCancel(true)
                .addAction(0, if (ride.zh) "知道了" else "Got it", seen).setDeleteIntent(seen).setWhen(at)
                // Public, as the service's card is: it names only the stop, and a rider who wakes must see why, and the button.
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_SOUND).setVibrate(RideReminderPolicy.ALERT_VIBRATION) // before Android 8
                .setCategory(if (doNotDisturb()) NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_ALARM)
                .setTimeoutAfter(timeout).build()
        }
    }

    /**
     * A rider who does not answer the alert may sleep on past the stop. Until they answer it, get off (as far as positions tell) or
     * PAST_WATCH_MS is over, the service follows the bus; once it is past the stop for sure, a second strong alert says so.
     */
    private fun watchPast(ride: Ride) {
        clearPast()
        val (stops, destination) = ride.way() ?: return
        val points = runCatching { stops.flatMap { listOf(it.getDouble("lon"), it.getDouble("lat")) }.toDoubleArray() }.getOrNull() ?: return
        val handle = RidePassed.create(points, destination).takeIf { it != 0L } ?: return
        past = Past(ride, stops, handle).also { it.locked = locked() }
        RideRuntime.main.postDelayed(endPast, RideReminderPolicy.PAST_WATCH_MS)
        runCatching {
            getSystemService(AlarmManager::class.java)
                .setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, past!!.until, "tpbus:ride-past", endPastAlarm, RideRuntime.main)
        }
    }

    private fun stopPast() {
        clearPast()
        settle()
    }

    private fun checkPast(fix: Location) {
        val past = past ?: return
        val left = past.until - SystemClock.elapsedRealtime()
        if (left <= 0) return stopPast()
        // Unlocked since the alert: the rider has seen it.
        if (past.locked && !locked()) return endRepeats()
        // No position any more (indoors, underground): off the bus, as far as can be told.
        RideRuntime.main.removeCallbacks(endPast)
        RideRuntime.main.postDelayed(endPast, minOf(left, RideReminderPolicy.PAST_QUIET_MS))
        val speed = if (fix.hasSpeed() && (Build.VERSION.SDK_INT < 26 || !fix.hasSpeedAccuracy() || fix.speedAccuracyMetersPerSecond <= 3))
            fix.speed.toDouble() else Double.NaN
        val next = RidePassed.fix(
            past.handle, fix.longitude, fix.latitude, if (fix.hasAccuracy()) fix.accuracy.toDouble() else Double.NaN,
            fix.elapsedRealtimeNanos / 1e6, speed,
        )
        if (next == RidePassed.OFF) stopPast()
        if (next < 0) return
        val ride = past.ride
        val stop = past.stops.drop(next).firstOrNull { it.optString("name").isNotEmpty() }
        val name = stop?.takeIf {
            val ahead = FloatArray(1)
            Location.distanceBetween(fix.latitude, fix.longitude, it.getDouble("lat"), it.getDouble("lon"), ahead)
            RideReminderPolicy.namesNext(ahead[0].toDouble())
        }?.optString("name")
        clearPast()
        val text = RideReminderPolicy.pastText(ride.zh, ride.status.optString("destinationName"), name, left = stop != null)
        val repeat = strongAlert(ride, text, RideReminderPolicy.PAST_NOTICE_MS, past = true)
        if (RideRuntime.current !== ride || !post(repeat)) return settle()
        ride.status.put("carriedPastAtMs", nowMs()).put("carriedPastLast", stop == null)
        RideRuntime.persist(ride)
        RideRuntime.listener?.invoke(ride.status)
        clearRepeat()
        repeatAlert(repeat)
    }

    /**
     * Posts the alert, for the first time or again: the same notification, which sounds and vibrates each time. Android 15 and later turn
     * an app's alerts down when they follow one another (the second to 30%, a third within 10 s off) unless they are alarms.
     */
    private fun post(repeat: Repeat) = runCatching { notificationManager(this).notify(repeat.ride.id, ALERT_ID, repeat.alert()) }.isSuccess
        .also { if (it) repeat.sent++ }

    /** Do Not Disturb is on, in any form. It lets alarms through as a rule, and the alert is not to break it. */
    private fun doNotDisturb() = notificationManager(this).currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL

    private fun seenIntent(ride: Ride) = PendingIntent.getBroadcast(
        this, 0, Intent(this, RideSeen::class.java).setAction(ACTION_SEEN).setData(Uri.parse("tpbus-ride:/seen/${ride.id}"))
            .putExtra(EXTRA_SESSION, ride.id),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /**
     * The alert comes again (RideReminderPolicy.ALERT_REPEATS_MS) until the rider has seen it (a touch on it or in the app, the phone
     * unlocked, the app opened) or the bus has passed the stop. The service's own card says the same meanwhile, without a sound.
     */
    private fun repeatAlert(repeat: Repeat) {
        this.repeat = repeat
        repeat.locked = locked()
        val ride = repeat.ride
        val seen = seenIntent(ride)
        val card = NotificationCompat.Builder(this, TRACKING).setSmallIcon(R.drawable.ic_ride_bus).setColor(RIDE_COLOR)
            .setContentTitle(repeat.text.title)
            .setContentText(if (repeat.past) repeat.text.body else ride.status.optString("destinationName")).setSubText(ride.route.optString("routeName"))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setOngoing(true).setOnlyAlertOnce(true).setSilent(true)
            // Answered like the alert: Android 14 and later let the rider swipe this card away too.
            .setContentIntent(tap(ride)).addAction(0, if (ride.zh) "知道了" else "Got it", seen).setDeleteIntent(seen).build()
        runCatching { notificationManager(this).notify(FOREGROUND_ID, card) }
        runCatching { locations.listen(repeatLease, LocationService.Client(1500, gpsOnly = true, fix = ::followAlert)) }
        scheduleRepeat(repeat)
    }

    private fun scheduleRepeat(repeat: Repeat) {
        val due = RideReminderPolicy.ALERT_REPEATS_MS.getOrNull(repeat.sent - 1) ?: return endRepeat()
        val at = repeat.since + due
        RideRuntime.main.removeCallbacks(again)
        RideRuntime.main.postDelayed(again, (at - SystemClock.elapsedRealtime()).coerceAtLeast(0))
        // As for the silent alert: the alarm wakes a sleeping device, and one with a listener needs no permission.
        runCatching {
            getSystemService(AlarmManager::class.java)
                .setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, "tpbus:ride-repeat", againAlarm, RideRuntime.main)
        }
    }

    private fun alertAgain() {
        val repeat = repeat ?: return
        // The alarm and the timer both come here: whichever is second finds the next time still ahead.
        val due = RideReminderPolicy.ALERT_REPEATS_MS.getOrNull(repeat.sent - 1) ?: return endRepeat()
        if (SystemClock.elapsedRealtime() < repeat.since + due) return
        // Unlocked since, should the system not have said so.
        if (repeat.locked && !locked()) return endRepeats()
        if (post(repeat)) scheduleRepeat(repeat) else endRepeat()
    }

    private fun followAlert(fixes: List<Location>) {
        checkPassed(fixes)
        fixes.forEach(::checkPast)
    }

    private fun locked() = getSystemService(KeyguardManager::class.java).isKeyguardLocked

    private fun checkPassed(fixes: List<Location>) {
        val repeat = repeat ?: return
        val stop = repeat.stop ?: return
        for (fix in fixes) {
            if (!fix.hasAccuracy() || fix.accuracy > RideReminderPolicy.PASSED_ACCURACY_M) continue
            val away = FloatArray(1).also { Location.distanceBetween(fix.latitude, fix.longitude, stop[1], stop[0], it) }[0]
            if (RideReminderPolicy.passedStop(repeat.nearest.toDouble(), away.toDouble())) return endRepeat()
            repeat.nearest = minOf(repeat.nearest, away)
        }
    }

    /** Whether the alert of ride `id` may still come again, or be followed by the one that the stop is passed. */
    internal fun follows(id: String) = repeat?.ride?.id == id || past?.ride?.id == id

    /** The rider has answered the alert (of ride `id`, when given): no more of it, nor one after it. The notification itself stays. */
    internal fun endRepeats(id: String? = null) {
        if ((repeat == null && past == null) || (id != null && !follows(id))) return
        clearRepeats()
        settle()
    }

    /** The alert has come for the last time. */
    private fun endRepeat() {
        clearRepeat()
        settle()
    }

    /** Done with the location, and with the service, once nothing follows the alert any more. */
    private fun settle() {
        if (repeat != null || past != null) return
        locations.release(repeatLease)
        if (owner == null) leave()
    }

    private fun clearRepeat() {
        repeat = null
        RideRuntime.main.removeCallbacks(again)
        runCatching { getSystemService(AlarmManager::class.java).cancel(againAlarm) }
    }

    private fun clearPast() {
        past?.let { RidePassed.destroy(it.handle) }
        past = null
        RideRuntime.main.removeCallbacks(endPast)
        runCatching { getSystemService(AlarmManager::class.java).cancel(endPastAlarm) }
    }

    private fun clearRepeats() {
        clearRepeat()
        clearPast()
        locations.release(repeatLease)
    }

    internal fun endTracking() {
        subscribed = false
        interval = 0
        clockBase = null
        owner = null
        disarmSilentAlert()
        RideRuntime.main.removeCallbacks(expire)
        RideRuntime.main.removeCallbacks(expireProgress)
        shown = null
        locations.release(locationLease)
        if (repeat == null && past == null) leave() // else once nothing follows the alert (`settle`)
    }

    private fun leave() {
        if (foreground) ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        foreground = false
        stopSelf()
    }

    override fun onDestroy() {
        RideRuntime.current?.takeIf { it.active && it.id == owner }?.let { RideRuntime.terminal(it, "failed", "session-interrupted") }
        if (RideRuntime.service === this) RideRuntime.service = null
        locations.release(locationLease)
        disarmSilentAlert()
        clearRepeats()
        RideRuntime.main.removeCallbacks(expire)
        RideRuntime.main.removeCallbacks(expireProgress)
        runCatching { unregisterReceiver(screenOn) }
        runCatching { unregisterReceiver(unlocked) }
        super.onDestroy()
    }

    companion object {
        @JvmStatic
        fun noteOpened(context: Context, intent: Intent?) {
            RideRuntime.init(context)
            RideRuntime.noteIntent(intent)
        }

        /** When the rider last touched or opened the app (elapsed realtime). */
        private var touchedAt: Long? = null

        /** The rider touched or opened the app. */
        @JvmStatic
        fun noteTouch() {
            touchedAt = SystemClock.elapsedRealtime()
            RideRuntime.service?.endRepeats()
        }
    }
}
