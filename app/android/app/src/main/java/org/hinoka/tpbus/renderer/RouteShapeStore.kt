package org.hinoka.tpbus.renderer

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.cos
import kotlin.math.sqrt

/** The road bundles used by the page. Keep both matching variants; the reference's token picks one. */
internal class RouteShapeStore {
    private data class Pattern(val hash: Long, val points: IntArray, val stopCount: Int, val token: String)
    private class Geometry(val points: List<Geo>) {
        val metres by lazy(LazyThreadSafetyMode.NONE) {
            val origin = points.first()
            val kx = METRES_PER_DEGREE * cos(origin.lat * Math.PI / 180)
            val x = points.map { (it.lon - origin.lon) * kx }
            val y = points.map { (it.lat - origin.lat) * METRES_PER_DEGREE }
            var total = 0.0
            List(points.size) { i ->
                if (i != 0) {
                    val dx = x[i] - x[i - 1]
                    val dy = y[i] - y[i - 1]
                    total += sqrt(dx * dx + dy * dy)
                }
                total
            }
        }
    }

    private val base = HashMap<String, Pattern>()
    private val learned = HashMap<String, Pattern>()
    private val decoded = object : LinkedHashMap<RoadShapeKey, Geometry>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<RoadShapeKey, Geometry>) = size > 64
    }
    val count get() = base.size

    /** Load once off main, before the plugin advertises routeShapes. Geometry for the few used shapes is decoded on demand. */
    fun load(bundle: JSONObject, overlay: Boolean = false) {
        require(bundle.int("v") == 1)
        val patterns = bundle.obj("patterns")
        for (key in patterns.keys()) {
            val p = try {
                val raw = patterns.obj(key)
                val points = raw.getJSONArray("p").integers()
                val stops = raw.getJSONArray("s").integers()
                if (points.size < 4 || points.size % 2 != 0) continue
                Pattern(raw.sequence("h"), points, stops.size, token(points, stops))
            } catch (_: Exception) { continue }
            if (!overlay) base[key] = p
            else if (base[key]?.let { it.hash == p.hash && it.stopCount == p.stopCount } == true) learned[key] = p
        }
    }

    fun coordinates(ref: RouteShapeRef): List<Geo>? {
        val points = geometry(ref.shape)?.points ?: return null
        if (ref.fromVertex < 0 || ref.toVertex <= ref.fromVertex || ref.toVertex >= points.size) return null
        return points.subList(ref.fromVertex, ref.toVertex + 1)
    }

    fun path(ref: PathRef, shape: RoadShapeKey): MotionPath? = geometry(shape)?.let {
        MotionPath(ref, it.points, it.metres, shape)
    }

    private fun geometry(shape: RoadShapeKey): Geometry? {
        decoded[shape]?.let { return it }
        val p = learned[shape.key]?.takeIf { it.token == shape.token }
            ?: base[shape.key]?.takeIf { it.token == shape.token } ?: return null
        val points = ArrayList<Geo>(p.points.size / 2)
        var lon = 0L
        var lat = 0L
        for (i in p.points.indices step 2) {
            lon += p.points[i]
            lat += p.points[i + 1]
            if (lon !in -18_000_000L..18_000_000L || lat !in -9_000_000L..9_000_000L) return null
            points.add(Geo(lon / 1e5, lat / 1e5))
        }
        return Geometry(points).also { decoded[shape] = it }
    }

    companion object {
        private fun JSONArray.integers() = IntArray(length()) { i ->
            val n = finite(get(i))
            n.toInt().also { require(n == it.toDouble()) }
        }

        /** FNV-1a over 32-bit integers, matching the Swift store and routeShapeToken in TypeScript. */
        fun token(points: IntArray, stops: IntArray): String {
            var h = 0x811c9dc5.toInt()
            fun mix(v: Int) { h = (h xor v) * 0x01000193 }
            mix(points.size)
            mix(stops.size)
            points.forEach(::mix)
            stops.forEach(::mix)
            return Integer.toHexString(h).padStart(8, '0')
        }
    }
}

internal class MissingRouteShapes(val keys: List<String>) : RuntimeException()

/** Resolve a transaction's dependencies before applying either context or fleet. Collect all misses for one retry. */
internal class ShapeResolution(private val store: RouteShapeStore) {
    private val missing = LinkedHashSet<String>()

    fun transit(transit: Transit): Transit {
        if (transit.routes.none { it.points.isEmpty() && it.shape != null }) return transit
        return transit.copy(routes = transit.routes.map { route ->
            val shape = route.shape
            if (route.points.isNotEmpty() || shape == null) route
            else store.coordinates(shape)?.let { route.copy(points = it) } ?: route.also { missing += shape.shape.key }
        })
    }

    fun fleet(fleet: FleetDelta): FleetDelta {
        if (fleet.paths.none { it.points.isEmpty() }) return fleet
        return fleet.copy(paths = fleet.paths.map { path ->
            if (path.points.isNotEmpty()) path else {
                val shape = requireNotNull(path.shape)
                store.path(path.ref, shape) ?: path.also { missing += shape.key }
            }
        })
    }

    fun check() {
        if (missing.isNotEmpty()) throw MissingRouteShapes(missing.toList())
    }
}
