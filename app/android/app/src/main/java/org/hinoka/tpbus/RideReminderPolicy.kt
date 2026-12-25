package org.hinoka.tpbus

/**
 * The get-off reminder's decisions on Android, as pure functions: which requests conflict with the session on hand, what a matcher
 * result does to the status, how often location is sampled, when the alert goes out and what it says, how a session ends, and what a
 * relaunch does with a saved one. RideReminder.kt applies them; RideReminderPolicyTest.kt tests them on the JVM. The iOS counterpart is
 * RideReminderPolicy.swift, whose cases the tests mirror where the platforms agree.
 */
internal object RideReminderPolicy {
    /** States in which the session is still tracking toward the alert. */
    val activeStates = setOf("acquiring", "tracking", "approaching", "uncertain")

    /** While tracking, the session is saved on a state change and otherwise at most this often. */
    const val PERSIST_EVERY_MS = 10_000L

    fun active(state: String?) = state in activeStates

    // Requests

    /**
     * A start conflicts unless it names the active session it replaces (or none when nothing is active) and is not the session on hand
     * again. Unlike iOS, an alert on its way to the system is not checked: Android posts it synchronously, so none is ever pending here.
     */
    fun startConflicts(currentId: String?, currentActive: Boolean, replaceSessionId: String?, sessionId: String?): Boolean {
        val active = if (currentActive) currentId else null
        return active != replaceSessionId || currentId == sessionId
    }

    /** A stop (cancel) applies only to the active session it names. */
    fun stopConflicts(currentId: String?, currentActive: Boolean, sessionId: String?) = currentId == null || currentId != sessionId || !currentActive

    /**
     * Why a destination change is refused, or null when it may go to the matcher. It must name the active session at its current revision,
     * and an occurrence after the first stop.
     */
    fun destinationChangeRejection(
        currentId: String?, currentActive: Boolean, revision: Int, sessionId: String?, requestedRevision: Int?, occurrence: Int?, stopCount: Int,
    ): String? {
        if (currentId == null || !currentActive || currentId != sessionId || revision != requestedRevision) return "session-conflict"
        if ((occurrence ?: -1) !in 1 until stopCount) return "invalid-destination"
        return null
    }

    // Fixes

    /** A matcher result (`RideMatchResult`, native/ride-reminder/matcher.h, as android.c packs it) the matcher set aside as stale. */
    fun setAside(result: DoubleArray) = result[1].toInt() == 1

    /**
     * Which of one delivery's results decides it (the system can hand over several fixes at once), or null when none counts: the latest
     * one, unless an earlier fix raised the alert and the latest is still a confident match on the route that merely stopped moving
     * ([keepsAlert]). A latest fix off the route, ambiguous or uncertain takes the alert back, as a single fix would.
     */
    fun decisive(results: List<DoubleArray>): Int? {
        val last = results.indices.lastOrNull { !setAside(results[it]) } ?: return null
        // Back through the unbroken run of fixes that leave an alert standing; any other fix took it back.
        for (i in last downTo 0) {
            if (setAside(results[i])) continue
            if (results[i][2].toInt() > 0) return i
            if (!keepsAlert(results[i])) return last
        }
        return last
    }

    /** A later fix that leaves an earlier alert standing: tracking or approaching, with nothing wrong with the fix. */
    fun keepsAlert(r: DoubleArray) = (r[0].toInt() == 2 || r[0].toInt() == 3) && r[1].toInt() == 0

    /**
     * The ride's clock for the matcher: the monotonic clock (ms since boot) shifted once, when tracking begins, onto the wall clock. A
     * fix's own `Location.time` is the satellites' UTC for GPS, so on a phone whose clock ran even a second slow every fix looked like it
     * came from the future and was set aside as stale (a clock 15 s fast made every fix too old): the reminder never tracked. Fix times
     * and "now" both come from this clock, so neither a skewed clock nor a clock step during the ride (a network time sync) reorders them.
     */
    fun rideClockBase(wallMs: Long, elapsedMs: Long) = wallMs - elapsedMs

    /** A fix's time on the ride's clock, or null without a monotonic stamp (the fix is dropped rather than mixing clocks). */
    fun fixRideMs(base: Long, fixElapsedNanos: Long): Long? = if (fixElapsedNanos > 0) base + fixElapsedNanos / 1_000_000 else null

