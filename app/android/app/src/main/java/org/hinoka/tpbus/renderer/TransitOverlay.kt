package org.hinoka.tpbus.renderer

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.graphics.RectF
import android.graphics.Typeface
import android.os.SystemClock
import android.os.Handler
import android.os.Looper
import org.maplibre.android.maps.MapLibreMap
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/**
 * Moving buses, signal heads, the rider and callouts. Drawn by [Compositor] on the UI thread with the
 * exact camera of the map buffer it is composited with; a redraw never calls MapView.requestRender or
 * modifies the MapLibre style.
 */
internal class TransitOverlay(context: Context, private val fleet: FleetStore, private val clock: RendererClock) {
    private val dp = context.resources.displayMetrics.density
    private val main = Handler(Looper.getMainLooper())
    private val projected = DoubleArray(2)
    private var cam: FrameCamera? = null
    private var width = 0f
    private var height = 0f
    /** Asks the compositor for a new overlay frame. */
    var requestFrame: () -> Unit = {}
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val path = Path()
    private val tick = Runnable { if (running) requestFrame() }
    private var map: MapLibreMap? = null
    private var scene: Scene? = null
    private lateinit var config: StyleConfig
    private var low = false
    private var reduced = false
    private var running = false
    private var sampleAt = Double.NEGATIVE_INFINITY
    private var lastFrame = 0L
    private var dirty = true
    private var vehicles = emptyList<Vehicle>()
    private var hits = emptyList<OverlayHit>()
    private var visibleVehicles = emptyMap<String, Geo>()
    private var callouts = emptyList<Callout>()
    var frames = 0L
    var motionTicks = 0L
    var afterDraw: (() -> Unit)? = null
    val visibleCount get() = visibleVehicles.size
    fun drawnVehicle(id: String) = visibleVehicles[id]
    private data class OverlayHit(val kind: String, val id: String, val area: RectF, val anchor: PointF)

    fun attach(map: MapLibreMap) { this.map = map }

    fun setScene(scene: Scene, config: StyleConfig, low: Boolean, reduced: Boolean, resample: Boolean) {
        if (!resample && this.scene == scene && this::config.isInitialized && this.config === config &&
            this.low == low && this.reduced == reduced) return
        if (this.scene?.transit?.callouts !== scene.transit.callouts) {
            callouts = scene.transit.callouts.sortedWith(compareByDescending<Callout> { it.priority }.thenBy { it.id })
        }
        this.scene = scene
        this.config = config
        this.low = low
        this.reduced = reduced
        dirty = dirty || resample
        if (running) cameraMoved()
    }

    fun setRunning(on: Boolean) {
        if (on == running) return
        running = on
        main.removeCallbacks(tick)
        if (on) {
            clock.reanchor()
            fleet.reanchor()
            dirty = true
            requestFrame()
        } else {
            hits = emptyList()
            visibleVehicles = emptyMap()
        }
    }

    /** Camera moves arrive as new map buffers, each composited with a fresh overlay; only re-arm ticks here. */
    fun cameraMoved() {
        if (!running) return
        val fps = if (low) config.lowFps else config.normalFps
        main.removeCallbacks(tick)
        val wait = (lastFrame + ceil(1000.0 / fps).toLong() - SystemClock.uptimeMillis()).coerceAtLeast(0)
        if (wait == 0L) requestFrame() else main.postDelayed(tick, wait)
    }

    fun hits(xPx: Float, yPx: Float): List<SemanticHit> {
        val x = xPx / dp
        val y = yPx / dp
        return hits.mapNotNull {
            if (it.area.contains(x, y)) SemanticHit.overlay(it.kind, it.id,
                hypot((x - it.anchor.x).toDouble(), (y - it.anchor.y).toDouble())) else null
        }
    }

