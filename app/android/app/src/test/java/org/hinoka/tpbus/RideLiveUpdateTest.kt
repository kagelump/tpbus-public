package org.hinoka.tpbus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RideLiveUpdateTest {
    private val now = 1_000_000L
    private val expires = now + 3_600_000L

    private fun card(
        state: String = "tracking", stops: Int? = 3, seconds: Double? = 360.0, high: Boolean = true, fix: Long? = now - 2_000,
        locationOnly: Boolean = false, passed: Boolean = true, fraction: Double? = 0.44, next: String? = "南京復興",
        boarding: RideCard.Companion.Boarding? = null, ride: Int? = null, distance: Double? = null,
    ) = RideCard.make("中山國中", state, next, stops, seconds, high, fix, expires, now, locationOnly, passed, fraction, boarding, ride, distance)

    @Test fun freshProgressReadsAsOnIOS() {
        val c = card()
        assertEquals(RideCardPhase.TRACKING, c.phase)
        assertEquals(3, c.remainingStops)
        assertEquals(6, c.estimatedMinutes)
        assertEquals(0.4, c.busFraction!!, 0.0)
        assertEquals(now - 2_000 + RIDE_CARD_FRESH_MS, c.validUntilMs)
        // RideLiveActivityCopy: the get-off stop, then its detail line, the next stop small, the count as the chip.
        val zh = RideCardCopy(c, zh = true)
        assertEquals("中山國中", zh.title)
        assertEquals("剩 3 站 · 約 6 分鐘", zh.body)
        assertEquals("3 站", zh.chip)
        assertEquals("下一站 南京復興", zh.nextStop)
        val en = RideCardCopy(c, zh = false)
        assertEquals("中山國中", en.title)
        assertEquals("3 stops left · About 6 min", en.body)
        assertEquals("3 stops", en.chip)
        assertEquals("Next stop: 南京復興", en.nextStop)
    }

    @Test fun oneStopLeftIsCountedAndNoneIsGetOffNext() {
        // "Get off next" is the alert's: a last leg by freeway shows one stop left long before it.
        val zh = RideCardCopy(card(stops = 1, next = null), zh = true)
        assertEquals("剩 1 站 · 約 6 分鐘", zh.body)
        assertEquals("1 站", zh.chip)
        assertNull(zh.nextStop)
        val en = RideCardCopy(card(stops = 1, next = null, seconds = null), zh = false)
        assertEquals("1 stop left", en.body)
        assertEquals("1 stop", en.chip)
        val none = RideCardCopy(card(stops = 0, next = null), zh = true)
        assertEquals("下一站下車 · 約 6 分鐘", none.body)
        assertEquals("下一站", none.chip)
        assertEquals("Get off next", RideCardCopy(card(stops = 0, next = null, seconds = null), zh = false).body)
    }

    @Test fun aLongLastLegSaysTheAlertComesNearTheStop() {
        val far = card(stops = 1, next = null, seconds = 840.0, distance = 12_000.0)
        assertEquals("1 stop left · ~14 min · Alert when close", RideCardCopy(far, zh = false).body)
        assertEquals("剩 1 站 · 約 14 分鐘 · 接近時通知您", RideCardCopy(far, zh = true).body)
        assertEquals("剩 1 站 · 接近時通知您", RideCardCopy(card(stops = 1, next = null, seconds = null, distance = 12_000.0), zh = true).body)
        assertFalse(card(stops = 1, seconds = null, distance = 1_900.0).alertLater)
        // Few minutes shown do not say that the alert is near: it goes by the bus's present speed, and ends the ride's card itself.
        assertTrue(card(stops = 1, seconds = 170.0, distance = 4_000.0).alertLater)
        assertFalse(card(stops = 2, distance = 12_000.0).alertLater)
    }

    @Test fun aRideWithNoStopCountSaysTheAlertIsOnWhileItsFixIsFresh() {
        fun card(age: Long, countless: Boolean = true) = RideCard.make(
            destination = "中山國中", state = "uncertain", nextStop = null, remainingStops = null, estimatedSeconds = null,
            highConfidence = false, fixMs = now - age, expiresMs = now + 3_600_000, nowMs = now, countless = countless,
        )
        val c = card(2_000)
        assertEquals("Alert on · No stop count", RideCardCopy(c, zh = false).body)
        assertEquals("提醒已開啟，暫無站數", RideCardCopy(c, zh = true).body)
        assertNull(RideCardCopy(c, zh = false).chip)
        assertEquals("Waiting for a location update", RideCardCopy(c.withoutExpiredProgress(c.validUntilMs!!), zh = false).body)
        assertEquals("Position uncertain", RideCardCopy(card(16_000), zh = false).body)
        assertEquals("Position uncertain", RideCardCopy(card(2_000, countless = false), zh = false).body)
    }

    @Test fun unknownMinutesAreLeftOutNeverZero() {
        for (seconds in listOf(null, Double.NaN, -5.0, 20_000.0)) {
            val c = card(seconds = seconds)
            assertNull(c.estimatedMinutes)
            assertEquals("剩 3 站", RideCardCopy(c, zh = true).body)
        }
        assertEquals(1, card(seconds = 10.0).estimatedMinutes)
    }

    @Test fun uncertainStaleOrLowConfidenceShowsWordsAndNoCount() {
        val cases = mapOf(
            card(high = false) to "位置尚不確定",
            card(state = "uncertain") to "位置尚不確定",
            card(state = "acquiring") to "正在確認位置",
            card(fix = now + 5_000) to "位置尚不確定",
            card(fix = null) to "位置尚不確定",
        )
        for ((c, words) in cases) {
            val copy = RideCardCopy(c, zh = true)
            assertNull(c.remainingStops)
            assertNull(c.validUntilMs)
            assertNull(copy.chip)
            assertNull(copy.nextStop)
            assertNull(RideTrack.of(c))
            assertEquals("中山國中", copy.title)
            assertEquals(words, copy.body)
        }
    }

    @Test fun anOldFixReadsAsWaitingForALocationUpdate() {
        // Through make, as the service rebuilds the card when the stale timer fires: good progress, but its fix is 16 s old.
        val c = card(fix = now - 16_000)
        assertEquals(RideCardPhase.WAITING, c.phase)
        assertNull(c.remainingStops)
        assertNull(c.validUntilMs)
        assertNull(RideTrack.of(c))
        val copy = RideCardCopy(c, zh = true)
        assertEquals("位置尚未更新", copy.body)
        assertNull(copy.chip)
        assertNull(copy.nextStop)
        // Low confidence stays "uncertain" however old: there was no count to go stale.
        assertEquals(RideCardPhase.UNCERTAIN, card(fix = now - 16_000, high = false).phase)
    }

    @Test fun progressExpiresIntoWaitingForALocationUpdate() {
        val c = card()
        assertEquals(c, c.withoutExpiredProgress(now))
        val stale = c.withoutExpiredProgress(c.validUntilMs!!)
        assertEquals(RideCardPhase.WAITING, stale.phase)
        assertNull(stale.remainingStops)
        assertNull(RideTrack.of(stale))
        assertEquals("Waiting for a location update", RideCardCopy(stale, zh = false).body)
        assertNull(RideCardCopy(stale, zh = false).chip)
    }

    @Test fun rideExpiryCapsFreshness() {
        val c = RideCard.make("A", "tracking", null, 2, null, true, now - 1_000, now + 5_000, now)
        assertEquals(now + 5_000, c.validUntilMs)
        assertEquals(RideCardPhase.WAITING, RideCard.make("A", "tracking", null, 2, null, true, now - 1_000, now, now).phase)
    }

    @Test fun locationAlertHasNoStopsOrLine() {
        val c = card(locationOnly = true)
        assertTrue(c.fresh)
        assertNull(c.remainingStops)
        assertNull(c.estimatedMinutes)
        assertNull(RideTrack.of(c))
        val copy = RideCardCopy(c, zh = false)
        assertEquals("中山國中", copy.title)
        assertEquals("GPS location alert", copy.body)
        assertNull(copy.chip)
    }

    @Test fun sameDisplayIgnoresTheDeadlineOnly() {
        val a = card(fix = now - 2_000)
        val b = card(fix = now - 1_000)
        assertTrue(a.sameDisplay(b))
        assertFalse(a == b)
        assertFalse(a.sameDisplay(card(stops = 2)))
        assertFalse(a.sameDisplay(card(fraction = 0.8)))
    }

    @Test fun busFractionFollowsRoadDistances() {
        val d = listOf(0.0, 400.0, 900.0, 1500.0)
        // Destination at 1500 m, 1000 m left: the bus is at 500 m, a fifth of the way from 400 to 900.
        assertEquals(0.2, RideCard.busFraction(1, 2, 3, 1000.0, d), 1e-9)
        assertEquals(0.0, RideCard.busFraction(null, 2, 3, 1000.0, d), 0.0)
        assertEquals(0.0, RideCard.busFraction(1, 2, 3, null, d), 0.0)
        assertEquals(1.0, RideCard.busFraction(1, 2, 3, 100.0, d), 0.0)
        assertEquals(0.0, RideCard.busFraction(1, 2, 3, 1000.0, listOf(0.0, 400.0, null, 1500.0)), 0.0)
        assertEquals(0.0, RideCard.busFraction(2, 1, 3, 1000.0, d), 0.0)
    }

    private fun RideTrack.dots() = points.map { it.position }

    @Test fun theBarIsTheWholeRideWithOneDotAtTheAlertStop() {
        val track = RideTrack.of(card(stops = 3, fraction = 0.5, ride = 3))!!
        // The whole ride, one step a stop, one stretch of line; the bus halfway to the first stop.
        assertEquals(listOf(RideTrack.Segment(300, RideTrack.Kind.ROUTE)), track.segments)
        assertEquals(300, track.max)
        assertEquals(50, track.progress)
        // One dot: the stop before the get-off stop, where the alert fires. The get-off stop is the end icon.
        assertEquals(listOf(RideTrack.Point(200, RideTrack.Kind.ALERT)), track.points)
        // Later in the same ride: the same scale, the bus further right, the dot still drawn once passed (the style fills it).
        val later = RideTrack.of(card(stops = 0, fraction = 1.0, ride = 3))!!
        assertEquals(300, later.max)
        assertEquals(300, later.progress)
        assertEquals(listOf(200), later.dots())
    }

    @Test fun aLongRideKeepsTheDotClearOfTheEnd() {
        // Twelve stops: the first nine are drawn as long as three steps, the last three a step each.
        val start = RideTrack.of(card(stops = 10, fraction = 0.5, ride = 12))!!
        assertEquals(600, start.max)
        assertEquals((2.5 / 9 * 300).toInt(), start.progress)
        assertEquals(listOf(500), start.dots())
        val end = RideTrack.of(card(stops = 2, fraction = 0.5, ride = 12))!!
        assertEquals(450, end.progress)
        // Rides of up to six stops are drawn evenly.
        assertEquals(400, RideTrack.of(card(stops = 4, fraction = 0.0, ride = 4))!!.max)
        assertEquals(listOf(500), RideTrack.of(card(stops = 6, fraction = 0.0, ride = 6))!!.dots())
    }

    @Test fun theBusOnlyMovesRight() {
        var last = -1
        for (left in 12 downTo 0) for (fraction in listOf(0.0, 0.5, 0.9)) {
            val progress = RideTrack.of(card(stops = left, fraction = fraction, ride = 12))!!.progress
            assertTrue("$left $fraction", progress >= last)
            last = progress
        }
        assertEquals(600, last)
    }

    @Test fun withoutTheRideLengthTheBarIsTheStopsLeft() {
        val track = RideTrack.of(card(stops = 2, passed = false, fraction = null))!!
        assertEquals(0, track.progress)
        assertEquals(200, track.max)
        assertEquals(listOf(100), track.dots())
        // The matcher counts a stop not yet left as ahead, one more than the ride: the bar grows to hold it rather than overflow.
        assertEquals(400, RideTrack.of(card(stops = 4, passed = false, fraction = null, ride = 3))!!.max)
        // A one-stop ride has no stop before the get-off stop to mark.
        assertTrue(RideTrack.of(card(stops = 1, fraction = 0.0, ride = 1))!!.points.isEmpty())
    }

    @Test fun theDotUnderTheBusIsHidden() {
        assertTrue(RideTrack.of(card(stops = 1, fraction = 0.1, ride = 3))!!.points.isEmpty())
        assertEquals(listOf(200), RideTrack.of(card(stops = 2, fraction = 0.7, ride = 3))!!.dots())
    }

    @Test fun stopNumbersAreWholeAndNonNegative() {
        assertEquals(3, stopNumber(3.0))
        assertEquals(3, stopNumber(3))
        assertNull(stopNumber(2.5))
        assertNull(stopNumber(-1.0))
        assertNull(stopNumber("3"))
        assertNull(stopNumber(null))
    }

    @Test fun atTheBoardingStopTheCardWaitsForTheBus() {
        val boarding = RideCard.Companion.Boarding("南京松江路", 7)
        // The matcher counts the boarding stop as ahead until the bus leaves it, so its count is one more than the stops to ride.
        val c = card(stops = 8, passed = false, fraction = 0.0, boarding = boarding)
        assertEquals(RideCardPhase.BOARDING, c.phase)
        assertEquals(7, c.remainingStops)
        assertNull(c.estimatedMinutes)
        val zh = RideCardCopy(c, zh = true)
        assertEquals("中山國中", zh.title)
        assertEquals("在 南京松江路 候車 · 搭 7 站", zh.body)
        assertEquals("候車", zh.chip)
        assertEquals("288 往 中山國中", zh.boardingLine("288", "中山國中"))
        assertEquals("288 往 中山國中", zh.boardingLine("288", "往中山國中"))
        // A direction named after the route says nothing more.
        assertEquals("288", zh.boardingLine("288", "288"))
        val en = RideCardCopy(c, zh = false)
        assertEquals("Waiting at 南京松江路 · 7 stops", en.body)
        assertEquals("At stop", en.chip)
        assertEquals("288 toward 中山國中", en.boardingLine("288", "中山國中"))
        // The whole ride drawn from the boarding stop.
        val track = RideTrack.of(c)!!
        assertEquals(0, track.progress)
        assertEquals(600, track.max)
        assertEquals(listOf(500), track.dots())
        // Waiting is only for fresh, trusted progress: an old or doubtful fix still says so in words.
        assertEquals(RideCardPhase.UNCERTAIN, card(high = false, boarding = boarding).phase)
        assertEquals(RideCardPhase.WAITING, card(fix = now - 20_000, boarding = boarding).phase)
        assertEquals(RideCardPhase.ACQUIRING, card(state = "acquiring", boarding = boarding).phase)
        // A short ride is "approaching" while the rider still waits: it is still the waiting card, never "get off next".
        val short = card(state = "approaching", stops = 2, boarding = RideCard.Companion.Boarding("南京松江路", 1))
        assertEquals(RideCardPhase.BOARDING, short.phase)
        assertEquals("在 南京松江路 候車 · 搭 1 站", RideCardCopy(short, zh = true).body)
    }
}