    sealed class Outcome {
        /** The bus passed the destination before an alert. */
        object Missed : Outcome()
        /** Raise the alert: get off at the next stop, or (not `next`) the stop may be approaching. */
        data class Alert(val next: Boolean) : Outcome()
        /** The status to publish: the progress values the matcher knows (an unknown one is left out). */
        data class Progress(val state: String, val reason: String?, val confidence: String, val values: Map<String, Double>) : Outcome()
    }

    private val states = listOf("acquiring", "uncertain", "tracking", "approaching")
    private val reasons = listOf(null, "location-stale", "location-inaccurate", "off-route", "ambiguous", "implausible-motion")
    private val progressKeys = listOf(3 to "lastPassedOccurrence", 4 to "nextOccurrence", 5 to "remainingStops", 7 to "remainingDistanceM", 8 to "estimatedSeconds")

    /** The matcher's fix reasons that `rideStats` counts, by `RideFixReason`. */
    val statKeys = mapOf(1 to "stale", 2 to "inaccurate", 3 to "offRoute", 4 to "ambiguous", 5 to "implausible")

    /**
     * The ride's counts after one more fix (`rideStats` in the status, for the page's field telemetry): how many fixes, how many the matcher
     * found stale, inaccurate, off the route, ambiguous or moving implausibly, and the longest gap between two fixes (`gapMs`, null for the
     * first fix). No place or time is kept.
     */
    fun countFix(stats: Map<String, Double>, reason: Int, gapMs: Long?): Map<String, Double> {
        val next = LinkedHashMap(stats)
        next["fixes"] = (next["fixes"] ?: 0.0) + 1
        for (key in statKeys.values) if (key !in next) next[key] = 0.0
        statKeys[reason]?.let { next[it] = (next[it] ?: 0.0) + 1 }
        next["maxGapMs"] = maxOf(next["maxGapMs"] ?: 0.0, (gapMs ?: 0L).toDouble())
        return next
    }

    /** Progress in stops the bus serves, as the rider is told it. */
    data class Served(val lastPassed: Int?, val next: Int?, val remaining: Int?)

    /** How many rows strictly between two occurrences the bus only drives past (`passBy` in the snapshot). */
    fun passBysBetween(passBy: List<Boolean>, after: Int, before: Int) = passBy.indices.count { it > after && it < before && passBy[it] }

    /**
     * The matcher's progress without the points the bus only drives past, for everything the rider sees or hears. The status keeps the
     * matcher's rows, which the page reads against the same snapshot and corrects the same way (`journeyView` in src/core/journey.ts).
     * Without marks, as from an older page, nothing changes.
     */
    fun served(lastPassed: Int?, next: Int?, remaining: Int?, destination: Int?, passBy: List<Boolean>): Served {
        fun marked(i: Int) = passBy.getOrElse(i) { false }
        var last = lastPassed
        while (last != null && last > 0 && marked(last)) last--
        var ahead = next
        while (ahead != null && ahead != destination && marked(ahead)) ahead++
        val left = if (remaining == null || destination == null) remaining
        else remaining - passBysBetween(passBy, destination - remaining, destination)
        return Served(last, ahead, left)
    }

    /** What the fix that raised the alert left to go, for the status (`alertStops`, `alertDistanceM`, `alertSeconds`); unknown is left out. */
    fun alertValues(r: DoubleArray, destination: Int? = null, passBy: List<Boolean> = emptyList()): Map<String, Double> {
        val stops = if (r[5] >= 0) served(null, null, r[5].toInt(), destination, passBy).remaining?.toDouble() ?: r[5] else r[5]
        return listOf("alertStops" to stops, "alertDistanceM" to r[7], "alertSeconds" to r[8])
            .filter { (_, value) -> value >= 0 && value.isFinite() }.toMap()
    }

    /** What the latest fix's result does to the session. */
    fun outcome(r: DoubleArray): Outcome {
        if (r[0].toInt() == 4) return Outcome.Missed
        if (r[2].toInt() > 0) return Outcome.Alert(r[2].toInt() == 1)
        val values = LinkedHashMap<String, Double>()
        for ((index, key) in progressKeys) if (r[index] >= 0) values[key] = r[index]
        val confidence = if (r[6] == 1.0) "high" else if (r[5] >= 0) "medium" else "low"
        return Outcome.Progress(states[r[0].toInt()], reasons[r[1].toInt()], confidence, values)
    }