    /** Draws onto a cleared canvas in physical pixels, using [camera] for every projection. */
    fun draw(canvas: Canvas, camera: FrameCamera) {
        map ?: return
        val s = scene ?: return
        if (!running) return
        cam = camera
        width = (camera.widthDp * dp).toFloat()
        height = (camera.heightDp * dp).toFloat()
        lastFrame = SystemClock.uptimeMillis()
        frames++
        val now = clock.now { fleet.reanchor(); dirty = true }
        val zoom = camera.zoom
        val hz = if (low) config.lowHz else if (fleet.focused) config.focusedHz else config.contextHz
        val period = maxOf(1000 / hz, if (reduced) 250.0 else 0.0)
        val expires = fleet.nextExpiry?.let { it <= now } == true
        val needsSample = fleet.canAnimate(now, zoom, config.minZoom) ||
            (sampleAt.isFinite() && fleet.canAnimate(sampleAt, zoom, config.minZoom))
        if (dirty || expires || (needsSample && now - sampleAt >= period - 1)) {
            sampleAt = now
            dirty = false
            vehicles = fleet.step(now)
            motionTicks++
        }
        val currentHits = ArrayList<OverlayHit>()
        val occupied = ArrayList<RectF>()
        val shown = HashMap<String, Geo>()
        val visibleSignals = ArrayList<Signal>()
        canvas.save()
        canvas.scale(dp, dp)
        for (head in s.signals) {
            val p = project(head.position)
            if (!onScreen(p, 36f)) continue
            val phase = head.phases.firstOrNull { it.until > now } ?: continue
            visibleSignals.add(head)
            val rect = signal(canvas, p, head, phase, now, camera.bearing)
            occupied.add(rect)
            currentHits.add(OverlayHit("signal", head.id, RectF(rect).apply { inset(-5f, -5f) }, p))
        }
        rider(canvas, s.rider, camera.bearing)
        // Stable role ordering puts focused buses above contextual traffic.
        for (role in Role.entries) for (vehicle in vehicles) {
            val track = vehicle.track
            if (track.role != role || vehicle.fade <= 0 || (zoom < config.minZoom && role != Role.FOCUSED)) continue
            val p = project(vehicle.position)
            if (!onScreen(p, 72f)) continue
            val radius = bus(canvas, camera.tilt, zoom, vehicle, p, s.profile.simplified)
            val area = RectF(p.x - radius, p.y - radius, p.x + radius, p.y + radius)
            occupied.add(area)
            currentHits.add(OverlayHit("vehicle", track.id, RectF(area).apply { inset(-7f, -7f) }, p))
            shown[track.id] = vehicle.position
            track.chip?.takeIf { it.isNotBlank() }?.let { label ->
                val h = config.badgeSize.toFloat() + 9
                textPaint(config.badgeSize.toFloat(), Color.WHITE)
                val w = paint.measureText(label).coerceAtMost(180f) + 14f
                val x = (p.x - w / 2).coerceIn(2f, (width / dp - w - 2f).coerceAtLeast(2f))
                val rect = RectF(x, p.y - radius - h - 4, x + w, p.y - radius - 4)
                pill(canvas, rect, label, null, Color.parseColor(config.approach), config.badgeSize.toFloat())
                occupied.add(rect)
                currentHits.add(OverlayHit("vehicle", track.id, rect, p))
            }
        }
        drawCallouts(canvas, s, occupied, currentHits)
        canvas.restore()
        hits = currentHits.distinctBy { Triple(it.kind, it.id, it.area) }
        visibleVehicles = shown
        afterDraw?.invoke()

        var next = fleet.nextExpiry ?: Double.POSITIVE_INFINITY
        if (fleet.canAnimate(now, zoom, config.minZoom)) next = minOf(next, sampleAt + if (shown.isNotEmpty()) period else maxOf(180.0, period))
        for (head in visibleSignals) {
            val phase = head.phases.firstOrNull { it.until > now } ?: continue
            next = minOf(next, phase.until)
            if (head.countdown) next = minOf(next, phase.until - (ceil((phase.until - now) / 1000) - 1) * 1000)
            if (phase.flashing && !reduced) next = minOf(next, (now / 500).toLong() * 500.0 + 500)
            for (lamp in head.lamps) lamp.windows.firstOrNull { it.until > now }?.let { next = minOf(next, it.until) }
        }
        main.removeCallbacks(tick)
        if (next.isFinite()) main.postDelayed(tick, ceil(next - now).toLong().coerceAtLeast(1))
    }

