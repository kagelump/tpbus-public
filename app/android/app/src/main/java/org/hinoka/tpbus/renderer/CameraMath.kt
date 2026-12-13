package org.hinoka.tpbus.renderer

/**
 * RendererCamera's arithmetic, free of MapLibre and Android so it is tested on the JVM (CameraMathTest): the two pitch stops, the wire's
 * longitude and tilt, map padding in pixels, and a fit's zoom range and margins.
 */
internal object CameraMath {
    /** The v1 pitch axis has two stops: tilted is 55°, flat is 0°. */
    const val TILTED_DEG = 55.0
    /** At or past this pitch the camera reads as tilted (halfway between the stops). */
    const val TILT_THRESHOLD_DEG = 27.5

    fun pitch(tilt: String) = if (tilt == "tilted") TILTED_DEG else 0.0
    fun tiltName(pitchDeg: Double) = if (pitchDeg >= TILT_THRESHOLD_DEG) "tilted" else "flat"

    /** Where a pitch gesture settles when the fingers lift: the nearer stop, or flat in low-power mode. */
    fun releasedPitch(pitchDeg: Double, low: Boolean) = if (!low && pitchDeg >= TILT_THRESHOLD_DEG) TILTED_DEG else 0.0

    /** A longitude in [-180, 180), as the wire carries it (MapLibre's can run past ±180 after panning across the antimeridian). */
    fun wrapLongitude(lon: Double) = (((lon + 180) % 360) + 360) % 360 - 180

    /** MapLibre's padding (left, top, right, bottom, in pixels) for insets in points. */
    fun padding(insets: Insets, density: Float) =
        doubleArrayOf(insets.left, insets.top, insets.right, insets.bottom).map { it * density }.toDoubleArray()

    /** The insets (points) a MapLibre padding (pixels) stands for, or null when it is not one. */
    fun insetsOf(padding: DoubleArray?, density: Float): Insets? =
        if (padding != null && padding.size == 4) Insets(padding[1] / density, padding[2] / density, padding[3] / density, padding[0] / density)
        else null

    /** A fit's preferred zoom (its own, else the current one, within its range) and the lowest zoom it may go out to. */
    fun fitZoomRange(fit: Fit, currentZoom: Double): Pair<Double, Double> {
        val preferred = (fit.preferred ?: currentZoom).coerceIn(fit.min, fit.max)
        return preferred to maxOf(fit.min, preferred - (fit.maxOut ?: (fit.max - fit.min)))
    }

    /** A fit's margins inside the visible band, never more than a quarter of it on either axis. */
    fun fitMargins(band: Box, margin: Double) = margin.coerceAtMost(band.w / 4) to margin.coerceAtMost(band.h / 4)

    /** The zoom a fit ends at: no closer than preferred, and within its range. */
    fun fitZoom(preferred: Double, fittedZoom: Double, min: Double, max: Double) = minOf(preferred, fittedZoom).coerceIn(min, max)
}
