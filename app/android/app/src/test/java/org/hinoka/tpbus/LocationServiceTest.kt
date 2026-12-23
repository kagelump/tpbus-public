package org.hinoka.tpbus

import org.hinoka.tpbus.LocationService.Companion.answers
import org.hinoka.tpbus.LocationService.Companion.due
import org.hinoka.tpbus.LocationService.Companion.headingDue
import org.hinoka.tpbus.LocationService.Companion.knownFixMaxAge
import org.hinoka.tpbus.LocationService.Companion.needsProvider
import org.hinoka.tpbus.LocationService.Companion.oneShotTimeout
import org.hinoka.tpbus.LocationService.Companion.supersededByGps
import org.hinoka.tpbus.LocationService.Companion.takenAt
import org.hinoka.tpbus.LocationService.Companion.trueHeading
import org.hinoka.tpbus.LocationService.Companion.unavailableWhenDisabled
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LocationServiceTest {
    private val never = Long.MIN_VALUE / 2

    @Test fun coarseNetworkFixYieldsToRecentGps() {
        assertTrue(supersededByGps(at = 11_000, accuracy = 80f, gpsAt = 10_000, gpsAccuracy = 5f, interval = 1000))
        assertTrue(supersededByGps(at = 11_000, accuracy = null, gpsAt = 10_000, gpsAccuracy = 5f, interval = 1000))
    }

    @Test fun networkFixIsUsedWhenAsGoodOrWhenGpsWentQuiet() {
        assertFalse(supersededByGps(at = 11_000, accuracy = 5f, gpsAt = 10_000, gpsAccuracy = 5f, interval = 1000))
        assertFalse(supersededByGps(at = 20_001, accuracy = 80f, gpsAt = 10_000, gpsAccuracy = 5f, interval = 1000))
        assertFalse(supersededByGps(at = 11_000, accuracy = 80f, gpsAt = never, gpsAccuracy = Float.MAX_VALUE, interval = 1000))
    }

    @Test fun windowScalesWithSlowIntervals() {
        assertTrue(supersededByGps(at = 25_000, accuracy = 80f, gpsAt = 0, gpsAccuracy = 5f, interval = 10_000))
    }

    // The lease rules each consumer (the JS watch, one-shots, the ride reminder) gets from the shared service.
    @Test fun gpsNeedsPrecisePermissionAndNetworkAnyUnlessGpsOnly() {
        assertTrue(needsProvider("gps", gpsOnly = false, precise = true, granted = true))
        assertFalse(needsProvider("gps", gpsOnly = false, precise = false, granted = true)) // approximate location only: no GPS
        assertTrue(needsProvider("gps", gpsOnly = true, precise = true, granted = true))
        assertTrue(needsProvider("network", gpsOnly = false, precise = false, granted = true))
        assertFalse(needsProvider("network", gpsOnly = true, precise = true, granted = true))
        assertFalse(needsProvider("network", gpsOnly = false, precise = false, granted = false))
    }

    @Test fun fixesAreThinnedToTheLeaseInterval() {
        assertTrue(due(at = 5_000, last = null, interval = 1000)) // the first fix from a provider always goes out
        assertFalse(due(at = 5_799, last = 5_000, interval = 1000))
        assertTrue(due(at = 5_800, last = 5_000, interval = 1000)) // 80% of the interval: a provider running a little early still counts
        assertFalse(due(at = 4_000, last = 5_000, interval = 500)) // an older fix than the last one delivered
    }

    @Test fun aSwitchedOffProviderLeavesAClientWithoutFixesOnlyWhenNothingElseServesIt() {
        assertTrue(unavailableWhenDisabled(gpsOnly = true, otherProviderEnabled = true))
        assertTrue(unavailableWhenDisabled(gpsOnly = false, otherProviderEnabled = false))
        assertFalse(unavailableWhenDisabled(gpsOnly = false, otherProviderEnabled = true))
    }

    @Test fun aFixIsDatedOnThePhonesClockFromItsAge() {
        assertEquals(1_000_000L, takenAt(wallMs = 1_000_000, elapsedNanos = 5_000_000_000, fixElapsedNanos = 5_000_000_000, fixWallMs = 900_000))
        assertEquals(960_000L, takenAt(wallMs = 1_000_000, elapsedNanos = 45_000_000_000, fixElapsedNanos = 5_000_000_000, fixWallMs = 900_000))
        assertEquals(900_000L, takenAt(wallMs = 1_000_000, elapsedNanos = 45_000_000_000, fixElapsedNanos = 0, fixWallMs = 900_000)) // no monotonic stamp
    }

    @Test fun aPreciseOneShotWaitsForAGoodFix() {
        assertNull(knownFixMaxAge(high = true, approximate = false))
        assertEquals(60_000L, knownFixMaxAge(high = false, approximate = false))
        assertTrue(answers("gps", accuracy = 90f, approximate = false))
        assertTrue(answers("network", accuracy = 50f, approximate = false))
        assertFalse(answers("network", accuracy = 51f, approximate = false))
        assertFalse(answers("network", accuracy = null, approximate = false))
        assertEquals(12_000L, oneShotTimeout(12_000, approximate = false))
        assertEquals(60_000L, oneShotTimeout(90_000, approximate = false))
    }

    // Approximate location only: fixes are about 2 km wide and come at most every 10 minutes, so waiting for a good one never ends well.
    @Test fun anApproximateOneShotTakesWhatThereIs() {
        assertEquals(600_000L, knownFixMaxAge(high = true, approximate = true))
        assertEquals(600_000L, knownFixMaxAge(high = false, approximate = true))
        assertTrue(answers("network", accuracy = 2000f, approximate = true))
        assertTrue(answers("network", accuracy = null, approximate = true))
        assertEquals(11_000L, oneShotTimeout(12_000, approximate = true)) // before the page's own 12 s
        assertEquals(1L, oneShotTimeout(500, approximate = true))
    }

    @Test fun compassReadingsAreThrottledAndTurnedToTrueNorth() {
        assertFalse(headingDue(now = 1_124, lastAt = 1_000))
        assertTrue(headingDue(now = 1_125, lastAt = 1_000))
        assertEquals(90.0, trueHeading(Math.PI / 2, 0f), 1e-9)
        assertEquals(350.0, trueHeading(0.0, -10f), 1e-9) // west declination wraps below north
        assertEquals(4.5, trueHeading(-Math.PI, 184.5f), 1e-4)
        assertEquals(180.0, trueHeading(Math.PI, 0f), 1e-9)
    }
}