    /** Viewport dp; points behind the camera land far off screen. */
    private fun project(p: Geo): PointF {
        val c = cam ?: return OFF_SCREEN
        if (!c.project(p.lat, p.lon, projected)) return OFF_SCREEN
        return PointF(projected[0].toFloat(), projected[1].toFloat())
    }
    private fun onScreen(p: PointF, margin: Float) = p.x in -margin..(width / dp + margin) && p.y in -margin..(height / dp + margin)

    private fun color(value: Int, opacity: Double = 1.0) {
        paint.style = Paint.Style.FILL
        paint.color = value
        paint.alpha = (opacity.coerceIn(0.0, 1.0) * Color.alpha(value)).toInt()
    }
    private fun textPaint(size: Float, value: Int) {
        color(value)
        paint.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        paint.textSize = size
        paint.textAlign = Paint.Align.CENTER
    }

    private fun pill(canvas: Canvas, rect: RectF, text: String, secondary: String?, fill: Int, size: Float) {
        color(0x66000000)
        canvas.drawRoundRect(RectF(rect).apply { offset(0f, 1f) }, 6f, 6f, paint)
        color(fill)
        canvas.drawRoundRect(rect, 6f, 6f, paint)
        val inner = rect.width() - 10f
        val save = canvas.save()
        canvas.clipRect(rect.left + 5f, rect.top, rect.right - 5f, rect.bottom)
        textPaint(size, Color.WHITE)
        val baseline = if (secondary == null) rect.centerY() - (paint.ascent() + paint.descent()) / 2 else rect.top + size + 3
        if (inner > 0) canvas.drawText(ellipsize(text, inner), rect.centerX(), baseline, paint)
        if (secondary != null && inner > 0) {
            textPaint(size - 2, 0xffeeeeee.toInt())
            canvas.drawText(ellipsize(secondary, inner), rect.centerX(), baseline + size, paint)
        }
        canvas.restoreToCount(save)
    }

    private fun ellipsize(text: String, width: Float): String {
        if (paint.measureText(text) <= width) return text
        val n = paint.breakText(text, true, (width - paint.measureText("…")).coerceAtLeast(0f), null)
        val end = if (n in 1 until text.length && Character.isHighSurrogate(text[n - 1])) n - 1 else n
        return text.take(end) + "…"
    }

    private fun bus(canvas: Canvas, pitch: Double, zoom: Double, v: Vehicle, p: PointF, simplified: Boolean): Float {
        val t = v.track
        val body = Color.parseColor(t.color ?: if (t.role == Role.FOCUSED) config.approach else config.vehicle)
        val alpha = v.fade * if (t.passed) 0.55 else 1.0
        val (small, mid, close) = config.dot
        val r = ((small + (mid - small) * ((zoom - 11) / 4.5).coerceIn(0.0, 1.0) +
            (close - mid) * ((zoom - 17) / 2).coerceIn(0.0, 1.0)) *
            (if (t.role == Role.FOCUSED) 1.4 else if (t.passed) 0.8 else 1.0)).toFloat().coerceIn(1f, 32f)
        if (!low && !simplified && zoom >= config.closeZoom) {
            val length = config.size[0].coerceAtMost(30.0)
            val breadth = config.size[1].coerceAtMost(10.0)
            val height = config.size[2].coerceAtMost(10.0)
            val rad = Math.toRadians(v.heading)
            val corners = listOf(1 to -1, 1 to 1, -1 to 1, -1 to -1).map { (front, side) ->
                project(v.position.offset(front * sin(rad) * length / 2 + side * cos(rad) * breadth / 2,
                    front * cos(rad) * length / 2 - side * sin(rad) * breadth / 2))
            }
            // MapLibre returns metres per logical viewport pixel; Canvas already scales by density.
            val metresPerDp = requireNotNull(cam).metresPerDp(v.position.lat)
            val z = (height * sin(Math.toRadians(pitch)) / metresPerDp).toFloat().coerceIn(0f, 100f)
            val roof = corners.map { PointF(it.x, it.y - z) }
            val faces = (0..3).sortedBy { (corners[it].y + corners[(it + 1) % 4].y) / 2 }
            if (z > 0.5f) for (i in faces) {
                val j = (i + 1) % 4
                color(if (i % 2 == 0) body else shade(body, 0.72), alpha)
                polygon(canvas, listOf(corners[i], corners[j], roof[j], roof[i]))
            }
            color(if (z > 0.5f) shade(body, 1.5) else body, alpha)
            polygon(canvas, roof)
            color(Color.WHITE, alpha)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 1.2f
            canvas.drawPath(path, paint)
            return maxOf(r, roof.maxOf { hypot(it.x - p.x, it.y - p.y) }.coerceAtMost(80f))
        }
        color(Color.WHITE, alpha)
        canvas.drawCircle(p.x, p.y, r + 1.15f, paint)
        color(body, alpha)
        canvas.drawCircle(p.x, p.y, r, paint)
        return r
    }

