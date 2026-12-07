package org.hinoka.tpbus.renderer

import org.junit.Assert.assertEquals
import org.junit.Test

class TapConfirmationTest {
    private val delivered = mutableListOf<String>()
    private val queued = mutableMapOf<Runnable, Long>()
    private val taps = TapConfirmation<String>(300, { task, at -> queued[task] = at },
        { queued.remove(it) }, { delivered += it })

    private fun advanceTo(now: Long) {
        queued.filterValues { it <= now }.keys.forEach {
            queued.remove(it)
            it.run()
        }
    }

    @Test fun singleTapWaitsForBothMapLibreAndTheTouchUpDeadline() {
        taps.up("stop", 100, waitsForZoom = true)
        taps.confirmedByMap()
        advanceTo(399)
        assertEquals(emptyList<String>(), delivered)
        advanceTo(400)
        taps.confirmedByMap()
        advanceTo(500)
        assertEquals(listOf("stop"), delivered)
    }

    @Test fun doubleTapOrQuickZoomWithoutMapConfirmationNeverEmits() {
        taps.up("first stop", 100, waitsForZoom = true)
        taps.cancel() // second down
        taps.up("second stop", 210, waitsForZoom = true)
        advanceTo(1000)
        assertEquals(emptyList<String>(), delivered)
    }

    @Test fun newContactOrRendererCancellationDropsAnAlreadyConfirmedTap() {
        taps.up("old context", 100, waitsForZoom = true)
        taps.confirmedByMap()
        taps.cancel()
        advanceTo(500)
        assertEquals(emptyList<String>(), delivered)
    }

    @Test fun zoomDisabledDispatchesOnTouchUpWithoutTheMapCallback() {
        taps.up("route stop", 100, waitsForZoom = false)
        taps.confirmedByMap()
        advanceTo(500)
        assertEquals(listOf("route stop"), delivered)
    }
}
