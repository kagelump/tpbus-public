package org.hinoka.tpbus

import android.app.ActivityManager
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall

/**
 * "Leave now for the 02:51 1819": a started trip's notice, while the app is off the screen, that it is time to walk to the stop. The page
 * works out the times and the words, and sets it again whenever they change; nothing follows the rider's position meanwhile.
 *
 * From Android 12 on an app that is no alarm clock may set no exact alarm, and any other comes up to 10 minutes after its time. So it is asked
 * for 10 minutes early: before the time to go it says when to leave by, and is asked for again for the time itself; from then on it says to
 * leave now, and once that is no use, nothing.
 */
internal object LeaveNotice {
    private const val CHANNEL = "ride_reminder_leave"
    /** Its own: Android 16 mutes a new notification beside another of the app's where neither names a group (RideReminder.kt). */
    private const val GROUP = "ride_reminder_leave"
    private const val ID = 1424
    private const val WINDOW_MS = 10 * 60_000L
    /** With less than that to go: this near the time, as it may come some minutes late and must not miss the last use of it... */
    private const val NEAR_MS = 5 * 60_000L
    /** ...and not at once, for a rider who has just put the phone away. */
    private const val SOON_MS = 60_000L
    /** A tap on the notice, for the page to open the trip. */
    const val ACTION_OPEN = "org.hinoka.tpbus.LEAVE_OPEN"
    /** Both alarms may go off at once: the second within this is the same one. */
    private const val SAME_MS = 2_000L
    private var shownAt = Long.MIN_VALUE / 2
    private const val AT = "at"
    private const val UNTIL = "until"
    private const val GONE = "gone"
    private const val BY = "by"
    private val TIMES = listOf(AT, UNTIL, GONE, BY)
    private val WORDS = listOf("title", "early", "body")

    /** What to say at `now`, or null: nothing, as it comes too late. `at`: the time to go; `until`: the last moment it is of use. */
    fun choose(now: Long, at: Long, until: Long, early: String, title: String): String? = when {
        now >= until -> null
        now >= at -> title
        else -> early
    }

    /** The first moment it may come. */
    fun from(now: Long, at: Long): Long = if (now < at - WINDOW_MS) at - WINDOW_MS else maxOf(now + SOON_MS, at - NEAR_MS)

    /** A time from the page: JSON has it as a Long, which `PluginCall.getDouble` does not take. */
    fun time(value: Any?): Long? = (value as? Number)?.toLong()

    fun set(context: Context, call: PluginCall) {
        val times = TIMES.map { time(call.data.opt(it)) }
        val words = WORDS.map { call.getString(it) }
        if (times.any { it == null } || words.any { it.isNullOrBlank() }) return call.reject("invalid-notice")
        clear(context)
        val intent = intent(context)
        TIMES.zip(times).forEach { (key, value) -> intent.putExtra(key, value!!) }
        WORDS.zip(words).forEach { (key, value) -> intent.putExtra(key, value) }
        val now = System.currentTimeMillis()
        val at = intent.getLongExtra(AT, 0)
        val useful = now < intent.getLongExtra(UNTIL, 0) && allowed(context)
        resolve(call, useful && ask(context, intent, from(now, at)))
    }

    /** The alarm, from `from` on; at the time to go itself where an exact one may be set (before Android 12, or by leave of the system). */
    private fun ask(context: Context, intent: Intent, from: Long): Boolean = runCatching {
        val alarms = context.getSystemService(AlarmManager::class.java)
        if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) {
            val at = maxOf(intent.getLongExtra(AT, 0), System.currentTimeMillis() + SOON_MS)
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending(context, 0, intent))
        } else {
            alarms.setWindow(AlarmManager.RTC_WAKEUP, from, WINDOW_MS, pending(context, 0, intent))
            // A phone that has lain still for long holds that one back, but not this one.
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, from, pending(context, 1, intent))
        }
    }.isSuccess

    /** The app is on screen again, or the trip is past its walk: neither the notice to come nor one that is shown. */
    fun clear(context: Context) {
        cancelAlarms(context)
        runCatching { manager(context).cancel(ID) }
    }

    fun show(context: Context, intent: Intent) {
        val clock = SystemClock.elapsedRealtime()
        if (clock - shownAt < SAME_MS) return
        shownAt = clock
        cancelAlarms(context) // the other one
        val now = System.currentTimeMillis()
        val at = intent.getLongExtra(AT, 0)
        val (title, early, body) = WORDS.map { intent.getStringExtra(it) ?: return }
        val says = choose(now, at, intent.getLongExtra(UNTIL, 0), early, title) ?: return
        if (!allowed(context)) return
        val again = intent(context).putExtras(intent)
        if (inForeground()) {
            // The rider is looking at the app, which may be put away before the time.
            ask(context, again, from(now, at))
            return
        }
        if (now < at) ask(context, again, maxOf(at, now + SOON_MS))
        val open = Intent(context, MainActivity::class.java).setAction(ACTION_OPEN)
        val by = intent.getLongExtra(BY, 0)
        val n = NotificationCompat.Builder(context, CHANNEL).setGroup(GROUP).setSmallIcon(R.drawable.ic_ride_bus).setColor(0xFF9E5426.toInt())
            .setContentTitle(says).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body)).setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            .setCategory(NotificationCompat.CATEGORY_REMINDER).setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL) // before Android 8
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setTimeoutAfter(maxOf(60_000L, intent.getLongExtra(GONE, 0) - now))
            // Before the time: how long there is.
            .apply { if (now < at) setWhen(by).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true) }
            .build()
        runCatching { manager(context).notify(ID, n) }
    }

    private fun resolve(call: PluginCall, set: Boolean) = call.resolve(JSObject().put("set", set))

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    private fun allowed(context: Context): Boolean {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT < 26) return true
        manager(context).createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.ride_leave_channel), NotificationManager.IMPORTANCE_HIGH)
                .apply { enableVibration(true) },
        )
        return manager(context).getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    private fun inForeground(): Boolean {
        val info = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(info)
        return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }

    private fun intent(context: Context) = Intent(context, LeaveNoticeReceiver::class.java)

    private fun pending(context: Context, code: Int, intent: Intent) =
        PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun cancelAlarms(context: Context) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        for (code in 0..1) runCatching { alarms.cancel(pending(context, code, intent(context))) }
    }
}

/** The alarm's target. */
class LeaveNoticeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = LeaveNotice.show(context, intent)
}