    private fun shade(c: Int, factor: Double) = Color.rgb(
        (Color.red(c) * factor).toInt().coerceAtMost(255), (Color.green(c) * factor).toInt().coerceAtMost(255),
        (Color.blue(c) * factor).toInt().coerceAtMost(255),
    )

    private fun polygon(canvas: Canvas, points: List<PointF>) {
        path.rewind()
        path.moveTo(points.first().x, points.first().y)
        for (i in 1 until points.size) path.lineTo(points[i].x, points[i].y)
        path.close()
        canvas.drawPath(path, paint)
    }

    private fun rider(canvas: Canvas, rider: Rider, bearing: Double) {
        val pos = rider.position ?: return
        if (!rider.visible) return
        val p = project(pos)
        if (!onScreen(p, 50f)) return
        val blue = if (rider.device) 0xff237acc.toInt() else 0xff176959.toInt()
        val accuracy = rider.accuracy
        if (accuracy != null && accuracy > 0) {
            val radius = (accuracy / requireNotNull(cam).metresPerDp(pos.lat)).toFloat().coerceIn(0f, 120f)
            color(blue, 0.15)
            canvas.drawCircle(p.x, p.y, radius, paint)
        }
        if (rider.device && rider.showHeading && rider.heading != null) {
            color(blue, 0.36)
            canvas.drawArc(p.x - 25f, p.y - 25f, p.x + 25f, p.y + 25f, (rider.heading - bearing).toFloat() - 116f, 52f, true, paint)
        }
        color(Color.WHITE)
        canvas.drawCircle(p.x, p.y, 8f, paint)
        color(blue)
        canvas.drawCircle(p.x, p.y, 5.5f, paint)
    }

