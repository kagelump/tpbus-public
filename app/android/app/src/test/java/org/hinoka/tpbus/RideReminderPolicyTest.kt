package org.hinoka.tpbus

import org.hinoka.tpbus.RideReminderPolicy.Ending
import org.hinoka.tpbus.RideReminderPolicy.Outcome
import org.hinoka.tpbus.RideReminderPolicy.Text
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** RideReminderPolicy.kt; the iOS cases are tests/native/RideReminderPolicyTests.swift, mirrored here where the platforms agree. */
class RideReminderPolicyTest {
    private val p = RideReminderPolicy

    @Test fun startNamesWhatItReplaces() {
        // With nothing active it must replace nothing; with a ride active it must name it; never the same session twice.
        assertFalse(p.startConflicts(null, false, replaceSessionId = null, sessionId = "b"))
        assertFalse(p.startConflicts("a", false, replaceSessionId = null, sessionId = "b"))
        assertTrue(p.startConflicts("a", false, replaceSessionId = null, sessionId = "a"))
        assertTrue(p.startConflicts("a", true, replaceSessionId = null, sessionId = "b"))
        assertFalse(p.startConflicts("a", true, replaceSessionId = "a", sessionId = "b"))
        assertTrue(p.startConflicts("a", true, replaceSessionId = "a", sessionId = "a"))
        assertTrue(p.startConflicts(null, false, replaceSessionId = "a", sessionId = "b"))
        // An ended session cannot be named as the one replaced.
        assertTrue(p.startConflicts("a", false, replaceSessionId = "a", sessionId = "b"))
    }

    @Test fun stopCancelsOnlyTheActiveSessionItNames() {
        assertFalse(p.stopConflicts("a", true, "a"))
        assertTrue(p.stopConflicts("a", true, "b"))
        assertTrue(p.stopConflicts("a", true, null))
        assertTrue(p.stopConflicts("a", false, "a"))
        assertTrue(p.stopConflicts(null, false, "a"))
    }

    @Test fun destinationChangeNeedsTheSessionAtItsRevisionAndAStopAfterTheFirst() {
        fun change(id: String? = "a", active: Boolean = true, requested: Int? = 2, occurrence: Int? = 3, sessionId: String? = "a") =
            p.destinationChangeRejection(id, active, revision = 2, sessionId = sessionId, requestedRevision = requested, occurrence = occurrence, stopCount = 10)
        assertNull(change())
        assertEquals("session-conflict", change(sessionId = "b"))
        assertEquals("session-conflict", change(requested = 1))
        assertEquals("session-conflict", change(requested = null))
        assertEquals("session-conflict", change(active = false))
        assertEquals("session-conflict", change(id = null))
        assertEquals("invalid-destination", change(occurrence = 0))
        assertEquals("invalid-destination", change(occurrence = 10))
        assertNull(change(occurrence = 1))
        assertNull(change(occurrence = 9))
        assertEquals("invalid-destination", change(occurrence = null))
        assertEquals("invalid-destination", p.destinationChangeRejection("a", true, 0, "a", 0, 1, stopCount = 0))
    }

    /** A matcher result as android.c packs it: state, reason, alert, last passed, next, remaining, high confidence, distance, seconds. */
    private fun match(
        state: Int = 2, reason: Int = 0, alert: Int = 0, high: Boolean = true, remaining: Int = 6, distance: Double = 3000.0, seconds: Double = 400.0,
    ) = doubleArrayOf(state.toDouble(), reason.toDouble(), alert.toDouble(), 3.0, 4.0, remaining.toDouble(), if (high) 1.0 else 0.0, distance, seconds)

