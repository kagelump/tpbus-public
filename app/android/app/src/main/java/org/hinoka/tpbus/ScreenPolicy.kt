package org.hinoka.tpbus

import android.content.pm.ActivityInfo
import android.util.DisplayMetrics
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** How the app follows the device's screen and text settings (MainActivity). */
object ScreenPolicy {
    /** Android's own line between a phone and a large screen: the display's shorter side, in dp. */
    private const val LARGE_SCREEN_DP = 600

    /**
     * Phones stay in portrait; tablets, unfolded foldables and external displays rotate. Not a manifest `screenOrientation`, which holds a
     * tablet too up to Android 15 (from 16 on, Android ignores it on a large screen).
     *
     * The size is the whole display's, not the window's, so a tablet in split screen is still a tablet. A larger Display size setting makes
     * every dp bigger, so a small tablet would shrink into a phone: the density it was built with counts too.
     */
    @JvmStatic
    fun orientation(display: DisplayMetrics) =
        orientation(display.widthPixels, display.heightPixels, display.densityDpi, DisplayMetrics.DENSITY_DEVICE_STABLE)

    internal fun orientation(widthPx: Int, heightPx: Int, densityDpi: Int, builtDensityDpi: Int): Int {
        val dpi = min(densityDpi, builtDensityDpi)
        val shorterDp = min(widthPx, heightPx) * DisplayMetrics.DENSITY_DEFAULT / max(dpi, 1)
        return if (shorterDp >= LARGE_SCREEN_DP) ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
    }

    /** The WebView's text zoom (percent) for Android's font size setting. */
    @JvmStatic
    fun textZoom(fontScale: Float) = (fontScale * 100).roundToInt()
}
