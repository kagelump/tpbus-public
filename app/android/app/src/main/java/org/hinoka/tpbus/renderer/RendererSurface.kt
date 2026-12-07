package org.hinoka.tpbus.renderer

import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.MotionEvent
import android.view.TextureView
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import org.hinoka.tpbus.MainActivity
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.maps.MapLibreMapOptions
import org.maplibre.android.maps.MapView
import kotlin.math.hypot

/**
 * Private composition + touch routing. MapLibre renders off screen; [Compositor] presents map and
 * [TransitOverlay] together in one output buffer. Replace this without changing renderer API messages.
 */
internal class RendererSurface(
    private val activity: MainActivity,
    private val web: WebView,
    initial: CameraAxes,
    val overlay: TransitOverlay,
    private val accepts: (Float, Float) -> Boolean,
    private val onTouch: (Boolean) -> Unit,
    private val resolveTap: (Float, Float) -> (() -> Unit)?,
    private val showPress: (Float, Float) -> Unit,
    private val hidePress: () -> Unit,
    private val doubleTap: () -> Unit,
    private val doubleTapEnabled: () -> Boolean,
    compositionFailed: () -> Unit,
) {
    private val parent = web.parent as ViewGroup
    private val webBackground = web.background
    private val root = FrameLayout(activity)
    val mapView = MapView(activity, MapLibreMapOptions.createFromAttributes(activity, null)
        .textureMode(true).foregroundLoadColor(Color.TRANSPARENT).logoEnabled(false).compassEnabled(false)
        .attributionEnabled(true).attributionGravity(Gravity.BOTTOM or Gravity.LEFT)
        .localIdeographFontFamily("sans-serif")
        .camera(CameraPosition.Builder().target(requireNotNull(initial.center).latLng()).zoom(requireNotNull(initial.zoom))
            .bearing(requireNotNull(initial.bearing)).tilt(if (initial.tilt == "tilted") 55.0 else 0.0).build()))
    private val output = TextureView(activity)
    val compositor: Compositor
    private val location = IntArray(2)
    private val touchSlop = ViewConfiguration.get(activity).scaledTouchSlop
    private val doubleSlop = ViewConfiguration.get(activity).scaledDoubleTapSlop
    private val doubleTimeout = ViewConfiguration.getDoubleTapTimeout().toLong()
    private val main = Handler(Looper.getMainLooper())
    private var landedPress = false
    private val clearPress = Runnable { landedPress = false; hidePress() }
    private val confirmation = TapConfirmation<() -> Unit>(doubleTimeout,
        { task, at -> main.postAtTime(task, at) }, { main.removeCallbacks(it) },
        { action ->
            landedPress = true
            main.removeCallbacks(clearPress)
            main.postDelayed(clearPress, 300)
            action()
        })
    private var secondTap = false
    private var running = false
    private var routed = false
    private var consumedStream = false
    private var tap = false
    private var downX = 0f
    private var downY = 0f
    private var lastTapUp: Long? = null
    private var lastX = 0f
    private var lastY = 0f
    private var lastEvent: MotionEvent? = null

    init {
        root.visibility = View.INVISIBLE
        root.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        root.addView(mapView, FrameLayout.LayoutParams(-1, -1))
        root.addView(output, FrameLayout.LayoutParams(-1, -1))
        compositor = Compositor(mapView.renderView as TextureView, output, activity.resources.displayMetrics.density,
            overlay::draw, compositionFailed)
        overlay.requestFrame = compositor::overlayChanged
        parent.addView(root, parent.indexOfChild(web), ViewGroup.LayoutParams(-1, -1))
        web.setBackgroundColor(Color.TRANSPARENT)
        // The GLES TextureView renderer only renders when the map is dirty (and rejects setRenderingRefreshMode).
        mapView.onCreate(null)
        activity.setRendererTouchRouter(::touch)
    }

    fun setRunning(on: Boolean) {
        if (running == on) return
        running = on
        if (on) {
            root.visibility = View.VISIBLE
            root.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
            compositor.setActive(true)
            mapView.onStart()
            mapView.onResume()
        } else {
            cancelTouches()
            // Stop accepting composite work first so nothing is swapped once obscured (Phase A).
            compositor.setActive(false)
            mapView.onPause()
            // TextureView can issue frames after hide/onPause alone (Phase A).
            mapView.onStop()
            root.visibility = View.INVISIBLE
            root.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
    }

    fun dispose() {
        setRunning(false)
        activity.setRendererTouchRouter(null)
        mapView.onDestroy()
        parent.removeView(root)
        web.background = webBackground
    }

    fun confirmSingleTap() = confirmation.confirmedByMap()

    private fun releasePress() {
        main.removeCallbacks(clearPress)
        landedPress = false
        hidePress()
    }

    fun cancelTouches(keepLandedPress: Boolean = false) {
        tap = false
        lastTapUp = null
        confirmation.cancel()
        if (!keepLandedPress || !landedPress) releasePress()
        if (routed) {
            routed = false
            lastEvent?.let {
                it.action = MotionEvent.ACTION_CANCEL
                mapView.dispatchTouchEvent(it)
            }
            onTouch(false)
        }
        lastEvent?.recycle()
        lastEvent = null
    }

    private fun touch(event: MotionEvent): Boolean {
        root.getLocationInWindow(location)
        val x = event.x - location[0]
        val y = event.y - location[1]
        val action = event.actionMasked
        if (action == MotionEvent.ACTION_DOWN) {
            confirmation.cancel()
            releasePress()
            consumedStream = running && x in 0f..root.width.toFloat() && y in 0f..root.height.toFloat() && accepts(x, y)
            routed = consumedStream
            secondTap = routed && doubleTapEnabled() && lastTapUp?.let {
                event.eventTime - it <= doubleTimeout && hypot(x - lastX, y - lastY) <= doubleSlop
            } == true
            lastTapUp = null
            if (routed) {
                tap = true
                downX = x
                downY = y
                onTouch(true)
                if (!secondTap) {
                    showPress(x, y)
                    main.postDelayed(clearPress, 900)
                }
            }
        }
        if (!consumedStream) return false
        if (!routed) return true
        val copy = MotionEvent.obtain(event)
        copy.offsetLocation(-location[0].toFloat(), -location[1].toFloat())
        if (action == MotionEvent.ACTION_POINTER_DOWN || action == MotionEvent.ACTION_CANCEL ||
            action == MotionEvent.ACTION_MOVE && hypot(x - downX, y - downY) > touchSlop
        ) {
            if (tap) releasePress()
            tap = false
        }
        var immediate: (() -> Unit)? = null
        if (action == MotionEvent.ACTION_UP) {
            val waitsForZoom = doubleTapEnabled()
            if (tap && event.eventTime - event.downTime < ViewConfiguration.getLongPressTimeout() &&
                hypot(x - downX, y - downY) <= touchSlop && accepts(x, y)
            ) {
                if (waitsForZoom) {
                    // MapLibre receives the full touch stream and confirms the tap only if zoom lost.
                    // Keep the nearby second-tap hint for camera ownership; quick-zoom owns via onScaleBegin.
                    if (secondTap) doubleTap()
                    else {
                        lastTapUp = event.eventTime
                        lastX = x
                        lastY = y
                    }
                    resolveTap(x, y)?.let { confirmation.up(it, event.eventTime, true) }
                } else {
                    immediate = resolveTap(x, y)
                }
            } else if (tap) releasePress()
        }
        mapView.dispatchTouchEvent(copy)
        lastEvent?.recycle()
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            copy.recycle()
            lastEvent = null
            routed = false
            consumedStream = false
            onTouch(false)
            immediate?.let { confirmation.up(it, event.eventTime, false) }
        } else lastEvent = copy
        return true
    }
}