    @Test fun matcherResultsBecomeStatus() {
        // Tracking with every progress value known.
        assertEquals(
            Outcome.Progress("tracking", null, "high", mapOf(
                "lastPassedOccurrence" to 3.0, "nextOccurrence" to 4.0, "remainingStops" to 6.0, "remainingDistanceM" to 3000.0, "estimatedSeconds" to 400.0,
            )),
            p.outcome(match()),
        )
        // Unknown values (negative) are left out, and confidence falls to medium, or low when the stops left are unknown.
        assertEquals(
            Outcome.Progress("uncertain", "off-route", "medium", mapOf("lastPassedOccurrence" to 3.0, "nextOccurrence" to 4.0, "remainingStops" to 6.0)),
            p.outcome(match(state = 1, reason = 3, high = false, distance = -1.0, seconds = -1.0)),
        )
        val acquiring = p.outcome(match(state = 0, high = false, remaining = -1)) as Outcome.Progress
        assertEquals("acquiring", acquiring.state)
        assertEquals("low", acquiring.confidence)
        assertFalse("remainingStops" in acquiring.values)
        val approaching = p.outcome(match(state = 3, reason = 5)) as Outcome.Progress
        assertEquals("approaching", approaching.state)
        assertEquals("implausible-motion", approaching.reason)
        // Past the destination before an alert, which wins over an alert on the same fix.
        assertEquals(Outcome.Missed, p.outcome(match(state = 4)))
        assertEquals(Outcome.Missed, p.outcome(match(state = 4, alert = 1)))
        // An alert: 1 is "next stop", any other positive value "may be approaching".
        assertEquals(Outcome.Alert(next = true), p.outcome(match(state = 3, alert = 1)))
        assertEquals(Outcome.Alert(next = false), p.outcome(match(state = 3, alert = 2)))
        // Unlike iOS (which ignores it), a result outside the matcher's range throws, as before the extraction.
        assertThrows(IndexOutOfBoundsException::class.java) { p.outcome(match(state = 5)) }
        assertThrows(IndexOutOfBoundsException::class.java) { p.outcome(match(reason = 6)) }
        // A stale fix is set aside: it never counts as the latest one.
        assertTrue(p.setAside(match(reason = 1)))
        assertFalse(p.setAside(match(reason = 2)))
    }

    @Test fun oneDeliveryKeepsAnAlertFromAnEarlierFix() {
        val tracking = match()
        val alert = match(state = 3, alert = 1)
        val stale = match(state = 1, reason = 1)
        assertEquals(null, p.decisive(emptyList()))
        assertEquals(null, p.decisive(listOf(stale)))
        assertEquals(1, p.decisive(listOf(tracking, tracking, stale)))
        // An alert followed by a fix that stopped moving (or was stale) still alerts.
        assertEquals(0, p.decisive(listOf(alert, tracking)))
        assertEquals(1, p.decisive(listOf(tracking, alert, stale)))
        // The latest alert wins; a later pass of the stop wins over an earlier alert.
        assertEquals(1, p.decisive(listOf(match(state = 3, alert = 2), alert, tracking)))
        assertEquals(1, p.decisive(listOf(alert, match(state = 4))))
        // A later fix off the route, ambiguous, uncertain or reacquiring takes the alert back.
        assertEquals(1, p.decisive(listOf(alert, match(state = 1, reason = 3))))
        assertEquals(1, p.decisive(listOf(alert, match(state = 1, reason = 4))))
        assertEquals(1, p.decisive(listOf(alert, match(state = 0))))
        // Only an unbroken run of tracking fixes keeps it: an off-route fix in between took it back.
        assertEquals(2, p.decisive(listOf(alert, match(state = 1, reason = 3), tracking)))
        assertEquals(0, p.decisive(listOf(alert, stale, match(state = 3), tracking)))
    }

    @Test fun fixTimesComeFromTheRidesMonotonicClock() {
        // Tracking begins at wall 100 000 ms, 10 000 ms after boot. A fix stamped 8 s after boot is at 98 000 on the ride's clock,
        // whatever its satellite time or a later change of the wall clock.
        val base = p.rideClockBase(wallMs = 100_000, elapsedMs = 10_000)
        assertEquals(98_000L, p.fixRideMs(base, 8_000_000_000L))
        // No monotonic stamp: dropped.
        assertEquals(null, p.fixRideMs(base, 0))
    }

    @Test fun samplingSlowsOnlyWhenConfidentlyFarOut() {
        fun interval(state: String = "tracking", high: Boolean = true, remaining: Int = 6, distance: Double = 3000.0, seconds: Double = 400.0) =
            p.samplingIntervalMs(state, match(high = high, remaining = remaining, distance = distance, seconds = seconds))
        assertEquals(12_000L, interval())
        assertEquals(1_500L, interval("approaching"))
        assertEquals(1_500L, interval(high = false))
        assertEquals(1_500L, interval(distance = 399.0))
        // An unknown distance (negative) counts as near.
        assertEquals(1_500L, interval(distance = -1.0))
        assertEquals(1_500L, interval(seconds = 45.0))
        assertEquals(1_500L, interval(seconds = 0.0))
        assertEquals(12_000L, interval(seconds = -1.0))
        assertEquals(2_500L, interval(remaining = 2))
        assertEquals(6_000L, interval(remaining = 4))
        assertEquals(6_000L, interval(distance = 1199.0))
        assertEquals(6_000L, interval(seconds = 90.0))
        assertEquals(12_000L, interval(remaining = 5, distance = 1200.0, seconds = 91.0))
    }

    @Test fun savingOnStateChangeElseEveryTenSeconds() {
        assertTrue(p.persistAfterFix(stateChanged = true, now = 1000, lastWrite = 999))
        assertFalse(p.persistAfterFix(stateChanged = false, now = 10_999, lastWrite = 999))
        assertTrue(p.persistAfterFix(stateChanged = false, now = 11_000, lastWrite = 999))
    }