    /**
     * How often to ask for location next, in ms. Anything short of confident tracking, or within 400 m or 45 s of the stop: 1.5 s; within
     * two stops: 2.5 s; within four stops, 1.2 km or 90 s: 6 s; farther out, 12 s. A negative distance or time means unknown.
     */
    fun samplingIntervalMs(state: String, r: DoubleArray): Long = when {
        state != "tracking" || r[6] != 1.0 || r[7] < 400 || r[8] in 0.0..45.0 -> 1500L
        r[5] <= 2 -> 2500L
        r[5] <= 4 || r[7] < 1200 || r[8] in 0.0..90.0 -> 6000L
        else -> 12000L
    }

    /** Whether to save the session after a fix: on a state change, else when the last save is older than [PERSIST_EVERY_MS]. */
    fun persistAfterFix(stateChanged: Boolean, now: Long, lastWrite: Long) = stateChanged || now - lastWrite > PERSIST_EVERY_MS

    // Alert

    /** One alert per session: only while none was handed to the system. */
    fun mayAlert(submission: String?) = submission == "none"

    data class Text(val title: String, val body: String)

    fun alertText(next: Boolean, proximity: Boolean, zh: Boolean, destination: String): Text {
        val title = if (next && !proximity) {
            if (zh) "下一站下車！" else "Get off at the next stop!"
        } else {
            if (zh) "目的地可能快到了，請留意站名" else "Your stop may be approaching. Check the stop name."
        }
        val body = destination + if (next) {
            if (zh) " — 請準備下車，並按下下車鈴。" else " — Get ready to alight and press the stop button."
        } else {
            if (zh) " — 如果下一站就是這裡，請按下車鈴。" else " — If this is the next stop, press the stop button."
        }
        return Text(title, body)
    }

    /**
     * The second alert, once the bus has carried the rider past the stop. `next`: the stop it comes to, when its name is known; `left`:
     * whether one is left at all.
     */
    fun pastText(zh: Boolean, destination: String, next: String?, left: Boolean) = Text(
        if (zh) "已過站：$destination" else "You’ve passed $destination",
        if (!left) { if (zh) "請儘快下車。" else "Get off as soon as you can." }
        else if (next == null) { if (zh) "請在下一站下車。" else "Get off at the next stop." }
        else if (zh) "請在下一站「$next」下車。" else "Get off at the next stop, $next.",
    )

    /** How long after the alert the service follows the bus at most, for a rider who has not answered it. */
    const val PAST_WATCH_MS = 10 * 60_000L

    /** The same once positions have stopped coming. */
    const val PAST_QUIET_MS = 3 * 60_000L

    /** Whether that alert names the next stop, `aheadM` metres on: nearer than this the bus may be past it before the rider is up. */
    fun namesNext(aheadM: Double) = aheadM >= 150

    /** How long that second alert's notification stays. */
    const val PAST_NOTICE_MS = 15 * 60_000L

    /** The early step of a GPS alert, about a minute out. It names a time, not a stop: the bus may still be at the stop before.
     *  To check the stop name comes early in the line: a folded card on the Lock Screen cuts it after some 17 Chinese characters. */
    fun readyText(zh: Boolean, destination: String) =
        if (zh) Text("快到了：$destination", "約 1～2 分鐘後到站，請留意站名，準備下車")
        else Text("Almost there: $destination", "In 1–2 minutes. Check the stop name and get ready.")

    /** How it vibrates: one long pulse. */
    val READY_VIBRATION = longArrayOf(0, 800)

    /** How long its notification stays when neither the alert nor the ride's end takes it away. */
    const val READY_NOTICE_MS = 5 * 60_000L

    /**
     * How the alert vibrates (off, on, off, ... in ms): three long pulses, 3 s in all. One short buzz, the phone's default, did not wake a
     * sleeping rider.
     */
    val ALERT_VIBRATION = longArrayOf(0, 800, 300, 800, 300, 800)

    /** The alert comes again this long after it first did, unless the rider has seen it or the bus has passed the stop. */
    val ALERT_REPEATS_MS = listOf(8_000L, 16_000L)

    /** With the app on screen and touched this recently the rider is awake, and the alert comes once. */
    const val AWAKE_TOUCH_MS = 30_000L

