package org.hinoka.tpbus.renderer

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CameraMathTest {
    private val m = CameraMath

    @Test fun pitchHasTwoStops() {
        assertEquals(55.0, m.pitch("tilted"), 0.0)
        assertEquals(0.0, m.pitch("flat"), 0.0)
        assertEquals(0.0, m.pitch("anything else"), 0.0)
        assertEquals("tilted", m.tiltName(27.5))
        assertEquals("flat", m.tiltName(27.49))
        assertEquals("tilted", m.tiltName(60.0))
    }

    @Test fun aReleasedPitchSettlesOnTheNearerStopAndLowPowerIsFlat() {
        assertEquals(55.0, m.releasedPitch(30.0, low = false), 0.0)
        assertEquals(0.0, m.releasedPitch(20.0, low = false), 0.0)
        assertEquals(55.0, m.releasedPitch(27.5, low = false), 0.0)
        assertEquals(0.0, m.releasedPitch(50.0, low = true), 0.0)
    }

    @Test fun longitudesWrapIntoTheWireRange() {
        assertEquals(121.5, m.wrapLongitude(121.5), 1e-9)
        assertEquals(-178.0, m.wrapLongitude(182.0), 1e-9)
        assertEquals(178.0, m.wrapLongitude(-182.0), 1e-9)
        assertEquals(121.5, m.wrapLongitude(121.5 + 720), 1e-9)
        assertEquals(-180.0, m.wrapLongitude(180.0), 1e-9)
        assertEquals(120.0, m.wrapLongitude(-600.0), 1e-9) // panned far west, more than once round
        assertEquals(-120.0, m.wrapLongitude(600.0), 1e-9)
    }

    @Test fun paddingAndInsetsRoundTrip() {
        val insets = Insets(top = 10.0, right = 20.0, bottom = 300.0, left = 5.0)
        val pad = m.padding(insets, 2f)
        assertArrayEquals(doubleArrayOf(10.0, 20.0, 40.0, 600.0), pad, 0.0) // left, top, right, bottom, in pixels
        assertEquals(insets, m.insetsOf(pad, 2f))
        assertNull(m.insetsOf(null, 2f))
        assertNull(m.insetsOf(doubleArrayOf(1.0, 2.0), 2f))
    }

    private fun fit(preferred: Double?, min: Double = 10.0, max: Double = 18.0, maxOut: Double? = null) =
        Fit(emptyList(), emptyList(), setOf(Axis.CENTER, Axis.ZOOM), preferred, min, max, maxOut, null, null, 24.0)

    @Test fun aFitsZoomRange() {
        assertEquals(16.0 to 10.0, m.fitZoomRange(fit(16.0), currentZoom = 12.0)) // may go out to the range's floor
        assertEquals(12.0 to 10.0, m.fitZoomRange(fit(null), currentZoom = 12.0)) // no preference: the current zoom
        assertEquals(18.0 to 10.0, m.fitZoomRange(fit(null), currentZoom = 20.0)) // clamped into the range
        assertEquals(16.0 to 14.5, m.fitZoomRange(fit(16.0, maxOut = 1.5), currentZoom = 12.0)) // at most maxOut below preferred
        assertEquals(11.0 to 10.0, m.fitZoomRange(fit(11.0, maxOut = 3.0), currentZoom = 12.0)) // never below min
    }

    @Test fun aFitsMarginsAndEndZoom() {
        assertEquals(24.0 to 24.0, m.fitMargins(Box(0.0, 0.0, 400.0, 600.0), 24.0))
        assertEquals(20.0 to 24.0, m.fitMargins(Box(0.0, 0.0, 80.0, 600.0), 24.0)) // a quarter of a narrow band
        assertEquals(15.0, m.fitZoom(preferred = 16.0, fittedZoom = 15.0, min = 10.0, max = 18.0), 0.0)
        assertEquals(16.0, m.fitZoom(preferred = 16.0, fittedZoom = 17.5, min = 10.0, max = 18.0), 0.0) // never closer than preferred
        assertEquals(12.0, m.fitZoom(preferred = 16.0, fittedZoom = 9.0, min = 12.0, max = 18.0), 0.0) // within range
    }
}