    @Test fun oneAlertPerSession() {
        assertTrue(p.mayAlert("none"))
        for (handed in listOf("pending", "submitted", "failed", "unknown", "", null)) assertFalse(handed, p.mayAlert(handed))
        assertEquals("next", p.alertKind(true))
        assertEquals("qualified", p.alertKind(false))
    }

    @Test fun alertVibratesInThreeLongPulsesBeforeItComesAgain() {
        val pattern = RideReminderPolicy.ALERT_VIBRATION
        val pulses = pattern.filterIndexed { i, _ -> i % 2 == 1 }
        assertEquals(3, pulses.size)
        assertTrue(pulses.all { it >= 700 })
        assertEquals(3000L, pattern.sum())
        assertTrue(pattern.sum() < RideReminderPolicy.ALERT_REPEATS_MS.first())
    }

    @Test fun alertNoticeOutlastsALongWayToTheStop() {
        assertEquals(15 * 60_000L, p.alertNoticeMs(Double.NaN, Double.NaN))
        assertEquals(15 * 60_000L, p.alertNoticeMs(1500.0, 170.0))
        assertEquals(36 * 60_000L, p.alertNoticeMs(6000.0, Double.NaN))
        assertEquals(2_200_000L, p.alertNoticeMs(5000.0, 1100.0))
        assertEquals(60 * 60_000L, p.alertNoticeMs(15_000.0, 1.0))
    }

    @Test fun alertTextInBothLanguages() {
        assertEquals(
            Text("Get off at the next stop!", "Taipei 101 — Get ready to alight and press the stop button."),
            p.alertText(next = true, proximity = false, zh = false, destination = "Taipei 101"),
        )
        assertEquals(Text("下一站下車！", "台北101 — 請準備下車，並按下下車鈴。"), p.alertText(next = true, proximity = false, zh = true, destination = "台北101"))
        assertEquals(
            Text("Your stop may be approaching. Check the stop name.", "Taipei 101 — If this is the next stop, press the stop button."),
            p.alertText(next = false, proximity = false, zh = false, destination = "Taipei 101"),
        )
        assertEquals(Text("目的地可能快到了，請留意站名", "台北101 — 如果下一站就是這裡，請按下車鈴。"), p.alertText(next = false, proximity = false, zh = true, destination = "台北101"))
        assertEquals("目的地可能快到了，請留意站名", p.alertText(next = false, proximity = true, zh = true, destination = "家").title)
        assertEquals("Your stop may be approaching. Check the stop name.", p.alertText(next = true, proximity = true, zh = false, destination = "Home").title)
    }

    @Test fun endingAnnouncesOnlyFailuresAndMissesInTheBackground() {
        assertTrue(p.announcesEnd("failed", "off-route", announce = true, foreground = false))
        assertTrue(p.announcesEnd("missed", "destination-passed", announce = true, foreground = false))
        assertFalse(p.announcesEnd("missed", "destination-passed", announce = true, foreground = true))
        assertFalse(p.announcesEnd("failed", "session-interrupted", announce = false, foreground = false))
        for (state in listOf("cancelled", "alerted", "expired")) assertFalse(state, p.announcesEnd(state, null, announce = true, foreground = false))
        for (reason in listOf("permission-notification", "notification-failed", "submission-unknown")) {
            assertFalse(reason, p.announcesEnd("failed", reason, announce = true, foreground = false))
        }
        assertEquals(Text("Destination passed", "Taipei 101"), p.endText(missed = true, zh = false, destination = "Taipei 101"))
        assertEquals(Text("已經過目的地", "台北101"), p.endText(missed = true, zh = true, destination = "台北101"))
        assertEquals(
            Text("Tracking stopped", "No alert will come for Taipei 101. Check the stop names."),
            p.endText(missed = false, zh = false, destination = "Taipei 101"),
        )
        assertEquals(Text("已停止追蹤", "不會再提醒「台北101」，請自行留意站名。"), p.endText(missed = false, zh = true, destination = "台北101"))
    }

    @Test fun expiryEndsOnlyAnActiveRide() {
        assertTrue(p.expired("tracking", expiresAtMs = 1000, now = 1000))
        assertFalse(p.expired("tracking", expiresAtMs = 1001, now = 1000))
        assertTrue(p.expired("acquiring", expiresAtMs = 0, now = 1000))
        assertTrue(p.expired("uncertain", expiresAtMs = 0, now = 1000))
        assertTrue(p.expired("approaching", expiresAtMs = 0, now = 1000))
        assertFalse(p.expired("alerted", expiresAtMs = 0, now = 1000))
        assertFalse(p.expired(null, expiresAtMs = 0, now = 1000))
    }

