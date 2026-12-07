package org.hinoka.tpbus.renderer

import java.nio.ByteBuffer
import java.security.MessageDigest
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.min

internal data class MotionSample(val distance: Double, val speed: Double, val epoch: Int)

/** Same Hermite interpolation, break handling and correction constants as BusOverlay/BusTrack.swift. */
internal fun sampleMotion(knots: List<Knot>, at: Double): MotionSample {
    val first = knots.first()
    val last = knots.last()
    if (at <= first.at) return MotionSample(first.distance, 0.0, 0)
    if (at >= last.at) return MotionSample(last.distance, 0.0, knots.count { it.breakBefore })
    var lo = 0
    var hi = knots.lastIndex
    while (hi - lo > 1) {
        val mid = (lo + hi) / 2
        if (knots[mid].at <= at) lo = mid else hi = mid
    }
    var epoch = 0
    for (i in 0..lo) if (knots[i].breakBefore) epoch++
    val a = knots[lo]
    val b = knots[hi]
    if (b.breakBefore) return MotionSample(a.distance, 0.0, epoch)
    val h = (b.at - a.at) / 1000
    if (h <= 0) return MotionSample(b.distance, b.speed, epoch)
    val x = (at - a.at) / (b.at - a.at)
    val x2 = x * x
    val x3 = x2 * x
    val m0 = a.speed * h
    val m1 = b.speed * h
    return MotionSample(
        (2 * x3 - 3 * x2 + 1) * a.distance + (x3 - 2 * x2 + x) * m0 + (-2 * x3 + 3 * x2) * b.distance + (x3 - x2) * m1,
        ((6 * x2 - 6 * x) * a.distance + (3 * x2 - 4 * x + 1) * m0 + (-6 * x2 + 6 * x) * b.distance + (3 * x2 - 2 * x) * m1) / h,
        epoch,
    )
}

internal class MotionSmoother {
    var fade = 0.0
        private set
    private var distance: Double? = null
    private var epoch: Int? = null
    var settling = false
        private set
    fun reanchor() { distance = null; epoch = null; settling = false }
    fun newTrack() { epoch = null }
    fun leave(dt: Double): Boolean { fade = (fade - dt / 600.0).coerceAtLeast(0.0); return fade > 0 }
    fun step(s: MotionSample, dt: Double): Double {
        fade = (fade + dt / 600.0).coerceAtMost(1.0)
        val d = distance
        val replaced = epoch != null && epoch != s.epoch
        epoch = s.epoch
        val next = if (d == null || abs(d - s.distance) > 150 || replaced) {
            if (d != null) fade = 0.0
            s.distance
        } else {
            val carried = min(s.distance, d + s.speed * dt / 1000)
            val corrected = s.distance + (carried - s.distance) * exp(-dt / 1500)
            // Negative tangent noise must not make a continuous correction run backwards.
            min(maxOf(d, corrected), d + maxOf(0.0, s.speed + 12) * dt / 1000)
        }
        distance = next
        settling = s.distance - next > 0.05
        return next
    }
}

internal data class Vehicle(val track: VehicleTrack, val position: Geo, val heading: Double, val fade: Double)
internal class MissingPaths(val refs: List<PathRef>) : RuntimeException()

internal class FleetStore(private val generation: Long, maxCachedPaths: Int) {
    private class Active(track: VehicleTrack) {
        var track = track
            set(value) { field = value; motionEnd = motionEnd(value) }
        var motionEnd = motionEnd(track)
            private set
        private fun motionEnd(track: VehicleTrack): Double? {
            val knots = (track.motion as? Motion.Matched)?.knots ?: return null
            if (knots.size < 2) return null
            val first = knots.first().distance
            return knots.last().at.takeIf { knots.any { k -> k.distance != first || k.speed != 0.0 } }
        }
        val smoother = MotionSmoother()
        var leaving = false
        var displayed: Pair<Geo, Double>? = null
    }
    private val paths = LinkedHashMap<String, MotionPath>()
    // Retain small fingerprints after eviction so a generation cannot reinterpret a prior reference.
    private val identities = HashMap<String, ByteArray>()
    private val tracks = sortedMapOf<String, Active>()
    private var sampledAt: Double? = null
    var limit = maxCachedPaths
        set(value) { field = value; evict() }
    val pinned get() = tracks.values.filterNot { it.leaving }.mapNotNull { (it.track.motion as? Motion.Matched)?.ref?.id }.toSet()
    val count get() = paths.size
    val trackCount get() = tracks.size
    val nextExpiry get() = tracks.values.minOfOrNull { it.track.until }
    val focused get() = tracks.values.any { it.track.role == Role.FOCUSED }
    fun canAnimate(at: Double, zoom: Double, minZoom: Double): Boolean = tracks.values.any {
        val visible = zoom >= minZoom || it.track.role == Role.FOCUSED
        val moving = it.motionEnd?.let { end -> end > at } == true
        visible && it.track.until > at && (moving || it.leaving || it.smoother.fade < 1 || it.smoother.settling)
    }

    fun reanchor() {
        sampledAt = null
        tracks.values.forEach { it.smoother.reanchor() }
    }

