package org.hinoka.tpbus.renderer

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.tan

/**
 * Camera the overlay draws with. In the composite it is the exact camera MapLibre used for the latched
 * map buffer, so overlay and map pixels share one transform. Screen units are logical pixels (dp).
 */
internal interface FrameCamera {
    val widthDp: Double
    val heightDp: Double
    val zoom: Double
    val bearing: Double
    /** Degrees. */
    val tilt: Double
    /** Writes the viewport position of [lat],[lon] into [out]; returns false when it is behind the camera. */
    fun project(lat: Double, lon: Double, out: DoubleArray): Boolean
    fun metresPerDp(lat: Double): Double
}

/** Camera recorded by app/native/frame-stamp (layout in FrameStamp.FIELDS) for one rendered buffer. */
internal class StampedCamera(private val d: DoubleArray) : FrameCamera {
    init { require(d.size == FIELDS) }

    override val widthDp get() = d[16]
    override val heightDp get() = d[17]
    override val zoom get() = d[18]
    override val bearing get() = d[19]
    override val tilt get() = Math.toDegrees(d[20])
    private val world get() = TILE_SIZE * 2.0.pow(zoom)

    override fun project(lat: Double, lon: Double, out: DoubleArray): Boolean {
        val mercator = ln(tan(PI / 4 + Math.toRadians(lat.coerceIn(-MAX_LAT, MAX_LAT)) / 2))
        val x = (lon / 360 + .5) * world
        val y = (.5 - mercator / (2 * PI)) * world
        val w = d[3] * x + d[7] * y + d[15]
        if (w <= 1e-9) return false
        val clipX = (d[0] * x + d[4] * y + d[12]) / w
        val clipY = (d[1] * x + d[5] * y + d[13]) / w
        out[0] = (1 + clipX) / 2 * widthDp
        out[1] = (1 - clipY) / 2 * heightDp
        return true
    }

    override fun metresPerDp(lat: Double) = cos(Math.toRadians(lat)) * 2 * PI * EARTH_RADIUS / world

    /** Whether this buffer was rendered for a viewport of [widthPx] x [heightPx] (within one dp). */
    fun fits(widthPx: Int, heightPx: Int, density: Float) =
        kotlin.math.abs(widthDp * density - widthPx) <= density && kotlin.math.abs(heightDp * density - heightPx) <= density

    companion object {
        const val FIELDS = 23
        private const val TILE_SIZE = 512.0
        private const val EARTH_RADIUS = 6378137.0
        private const val MAX_LAT = 85.051128779806
    }
}

/**
 * Pairing protocol between map buffers and overlay draws, run on the compositor thread. At most one
 * overlay draw is outstanding, and it is always for the currently latched map buffer: a new map
 * buffer is not latched until that overlay has been composited, so a composite never mixes cameras.
 * Overlay-only ticks reuse the latched buffer and never ask MapLibre to render.
 */
internal class CompositionGate {
    enum class Step { NONE, LATCH, OVERLAY }

    private var awaitingOverlay = false
    private var queuedMaps = 0
    private var queuedTick = false
    private var paired = false

    /** A new map buffer is queued on the input SurfaceTexture. */
    fun mapQueued(): Step { queuedMaps++; return next() }

    /** The overlay content changed (bus, signal, scene) and needs a composite with the latched map. */
    fun overlayChanged(): Step { queuedTick = true; return next() }

    /** Number of queued buffers to latch for a [Step.LATCH]; the newest one wins. */
    fun takeQueuedMaps(): Int = queuedMaps.also { queuedMaps = 0 }

    /** Result of latching: with no matching stamp the old composite stays on screen until one matches. */
    fun latched(matched: Boolean): Step {
        paired = matched
        if (matched) queuedTick = true
        return next()
    }

    /** The overlay requested by [Step.OVERLAY] was composited (or dropped). */
    fun overlayDone(): Step { awaitingOverlay = false; return next() }

    private fun next(): Step = when {
        awaitingOverlay -> Step.NONE
        queuedMaps > 0 -> Step.LATCH
        queuedTick && paired -> { queuedTick = false; awaitingOverlay = true; Step.OVERLAY }
        else -> Step.NONE
    }
}