    @Test fun whatSurvivesARelaunch() {
        // An ended session stays as it ended.
        for (state in listOf("alerted", "cancelled", "expired", "missed", "failed", "")) assertNull(state, p.endingAtLaunch(state, "submitted", 0, 1000))
        // An alert that was on its way to the system: unknown, never sent again, and no "tracking stopped" notification.
        assertEquals(Ending("failed", "submission-unknown", "unknown", announce = false), p.endingAtLaunch("approaching", "pending", 0, 1000))
        // Past its time limit: expired (which does not announce).
        assertEquals(Ending("expired"), p.endingAtLaunch("tracking", "none", 1000, 1000))
        assertFalse(p.announcesEnd("expired", null, announce = true, foreground = false))
        // Otherwise the process ended mid-ride: interrupted, quietly (the journey bar says so when the app opens).
        assertEquals(Ending("failed", "session-interrupted", announce = false), p.endingAtLaunch("tracking", "none", 1001, 1000))
        // Unless the system started the app because the ride's process was gone: then a notification says so.
        val told = p.endingAtLaunch("tracking", "none", 1001, 1000, tell = true)!!
        assertEquals(Ending("failed", "session-interrupted", announce = true), told)
        assertTrue(p.announcesEnd(told.state, told.reason, told.announce, foreground = false))
        // It says how to set the alert again, which other ends (location off, say) do not offer.
        assertEquals("No alert will come for HSNU. Check the stop names, or tap to set it again.", p.endText(false, false, "HSNU", again = true).body)
        assertEquals("不會再提醒「師大附中」。請自行留意站名，或點一下重新設定。", p.endText(false, true, "師大附中", again = true).body)
        // Never for a ride that was over, nor when the alert may have gone out.
        for (state in listOf("alerted", "cancelled", "expired", "missed", "failed")) assertNull(state, p.endingAtLaunch(state, "submitted", 9999, 1000, tell = true))
        assertFalse(p.endingAtLaunch("approaching", "pending", 9999, 1000, tell = true)!!.announce)
    }

    @Test fun stoppingTheAppFromTheSystemsListTurnsTheReminderOff() {
        assertTrue(p.stoppedByRider(10, "fully stop org.hinoka.tpbus/0 by user request"))
        assertTrue(p.stoppedByRider(10, "[STOP APP] fully stop org.hinoka.tpbus/0 by user request")) // Android 14 and later
        // Anything else is a ride lost: an update, a swipe on some phones, low memory, a crash.
        assertFalse(p.stoppedByRider(10, "stop org.hinoka.tpbus due to installPackageLI"))
        assertFalse(p.stoppedByRider(10, "[REMOVE TASK] remove task"))
        assertFalse(p.stoppedByRider(10, null))
        assertFalse(p.stoppedByRider(3, null))
        assertFalse(p.stoppedByRider(2, "fully stop org.hinoka.tpbus/0 by user request"))
    }

    @Test fun ridesCountTheirFixesForFieldTelemetry() {
        var stats = p.countFix(emptyMap(), 0, null)
        assertEquals(mapOf("fixes" to 1.0, "stale" to 0.0, "inaccurate" to 0.0, "offRoute" to 0.0, "ambiguous" to 0.0, "implausible" to 0.0, "maxGapMs" to 0.0), stats)
        stats = p.countFix(stats, 3, 30_000)
        stats = p.countFix(stats, 1, 2_000)
        stats = p.countFix(stats, 5, 1_000)
        assertEquals(mapOf("fixes" to 4.0, "stale" to 1.0, "inaccurate" to 0.0, "offRoute" to 1.0, "ambiguous" to 0.0, "implausible" to 1.0, "maxGapMs" to 30_000.0), stats)
        // The alert's distances: what its fix left to go; unknown (negative) is left out.
        val alert = doubleArrayOf(2.0, 0.0, 1.0, 3.0, 4.0, 1.0, 1.0, 320.0, 45.0)
        assertEquals(mapOf("alertStops" to 1.0, "alertDistanceM" to 320.0, "alertSeconds" to 45.0), p.alertValues(alert))
        // Its stops are those the bus serves: freeway points at 7 and 8 do not count.
        val afterFreeway = doubleArrayOf(2.0, 0.0, 1.0, 6.0, 7.0, 3.0, 1.0, 1900.0, 170.0)
        assertEquals(1.0, p.alertValues(afterFreeway, 9, List(10) { it == 7 || it == 8 })["alertStops"])
        assertEquals(emptyMap<String, Double>(), p.alertValues(doubleArrayOf(2.0, 0.0, 2.0, 3.0, -1.0, -1.0, 0.0, -1.0, -1.0)))
    }
}
