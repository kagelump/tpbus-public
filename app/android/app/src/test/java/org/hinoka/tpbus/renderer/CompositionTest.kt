package org.hinoka.tpbus.renderer

import org.hinoka.tpbus.renderer.CompositionGate.Step
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.tan

class CompositionGateTest {
    @Test fun overlayIsDrawnForEachMatchedMapBuffer() {
        val gate = CompositionGate()
        assertEquals(Step.LATCH, gate.mapQueued())
        assertEquals(1, gate.takeQueuedMaps())
        assertEquals(Step.OVERLAY, gate.latched(true))
        assertEquals(Step.NONE, gate.overlayDone())
    }

    @Test fun mapBuffersWaitWhileAnOverlayIsOutstandingAndOnlyTheNewestIsUsed() {
        val gate = CompositionGate()
        gate.mapQueued(); gate.takeQueuedMaps()
        assertEquals(Step.OVERLAY, gate.latched(true))
        // The latched texture must not change under the overlay being drawn for it.
        assertEquals(Step.NONE, gate.mapQueued())
        assertEquals(Step.NONE, gate.mapQueued())
        assertEquals(Step.NONE, gate.overlayChanged())
        assertEquals(Step.LATCH, gate.overlayDone())
        assertEquals(2, gate.takeQueuedMaps())
        assertEquals(Step.OVERLAY, gate.latched(true))
        // The pending tick is folded into the overlay drawn for the new buffer.
        assertEquals(Step.NONE, gate.overlayDone())
    }

    @Test fun overlayTicksReuseTheLatchedMapWithoutLatching() {
        val gate = CompositionGate()
        gate.mapQueued(); gate.takeQueuedMaps(); gate.latched(true); gate.overlayDone()
        assertEquals(Step.OVERLAY, gate.overlayChanged())
        assertEquals(Step.NONE, gate.overlayChanged()) // Coalesced while outstanding.
        assertEquals(Step.OVERLAY, gate.overlayDone())
        assertEquals(Step.NONE, gate.overlayDone())
    }

    @Test fun unstampedBuffersNeverComposite() {
        val gate = CompositionGate()
        assertEquals(Step.NONE, gate.overlayChanged()) // Nothing latched yet.
        gate.mapQueued(); gate.takeQueuedMaps()
        assertEquals(Step.NONE, gate.latched(false))
        assertEquals(Step.NONE, gate.overlayChanged())
        gate.mapQueued(); gate.takeQueuedMaps()
        assertEquals(Step.OVERLAY, gate.latched(true))
    }
}

class StampedCameraTest {
    private val w = 400.0
    private val h = 800.0
    private val zoom = 16.0
    private val lat = 25.0478
    private val lon = 121.5170

    private fun world(lat: Double, lon: Double): Pair<Double, Double> {
        val size = 512 * 2.0.pow(zoom)
        val m = ln(tan(PI / 4 + Math.toRadians(lat) / 2))
        return (lon / 360 + .5) * size to (.5 - m / (2 * PI)) * size
    }

    /** Flat, north-up camera centred on (lat, lon): a column-major world-px to clip matrix. */
    private fun flat(): StampedCamera {
        val (cx, cy) = world(lat, lon)
        val d = DoubleArray(StampedCamera.FIELDS)
        d[0] = 2 / w; d[12] = -2 * cx / w
        d[5] = -2 / h; d[13] = 2 * cy / h
        d[10] = 1.0; d[15] = 1.0
        d[16] = w; d[17] = h; d[18] = zoom; d[19] = 30.0; d[20] = Math.toRadians(55.0); d[21] = lat; d[22] = lon
        return StampedCamera(d)
    }

    @Test fun projectsIntoViewportDp() {
        val cam = flat()
        val out = DoubleArray(2)
        assertTrue(cam.project(lat, lon, out))
        assertEquals(w / 2, out[0], 1e-6)
        assertEquals(h / 2, out[1], 1e-6)
        // 100 world px east and north of centre is 100 dp right and up on screen.
        val (cx, cy) = world(lat, lon)
        val size = 512 * 2.0.pow(zoom)
        val east = (cx + 100) / size * 360 - 180
        val north = Math.toDegrees(2 * kotlin.math.atan(kotlin.math.exp((.5 - (cy - 100) / size) * 2 * PI)) - PI / 2)
        assertTrue(cam.project(north, east, out))
        assertEquals(w / 2 + 100, out[0], 1e-6)
        assertEquals(h / 2 - 100, out[1], 1e-6)
    }

    @Test fun exposesCameraAxesInDegrees() {
        val cam = flat()
        assertEquals(30.0, cam.bearing, 0.0)
        assertEquals(55.0, cam.tilt, 1e-9)
        assertEquals(zoom, cam.zoom, 0.0)
    }

    @Test fun pointsBehindTheCameraAreRejected() {
        val d = DoubleArray(StampedCamera.FIELDS)
        d[15] = -1.0
        assertFalse(StampedCamera(d).project(lat, lon, DoubleArray(2)))
    }

    @Test fun metresPerDpMatchesMapLibreAt512PxTiles() {
        val d = DoubleArray(StampedCamera.FIELDS)
        assertEquals(78271.517, StampedCamera(d).metresPerDp(0.0), 1e-3) // zoom 0
    }

    @Test fun fitsOnlyTheViewportItWasRenderedFor() {
        val cam = flat()
        assertTrue(cam.fits(1200, 2400, 3f))
        assertTrue(cam.fits(1202, 2398, 3f))
        assertFalse(cam.fits(1200, 2200, 3f))
    }
}
