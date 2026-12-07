package org.hinoka.tpbus.renderer

import android.graphics.PointF
import android.os.Handler
import org.json.JSONArray
import org.json.JSONObject
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.gestures.MoveGestureDetector
import org.maplibre.android.gestures.RotateGestureDetector
import org.maplibre.android.gestures.ShoveGestureDetector
import org.maplibre.android.gestures.StandardScaleGestureDetector
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.geojson.MultiPoint
import kotlin.math.roundToInt

/** Execution and terminal events only. Camera intent and sticky follow preferences stay in the app. */
internal class RendererCamera(
    private val generation: Long,
    initial: CameraAxes,
    private val density: Float,
    private val main: Handler,
    private val emit: (JSONObject) -> Unit,
    private val scene: () -> Scene,
    private val watchState: () -> List<JSONObject>,
    private val moved: () -> Unit,
    private val insetChanged: () -> Unit,
    private val store: (Long, CameraAxes) -> Unit,
) {
    private var map: MapLibreMap? = null
    private var live = initial
    private var latestInsets: Insets? = null
    private val commandIds = HashSet<String>()
    private var pending: CameraRequest? = null
    private var active: CameraRequest? = null
    private var gesture: Gesture? = null
    private var gestureSeq = 0
    private var contact = false
    private var reduced = false
    private var low = false
    private var enabled = false
    private var mapIdle = true

    private data class Gesture(val id: String, val context: Long, val axes: LinkedHashSet<Axis>)
    val isMoving get() = gesture != null || active != null || !mapIdle

    fun attach(m: MapLibreMap) {
        map = m
        m.setMaxPitchPreference(55.0)
        m.addOnMoveListener(object : MapLibreMap.OnMoveListener {
            override fun onMoveBegin(detector: MoveGestureDetector) = own(Axis.CENTER)
            override fun onMove(detector: MoveGestureDetector) = Unit
            override fun onMoveEnd(detector: MoveGestureDetector) = Unit
        })
        m.addOnScaleListener(object : MapLibreMap.OnScaleListener {
            override fun onScaleBegin(detector: StandardScaleGestureDetector) = own(Axis.ZOOM)
            override fun onScale(detector: StandardScaleGestureDetector) = Unit
            override fun onScaleEnd(detector: StandardScaleGestureDetector) = Unit
        })
        m.addOnRotateListener(object : MapLibreMap.OnRotateListener {
            override fun onRotateBegin(detector: RotateGestureDetector) = own(Axis.BEARING)
            override fun onRotate(detector: RotateGestureDetector) = Unit
            override fun onRotateEnd(detector: RotateGestureDetector) = Unit
        })
        m.addOnShoveListener(object : MapLibreMap.OnShoveListener {
            override fun onShoveBegin(detector: ShoveGestureDetector) = own(Axis.TILT)
            override fun onShove(detector: ShoveGestureDetector) = Unit
            override fun onShoveEnd(detector: ShoveGestureDetector) = Unit
        })
        m.addOnCameraMoveStartedListener { mapIdle = false }
        m.addOnCameraMoveListener { moved() }
        m.addOnCameraIdleListener {
            mapIdle = true
            moved()
            if (!contact) endGesture()
        }
        applyEnvironment()
    }

    fun setEnvironment(running: Boolean, low: Boolean, reduced: Boolean) {
        val changed = this.low != low || this.reduced != reduced
        enabled = running
        this.low = low
        this.reduced = reduced
        if (!running) interruptAll()
        else if (changed && (low || reduced)) interruptAll()
        applyEnvironment()
    }

    private fun applyEnvironment() {
        val m = map ?: return
        val s = scene()
        val p = s.interaction
        m.uiSettings.apply {
            isScrollGesturesEnabled = enabled && p.pan
            isZoomGesturesEnabled = enabled && p.zoom
            isRotateGesturesEnabled = enabled && p.rotate
            isTiltGesturesEnabled = enabled && p.pitch && !low
            isDoubleTapGesturesEnabled = enabled && p.doubleTap && p.zoom
            isQuickZoomGesturesEnabled = isDoubleTapGesturesEnabled
            val iconMargin = (8 * density).roundToInt()
            val aboveChrome = (maxOf(8.0, (latestInsets ?: s.viewport.insets).bottom - 16) * density).roundToInt()
            if (attributionMarginLeft != iconMargin || attributionMarginBottom != aboveChrome)
                setAttributionMargins(iconMargin, 0, iconMargin, aboveChrome)
            isFlingVelocityAnimationEnabled = !reduced
            isRotateVelocityAnimationEnabled = !reduced
            isScaleVelocityAnimationEnabled = !reduced
            focalPoint = if (p.anchor) {
                val band = s.viewport.band(latestInsets ?: s.viewport.insets)
                PointF((band.x + band.w / 2).toFloat() * density, (band.y + band.h / 2).toFloat() * density)
            } else null
        }
        val desired = latestInsets ?: s.viewport.insets
        if (enabled && active == null && gesture == null) {
            val before = m.cameraPosition
            val nextPad = padding(desired)
            val paddingChanged = before.padding?.contentEquals(nextPad) != true
            if (paddingChanged || (low && before.tilt != 0.0)) {
                if (paddingChanged) insetChanged()
                m.moveCamera(CameraUpdateFactory.newCameraPosition(CameraPosition.Builder(before)
                    .padding(nextPad).tilt(if (low) 0.0 else before.tilt).build()))
            }
        }
    }

    fun viewportChanged() {
        latestInsets = scene().viewport.insets
        applyEnvironment()
    }

    fun contactStarted() { contact = true }
    fun contactEnded() {
        contact = false
        // The detector can start inertia during ACTION_UP. Let its move callbacks run first.
        main.post { if (mapIdle && !contact) endGesture() }
    }

    fun doubleTap() = own(Axis.ZOOM)

    private fun own(axis: Axis) {
        if (!enabled || !contact) return
        val g = gesture
        if (g == null) {
            val started = Gesture("gesture-$generation-${++gestureSeq}", scene().context, linkedSetOf(axis))
            gesture = started
            gestureEvent("cameraGestureStarted", started)
            active?.let { finish(it, "interrupted") }
        } else if (g.axes.add(axis)) gestureEvent("cameraGestureAxesChanged", g)
    }
    private fun gestureEvent(kind: String, g: Gesture) {
        val cp = checkpoint(g.context)
        if (kind == "cameraGestureEnded") store(g.context, current())
        emit(json("kind" to kind, "generation" to generation, "contextEpoch" to g.context, "gestureId" to g.id,
            "axes" to JSONArray(g.axes.map { it.wire }), "checkpoint" to cp))
    }

    private fun endGesture() {
        val g = gesture ?: return
        gesture = null
        val m = map
        // The v1 pitch axis has only two stops even when a scene explicitly enables a pitch gesture.
        if (Axis.TILT in g.axes && m != null) {
            val pos = m.cameraPosition
            val pitch = if (!low && pos.tilt >= 27.5) 55.0 else 0.0
            if (pos.tilt != pitch) m.moveCamera(CameraUpdateFactory.newCameraPosition(CameraPosition.Builder(pos).tilt(pitch).build()))
        }
        gestureEvent("cameraGestureEnded", g)
        applyEnvironment()
    }

    fun request(request: CameraRequest) {
        if (request.generation != generation || !commandIds.add(request.id)) return
        if (request.context != scene().context || !enabled || gesture != null) {
            finish(request, "rejected")
            return
        }
        pending?.let { finish(it, "superseded") }
        active?.let { finish(it, "superseded") }
        pending = request
        drain()
    }

    fun reject(id: String, context: Long) {
        if (!commandIds.add(id)) return
        finish(CameraRequest(id, generation, context, null, null, null, 0), "rejected")
    }

    fun drain() {
        val m = map ?: return
        if (scene().viewport.width <= 0 || scene().viewport.height <= 0) return
        val cmd = pending ?: return
        pending = null
        val insets = cmd.insets ?: latestInsets ?: scene().viewport.insets
        val destination = runCatching { destination(m, cmd, insets) }.getOrElse { finish(cmd, "rejected"); return }
        val target = CameraUpdateFactory.newCameraPosition(destination)
        active = cmd
        if (destination.padding?.let { m.cameraPosition.padding?.contentEquals(it) != true } == true) insetChanged()
        latestInsets = insets
        val callback = object : MapLibreMap.CancelableCallback {
            override fun onFinish() { if (active === cmd) finish(cmd, "completed") }
            override fun onCancel() {
                // MapLibre can cancel the animation inside its detector, before it reports the owning axis.
                main.post { if (active === cmd) finish(cmd, "interrupted") }
            }
        }
        if (reduced || cmd.durationMs == 0) {
            m.moveCamera(target)
            if (active === cmd) finish(cmd, "completed")
        } else m.easeCamera(target, cmd.durationMs, callback)
    }

    fun cancel(id: String) {
        if (pending?.id == id) pending?.let { finish(it, "interrupted") }
        if (active?.id == id) {
            active?.let { finish(it, "interrupted") }
            map?.cancelTransitions()
        }
    }

    fun interruptAll() {
        pending?.let { finish(it, "interrupted") }
        active?.let { finish(it, "interrupted") }
        map?.cancelAllVelocityAnimations()
        map?.cancelTransitions()
        mapIdle = true
        contact = false
        endGesture()
    }

    private fun finish(cmd: CameraRequest, outcome: String) {
        if (pending === cmd) pending = null
        if (active === cmd) active = null
        val cp = if (outcome == "rejected") null else checkpoint(cmd.context)
        if (cp != null) store(cmd.context, current())
        emit(json("kind" to "cameraCommandEnded", "generation" to generation, "contextEpoch" to cmd.context,
            "commandId" to cmd.id, "outcome" to outcome, "checkpoint" to cp))
        if (outcome == "completed") applyEnvironment()
    }

    private fun current(): CameraAxes {
        val p = map?.cameraPosition ?: return live
        val c = p.target ?: return live
        return CameraAxes(Geo(((c.longitude + 540) % 360) - 180, c.latitude), p.zoom, p.bearing, if (p.tilt >= 27.5) "tilted" else "flat")
            .also { live = it }
    }

    fun band(): Box {
        val view = scene().viewport
        val p = map?.cameraPosition?.padding
        return view.band(if (p != null && p.size == 4) Insets(p[1] / density, p[2] / density, p[3] / density, p[0] / density)
            else latestInsets ?: view.insets)
    }

    private fun checkpoint(context: Long): JSONObject {
        val a = current()
        val b = band()
        val points = if (b.w > 0 && b.h > 0) map?.projection?.let { pr ->
            listOf(b.x to b.y, b.x + b.w to b.y, b.x to b.y + b.h, b.x + b.w to b.y + b.h)
                .map { (x, y) -> pr.fromScreenLocation(PointF(x.toFloat() * density, y.toFloat() * density)) }
                .filter { it.longitude.isFinite() && it.latitude.isFinite() }
        } else null
        val bounds = points?.takeIf { it.isNotEmpty() }?.let {
            json("west" to it.minOf { p -> p.longitude }, "east" to it.maxOf { p -> p.longitude },
                "south" to it.minOf { p -> p.latitude }, "north" to it.maxOf { p -> p.latitude })
        }
        return json("contextEpoch" to context, "axes" to a.json(), "visibleBounds" to bounds,
            "watches" to JSONArray(watchState()))
    }

    private fun destination(map: MapLibreMap, request: CameraRequest, insets: Insets): CameraPosition {
        val cur = map.cameraPosition
        val axis = request.axes
        val fit = request.fit
        val builder = CameraPosition.Builder(cur).padding(padding(insets))
        if (axis != null) {
            axis.center?.let { builder.target(it.latLng()) }
            axis.zoom?.let { builder.zoom(it.coerceIn(map.minZoomLevel, map.maxZoomLevel)) }
            axis.bearing?.let { builder.bearing(it) }
            builder.tilt(if (low) 0.0 else axis.tilt?.let(::pitch) ?: cur.tilt)
        } else if (fit != null) {
            val bearing = if (Axis.BEARING in fit.axes) fit.bearing ?: cur.bearing else cur.bearing
            val pitch = if (low) 0.0 else if (Axis.TILT in fit.axes) fit.tilt?.let(::pitch) ?: cur.tilt else cur.tilt
            val preferred = (fit.preferred ?: cur.zoom).coerceIn(fit.min, fit.max)
            val min = maxOf(fit.min, preferred - (fit.maxOut ?: (fit.max - fit.min)))
            val band = scene().viewport.band(insets)
            require(band.w > 0 && band.h > 0)
            val mx = fit.margin.coerceAtMost(band.w / 4)
            val my = fit.margin.coerceAtMost(band.h / 4)
            // SDK computes with this full padding; the camera update installs the endpoint insets once.
            val fitPadding = padding(Insets(insets.top + my, insets.right + mx, insets.bottom + my, insets.left + mx)).map(Double::roundToInt).toIntArray()
            fun candidate(points: List<Geo>): CameraPosition? {
                val unique = points.distinct()
                if (unique.isEmpty()) return null
                if (unique.size == 1) return CameraPosition.Builder(cur).target(unique.single().latLng()).zoom(preferred).build()
                return map.getCameraForGeometry(MultiPoint.fromLngLats(unique.map(Geo::point)), fitPadding, bearing, pitch)
            }
            val all = candidate(fit.all)
            val chosen = if (all == null || all.zoom < min) candidate(fit.required) ?: all else all
            require(chosen != null)
            if (Axis.CENTER in fit.axes) chosen.target?.let { builder.target(it) }
            if (Axis.ZOOM in fit.axes) builder.zoom(minOf(preferred, chosen.zoom).coerceIn(min, fit.max))
            builder.bearing(bearing).tilt(pitch)
        }
        return builder.build()
    }

    private fun padding(insets: Insets) = doubleArrayOf(insets.left, insets.top, insets.right, insets.bottom).map { it * density }.toDoubleArray()
    private fun pitch(tilt: String) = if (tilt == "tilted") 55.0 else 0.0
}

internal fun CameraAxes.json() = json("center" to center?.json(), "zoom" to zoom, "bearingDeg" to bearing, "tilt" to tilt)