    private fun signal(canvas: Canvas, p: PointF, h: Signal, phase: Phase, now: Double, bearing: Double): RectF {
        val x = p.x + if (h.kerb) 11f else 0f
        val y = p.y - if (h.kerb) 15f else 0f
        if (h.kerb) {
            color(0xff293039.toInt())
            paint.strokeWidth = 2f
            canvas.drawLine(p.x, p.y, p.x, y, paint)
            canvas.drawLine(p.x, y, x, y, paint)
        }
        val body = RectF(x - 13f, y - 7f, x + 13f, y + if (h.lamps.isEmpty()) 6f else 16f)
        color(0xff20252a.toInt())
        canvas.drawRoundRect(body, 4f, 4f, paint)
        val lit = !phase.flashing || reduced || (now / 500).toLong() % 2 == 0L
        val colors = listOf(0xfff05c56.toInt(), 0xffffc649.toInt(), 0xff49db7d.toInt())
        val active = when (phase.state) { "red" -> 0; "amber" -> 1; else -> 2 }
        for (i in 0..2) {
            color(colors[i], if (i == active && lit) 1.0 else 0.20)
            canvas.drawCircle(x + (i - 1) * 8f, y, 3f, paint)
        }
        val angle = Math.toRadians(h.bearing - bearing)
        val dx = sin(angle).toFloat()
        val dy = -cos(angle).toFloat()
        color(colors[active])
        canvas.drawCircle(x + dx * 15, y + dy * 10, 1.5f, paint)
        h.lamps.forEachIndexed { i, lamp ->
            val lampX = x + (i - (h.lamps.size - 1) / 2f) * 8
            val on = lamp.windows.firstOrNull { it.until > now }?.on == true
            if (lamp.move == h.emphasis) {
                color(0xff536273.toInt())
                canvas.drawRoundRect(lampX - 4f, y + 5f, lampX + 4f, y + 15f, 2f, 2f, paint)
            }
            textPaint(8f, if (on) colors[2] else 0xff7c838c.toInt())
            canvas.drawText(when (lamp.move) { "L" -> "←"; "R" -> "→"; else -> "↑" }, lampX, y + 13f, paint)
        }
        if (h.countdown) {
            val remaining = ceil((phase.until - now) / 1000).toInt().coerceAtLeast(1).toString()
            val badge = RectF(body.right + 2, y - 7, body.right + 20, y + 7)
            pill(canvas, badge, remaining, null, 0xff20252a.toInt(), 9f)
            body.union(badge)
        }
        return body
    }

    private fun drawCallouts(canvas: Canvas, scene: Scene, occupied: MutableList<RectF>, hits: MutableList<OverlayHit>) {
        for (box in scene.viewport.excluded) occupied.add(RectF(box.x.toFloat(), box.y.toFloat(), (box.x + box.w).toFloat(), (box.y + box.h).toFloat()))
        val size = 12f
        for (callout in callouts) {
            val p = project(callout.position)
            if (!onScreen(p, 12f)) continue
            textPaint(size, Color.WHITE)
            val w = (maxOf(paint.measureText(callout.text), callout.secondary?.let(paint::measureText) ?: 0f) + 14f).coerceIn(24f, 176f)
            val h = if (callout.secondary == null) 23f else 35f
            val offsets = if (callout.leader) listOf(0f to -26f, 0f to 26f, (w / 2 + 14f) to 0f, (-w / 2 - 14f) to 0f)
                else listOf(0f to -19f, 0f to 19f)
            val rect = offsets.asSequence().map { (dx, dy) ->
                val x = p.x + dx
                val y = p.y + dy
                RectF(x - w / 2, y - h / 2, x + w / 2, y + h / 2)
            }.firstOrNull { r ->
                r.left >= 4 && r.top >= 4 && r.right <= width / dp - 4 && r.bottom <= height / dp - 4 &&
                    occupied.none { RectF.intersects(it, r) }
            } ?: continue
            val fill = Color.parseColor(callout.color?.let(boardingColors::get) ?: when {
                callout.emphasis == "selected" || callout.kind == "selectedStop" -> config.selected
                callout.emphasis == "muted" -> "#52635d"
                else -> boardingColors.first()
            })
            if (callout.leader) {
                color(fill)
                paint.strokeWidth = 1.4f
                canvas.drawLine(p.x, p.y, p.x.coerceIn(rect.left, rect.right), p.y.coerceIn(rect.top, rect.bottom), paint)
                canvas.drawCircle(p.x, p.y, 3f, paint)
            }
            pill(canvas, rect, callout.text, callout.secondary, fill, size)
            occupied.add(RectF(rect).apply { inset(-2f, -2f) })
            if (callout.actionable) hits.add(OverlayHit("callout", callout.id, rect, PointF(rect.centerX(), rect.centerY())))
        }
    }

    private companion object {
        val OFF_SCREEN = PointF(-1e6f, -1e6f)
    }
}