    /** Stage validation, including dependencies, before touching the live tracks or the eviction order. */
    fun commit(delta: FleetDelta) {
        val staged = delta.paths.associateBy { it.ref.id }
        val fingerprints = HashMap<String, ByteArray>()
        for (p in delta.paths) {
            require(p.ref.generation == generation && p.points.size >= 2 && p.points.size == p.metres.size)
            val existing = paths[p.ref.id]
            require(existing == null || samePath(existing, p))
            if (existing == null) {
                val fingerprint = fingerprint(p)
                require(identities[p.ref.id]?.contentEquals(fingerprint) != false)
                fingerprints[p.ref.id] = fingerprint
            }
        }
        val missing = delta.tracks.mapNotNull { (it.motion as? Motion.Matched)?.ref }
            .filter { it.generation != generation || (it.id !in paths && it.id !in staged) }.distinct()
        if (missing.isNotEmpty()) throw MissingPaths(missing)

        // Keep the first resolved geometry for an id: rounded inline points must not move buses
        // already using an equivalent native path (or change the canonical points after a resend).
        for ((id, path) in staged) paths.putIfAbsent(id, path)
        identities.putAll(fingerprints)
        val incoming = delta.tracks.map { it.id }.toSet()
        for (active in tracks.values) if (active.track.id !in incoming) active.leaving = true
        for (track in delta.tracks) {
            val old = tracks[track.id]
            if (old == null) {
                tracks[track.id] = Active(track)
            } else {
                val changedPath = (old.track.motion as? Motion.Matched)?.ref != (track.motion as? Motion.Matched)?.ref
                if (track.snap || changedPath) old.smoother.reanchor()
                old.smoother.newTrack()
                old.leaving = false
                old.track = track
            }
        }
        for (id in pinned) paths.remove(id)?.let { paths[id] = it }
        evict()
    }

    fun expire(now: Double) {
        if (tracks.values.removeAll { it.track.until <= now }) evict()
    }

    private fun evict() {
        if (paths.size <= limit) return
        val protected = pinned
        val it = paths.keys.iterator()
        while (paths.size > limit && it.hasNext()) if (it.next() !in protected) it.remove()
    }

    fun step(now: Double): List<Vehicle> {
        var dt = sampledAt?.let { now - it } ?: 0.0
        if (dt < 0 || dt > 2000) { reanchor(); dt = 0.0 }
        sampledAt = now
        expire(now)
        val out = ArrayList<Vehicle>(tracks.size)
        val it = tracks.values.iterator()
        while (it.hasNext()) {
            val a = it.next()
            if (a.leaving) {
                if (!a.smoother.leave(dt) || a.displayed == null) { it.remove(); continue }
            } else {
                a.displayed = when (val m = a.track.motion) {
                    is Motion.Point -> {
                        a.smoother.step(MotionSample(0.0, 0.0, 0), dt)
                        m.position to m.heading
                    }
                    is Motion.Matched -> {
                        val s = a.smoother.step(sampleMotion(m.knots, now), dt)
                        val (p, heading) = pointAt(paths.getValue(m.ref.id), s)
                        (m.offset?.let { p.offset(it.first, it.second) } ?: p) to heading
                    }
                }
            }
            val (p, h) = a.displayed ?: continue
            out.add(Vehicle(a.track, p, h, a.smoother.fade))
        }
        return out
    }

    private fun samePath(a: MotionPath, b: MotionPath) =
        if (a.shape != null || b.shape != null) a.shape != null && a.shape.key == b.shape?.key
        else a.points == b.points && a.metres == b.metres

    private fun fingerprint(p: MotionPath): ByteArray {
        val digest = MessageDigest.getInstance("SHA-256")
        p.shape?.let { return digest.digest(it.key.toByteArray(Charsets.UTF_8)) }
        val bytes = ByteBuffer.allocate(24)
        for (i in p.points.indices) {
            bytes.clear()
            bytes.putDouble(p.points[i].lon).putDouble(p.points[i].lat).putDouble(p.metres[i])
            digest.update(bytes.array())
        }
        return digest.digest()
    }

    private fun pointAt(path: MotionPath, distance: Double): Pair<Geo, Double> {
        val s = distance.coerceIn(path.metres.first(), path.metres.last())
        var lo = 0
        var hi = path.points.lastIndex
        while (hi - lo > 1) {
            val mid = (lo + hi) / 2
            if (path.metres[mid] <= s) lo = mid else hi = mid
        }
        val a = path.points[lo]
        val b = path.points[hi]
        val len = path.metres[hi] - path.metres[lo]
        val t = if (len > 0) (s - path.metres[lo]) / len else 0.0
        val x = b.lon - a.lon
        val y = b.lat - a.lat
        val heading = (Math.toDegrees(atan2(x * cos(Math.toRadians(a.lat)), y)) + 360) % 360
        return Geo(a.lon + x * t, a.lat + y * t) to heading
    }
}

/** Map epoch timestamps onto a monotonic clock; report jumps so display interpolation can reset. */
internal class RendererClock(private val wall: () -> Long, private val elapsed: () -> Long) {
    private var base = wall() - elapsed()
    fun reanchor() { base = wall() - elapsed() }
    fun now(onJump: () -> Unit): Double {
        val t = elapsed()
        val w = wall()
        if (abs(w - (base + t)) > 1500) { base = w - t; onJump() }
        return (base + t).toDouble()
    }
}