    /** Whether the alert comes again. `sinceTouchMs`: since the rider last touched or opened the app; null when they have not. */
    fun repeats(appOnScreen: Boolean, sinceTouchMs: Long?) = !(appOnScreen && sinceTouchMs != null && sinceTouchMs in 0..AWAKE_TOUCH_MS)

    /** A fix less accurate than this does not say that the bus has passed the stop. */
    const val PASSED_ACCURACY_M = 35f

    /** Whether the bus has passed the stop, `awayM` metres from it now and `nearestM` at the nearest before: it was there, and is leaving. */
    fun passedStop(nearestM: Double, awayM: Double) = nearestM <= 60 && awayM >= nearestM + 40

    /** The status's `alert` value for an alert. */
    fun alertKind(next: Boolean) = if (next) "next" else "qualified"

    /**
     * How long the alert's notification stays, as the page's card does (`finalCardMs` in src/core/journey-controller.ts): 15 minutes, or
     * longer when it came far before the stop, by twice the time expected or the way left at 10 km/h, an hour at most. NaN: not known.
     */
    fun alertNoticeMs(distanceM: Double, seconds: Double): Long {
        val way = maxOf(if (seconds.isFinite()) 2000 * seconds else 0.0, if (distanceM.isFinite()) 360 * distanceM else 0.0)
        return way.toLong().coerceIn(15 * 60_000L, 3_600_000L)
    }

    // Ending

    /**
     * Whether an ended ride (failed or missed, never cancelled, expired or alerted) also posts a notification. Not when the app is in front,
     * where the journey bar says it, nor when notifications are what failed.
     */
    fun announcesEnd(state: String, reason: String?, announce: Boolean, foreground: Boolean): Boolean {
        val unreachable = setOf("permission-notification", "notification-failed", "submission-unknown")
        return (state == "failed" || state == "missed") && announce && reason !in unreachable && !foreground
    }

    /** `again`: a tap leads to the stop's bell, and nothing stands in the way of setting the alert again (the app's process had ended). */
    fun endText(missed: Boolean, zh: Boolean, destination: String, again: Boolean = false) = Text(
        title = if (missed) { if (zh) "已經過目的地" else "Destination passed" } else { if (zh) "已停止追蹤" else "Tracking stopped" },
        body = if (missed) destination else if (again) {
            if (zh) "不會再提醒「$destination」。請自行留意站名，或點一下重新設定。"
            else "No alert will come for $destination. Check the stop names, or tap to set it again."
        } else if (zh) "不會再提醒「$destination」，請自行留意站名。" else "No alert will come for $destination. Check the stop names.",
    )

    /** An active session whose expiry has come ends as expired. */
    fun expired(state: String?, expiresAtMs: Long, now: Long) = active(state) && expiresAtMs <= now

    /** How a session ends: its state, reason, the notification submission to record (null: unchanged), and whether it may announce. */
    data class Ending(val state: String, val reason: String? = null, val submission: String? = null, val announce: Boolean = true)

    /**
     * What a launch does with the session saved by a process that ended: an inactive one stays as it was (null); an active one ends.
     * `tell`: the system started the process because the ride's was gone ([RideWatch]), so a notification says so; when the rider opened
     * the app, the journey bar does. An alert that was on its way to the system is recorded as unknown.
     */
    fun endingAtLaunch(state: String?, submission: String?, expiresAtMs: Long, now: Long, tell: Boolean = false): Ending? = when {
        !active(state) -> null
        submission == "pending" -> Ending("failed", "submission-unknown", "unknown", announce = false)
        expiresAtMs <= now -> Ending("expired")
        else -> Ending("failed", "session-interrupted", announce = tell)
    }

    /**
     * How often the system is asked to check that a ride's process still lives (RideWatch). The alarm is inexact, up to three quarters of
     * this later; a check that finds the ride well only sets the next.
     */
    const val WATCH_EVERY_MS = 120_000L

    /**
     * Whether the rider stopped the whole app from the system's list of active apps, which turns the reminder off as End does, though
     * no code of the app runs then: ApplicationExitInfo.REASON_USER_REQUESTED, which other ends share (an app update, a swipe on some
     * phones), with the description Android gives this one, from Android 14 behind "[STOP APP] ". Any other description counts as lost,
     * so that the rider is told.
     */
    fun stoppedByRider(reason: Int, description: String?) =
        reason == 10 && description != null && description.contains("fully stop ") && description.endsWith("by user request")
}
