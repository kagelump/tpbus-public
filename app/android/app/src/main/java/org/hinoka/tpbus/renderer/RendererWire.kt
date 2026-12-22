package org.hinoka.tpbus.renderer

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.cos
import kotlin.math.roundToInt

/** 2 (contract §19): a transaction's context carries only the parts it replaces, and route stop occurrences are their own part. */
internal const val PROTOCOL_VERSION = 2
internal const val METRES_PER_DEGREE = 111_320.0
internal fun json(vararg fields: Pair<String, Any?>) = JSONObject().also { out ->
    fields.forEach { (key, value) -> if (value != null) out.put(key, value) }
}
internal fun JSONObject.obj(key: String) = getJSONObject(key)
internal fun JSONObject.optional(key: String) = if (has(key)) obj(key) else null
internal fun JSONObject.text(key: String) = get(key) as String
internal fun JSONObject.id(key: String) = text(key).also { require(it.isNotEmpty()) }
internal fun JSONObject.string(key: String) = if (has(key)) text(key) else null
internal fun JSONObject.bool(key: String) = get(key) as Boolean
internal fun JSONObject.flag(key: String) = has(key) && bool(key)
internal fun finite(v: Any): Double = (v as Number).toDouble().also { require(it.isFinite()) }
internal fun JSONObject.num(key: String) = finite(get(key))
internal fun JSONObject.number(key: String) = if (has(key)) num(key) else null
internal fun JSONObject.int(key: String) = num(key).let { require(it == it.toInt().toDouble()); it.toInt() }
internal fun JSONObject.sequence(key: String) = num(key).let { require(it in 0.0..9_007_199_254_740_991.0 && it == it.toLong().toDouble()); it.toLong() }
internal fun JSONObject.choice(key: String, vararg choices: String) = text(key).also { require(it in choices) }
internal fun JSONObject.color(key: String) = text(key).also { require(HEX.matches(it)) }
private val HEX = Regex("#[0-9a-fA-F]{6}")
internal inline fun <T> JSONArray.mapItems(read: (Any) -> T): List<T> = List(length()) { read(get(it)) }
internal fun <T> JSONObject.items(key: String, read: (JSONObject) -> T) = getJSONArray(key).mapItems { read(it as JSONObject) }
internal fun <T> JSONObject.optionalItems(key: String, read: (JSONObject) -> T) = if (has(key)) items(key, read) else emptyList()
internal fun <T, K> List<T>.unique(key: (T) -> K) = apply { require(map(key).toSet().size == size) }
internal fun <T> List<T>.ascending(key: (T) -> Double) = apply { require(zipWithNext().all { (a, b) -> key(a) <= key(b) }) }

internal data class Geo(val lon: Double, val lat: Double) {
    fun json() = JSONArray(listOf(lon, lat))
    fun offset(east: Double, north: Double) = Geo(
        ((lon + east / (METRES_PER_DEGREE * cos(Math.toRadians(lat)).coerceAtLeast(1e-6))) % 360 + 540) % 360 - 180,
        (lat + north / METRES_PER_DEGREE).coerceIn(-90.0, 90.0),
    )
    companion object {
        fun read(value: Any): Geo {
            val a = value as JSONArray
            require(a.length() == 2)
            val p = Geo(finite(a.get(0)), finite(a.get(1)))
            require(p.lon in -180.0..180.0 && p.lat in -90.0..90.0)
            return p
        }
    }
}
private fun JSONObject.geo(key: String) = Geo.read(get(key))
private fun JSONObject.points(key: String) = getJSONArray(key).mapItems(Geo::read)
private fun JSONObject.palette() = if (has("colorIndex")) int("colorIndex").also { require(it in 0..4) } else null
private fun JSONObject.direction() = int("direction").also { require(it in 0..1) }
internal data class Insets(val top: Double, val right: Double, val bottom: Double, val left: Double) {
    companion object {
        fun read(o: JSONObject) = Insets(o.num("top"), o.num("right"), o.num("bottom"), o.num("left")).apply {
            require(minOf(top, right, bottom, left) >= 0)
        }
    }
}
internal data class Box(val x: Double, val y: Double, val w: Double, val h: Double) {
    fun contains(x: Double, y: Double) = x >= this.x && x <= this.x + w && y >= this.y && y <= this.y + h
    fun inset(m: Double): Box {
        val mx = m.coerceAtMost(w / 4)
        val my = m.coerceAtMost(h / 4)
        return Box(x + mx, y + my, w - 2 * mx, h - 2 * my)
    }
}
internal data class Viewport(val width: Double, val height: Double, val insets: Insets, val excluded: List<Box>) {
    fun band(insets: Insets = this.insets) = Box(insets.left, insets.top, width - insets.left - insets.right, height - insets.top - insets.bottom)
    companion object {
        fun read(o: JSONObject) = Viewport(o.num("widthPt"), o.num("heightPt"), Insets.read(o.obj("framingInsets")),
            o.items("inputExclusionRects") { Box(it.num("x"), it.num("y"), it.num("width"), it.num("height")).apply { require(w >= 0 && h >= 0) } },
        ).apply { require(width >= 0 && height >= 0) }
    }
}
internal data class CameraAxes(val center: Geo?, val zoom: Double?, val bearing: Double?, val tilt: String?) {
    companion object {
        fun read(o: JSONObject) = CameraAxes(
            if (o.has("center")) o.geo("center") else null, o.number("zoom"), o.number("bearingDeg"),
            if (o.has("tilt")) o.choice("tilt", "flat", "tilted") else null,
        )
    }
}
internal enum class Axis(val wire: String) { CENTER("center"), ZOOM("zoom"), BEARING("bearing"), TILT("tilt") }
internal data class Fit(val required: List<Geo>, val all: List<Geo>, val axes: Set<Axis>, val preferred: Double?,
    val min: Double, val max: Double, val maxOut: Double?, val bearing: Double?, val tilt: String?, val margin: Double)
internal data class CameraRequest(val id: String, val generation: Long, val context: Long, val axes: CameraAxes?,
    val fit: Fit?, val insets: Insets?, val durationMs: Int) {
    companion object {
        fun read(o: JSONObject): CameraRequest {
            o.choice("source", "selection", "recenter", "smartFollow", "restore")
            val target = o.obj("target")
            val transition = o.obj("transition")
            val duration = if (transition.choice("kind", "instant", "animate") == "animate")
                transition.num("durationMs").also { require(it >= 0) }.coerceAtMost(60_000.0).roundToInt() else 0
            val isFit = target.choice("kind", "axes", "fit") == "fit"
            val fit = if (isFit) {
                val points = target.items("targets") { it.choice("priority", "required", "preferred") to it.points("points") }
                val c = target.obj("constraints")
                val axes = c.getJSONArray("mutableAxes").mapItems { v -> Axis.entries.first { it.wire == v } }.toSet()
                val z = c.obj("zoomRange")
                Fit(points.filter { it.first == "required" }.flatMap { it.second }, points.flatMap { it.second },
                    axes, c.number("preferredZoom"), z.num("min"), z.num("max"), c.number("maxAutoZoomOut"),
                    c.number("bearingDeg"), if (c.has("tilt")) c.choice("tilt", "flat", "tilted") else null,
                    c.number("marginPt") ?: 8.0).apply { require(all.isNotEmpty() && min <= max && margin >= 0 && (maxOut ?: 0.0) >= 0) }
            } else null
            return CameraRequest(o.id("id"), o.sequence("generation"), o.sequence("contextEpoch"),
                if (isFit) null else CameraAxes.read(target.obj("axes")), fit, o.optional("framingInsets")?.let(Insets::read), duration)
        }
    }
}

internal data class Basemap(val theme: String, val stopTheme: String?, val stylized: Double, val language: String, val subdued: Boolean) {
    companion object {
        fun read(o: JSONObject) = Basemap(o.id("theme"), o.string("stopTheme"), o.number("stylized") ?: 0.0,
            o.choice("language", "en", "zh-Hant"), o.choice("landmarkPriority", "normal", "subdued") == "subdued")
    }
}
internal data class Profile(val low: Boolean, val visible: Boolean, val simplified: Boolean, val reduced: Boolean) {
    companion object {
        fun read(o: JSONObject) = Profile(o.choice("power", "normal", "low") == "low",
            o.choice("visibility", "visible", "obscured") == "visible", o.choice("detail", "simplified", "adaptive") == "simplified",
            o.choice("motion", "standard", "reduced") == "reduced")
    }
}
internal data class Interaction(val pan: Boolean, val zoom: Boolean, val rotate: Boolean, val pitch: Boolean, val doubleTap: Boolean, val anchor: Boolean) {
    val enabled get() = pan || zoom || rotate || pitch || doubleTap
    companion object {
        fun read(o: JSONObject) = Interaction(o.bool("pan"), o.bool("zoom"), o.bool("rotate"), o.bool("pitch"), o.bool("doubleTapZoom"),
            o.flag("anchorGesturesToCenter"))
    }
}
internal data class Rider(val device: Boolean, val visible: Boolean, val position: Geo?, val accuracy: Double?, val heading: Double?, val showHeading: Boolean) {
    companion object {
        fun read(o: JSONObject) = Rider(o.choice("source", "device", "estimatedJourney") == "device",
            o.choice("visibility", "visible", "hidden") == "visible", if (o.has("coordinate")) o.geo("coordinate") else null,
            o.number("accuracyMetres")?.also { require(it >= 0) }, o.number("headingConeDeg"),
            !o.has("showHeading") || o.bool("showHeading"))
    }
}

internal enum class Role { CONTEXT, RELEVANT, FOCUSED }
private fun JSONObject.role() = Role.valueOf(choice("role", "context", "relevant", "focused").uppercase())
internal data class StopOccurrence(val route: String, val direction: Int, val index: Int, val context: Boolean, val selected: Boolean,
    val terminal: Boolean, val destination: Boolean) {
    companion object {
        fun read(o: JSONObject) = StopOccurrence(o.id("routeId"), o.direction(), o.int("occurrence").also { require(it >= 0) },
            o.flag("isContext"), o.flag("isSelected"), o.flag("isTerminal"), o.flag("isRideDestination"))
    }
}
internal data class Stop(val place: String, val id: String, val position: Geo, val label: String, val secondary: String?,
    val role: Role, val weight: Double, val bearing: Double?, val palette: Int?, val selected: Boolean, val occurrence: StopOccurrence?)
internal data class RoadShapeKey(val key: String, val token: String) {
    companion object { fun read(o: JSONObject) = RoadShapeKey(o.id("key"), o.id("token")) }
}
internal data class RouteShapeRef(val shape: RoadShapeKey, val fromVertex: Int, val toVertex: Int) {
    companion object {
        fun read(o: JSONObject) = RouteShapeRef(RoadShapeKey.read(o), o.int("fromVertex"), o.int("toVertex"))
    }
}
internal data class Route(val id: String, val direction: Int, val points: List<Geo>, val dashed: Boolean, val opacity: Double,
    val shape: RouteShapeRef? = null)
internal data class Highlight(val lines: List<Geo>, val polygon: List<Geo>, val color: Int?, val selected: Boolean, val kind: String)
internal data class Callout(val id: String, val kind: String, val position: Geo, val text: String, val secondary: String?,
    val color: Int?, val emphasis: String, val priority: Double, val leader: Boolean, val actionable: Boolean)
/**
 * The transit context, kept as its wire parts (`stops`: stop state; `routeStops`: route stop occurrences, contract §19 C2) so a transaction
 * can replace any of them. [stops] is both, what the layers draw.
 */
internal data class Transit(val routes: List<Route>, val placeStops: List<Stop>, val routeStops: List<Stop>, val highlights: List<Highlight>,
    val callouts: List<Callout>) {
    val stops: List<Stop> = if (routeStops.isEmpty()) placeStops else placeStops + routeStops

    companion object {
        /** A snapshot's context: every required part (`routeStops` and `callouts` absent are none). */
        fun read(o: JSONObject) = Transit(routes(o), stops(o, "stops"), if (o.has("routeStops")) stops(o, "routeStops") else emptyList(),
            highlights(o), if (o.has("callouts")) callouts(o) else emptyList())

        /**
         * A transaction's context (§19 C1): a part present replaces that part whole (an empty list clears it), one left out is [previous]'s.
         * A part sent as null fails to read, so the transaction is refused.
         */
        fun replace(o: JSONObject, previous: Transit) = Transit(
            if (o.has("routes")) routes(o) else previous.routes,
            if (o.has("stops")) stops(o, "stops") else previous.placeStops,
            if (o.has("routeStops")) stops(o, "routeStops") else previous.routeStops,
            if (o.has("highlights")) highlights(o) else previous.highlights,
            if (o.has("callouts")) callouts(o) else previous.callouts,
        )

        private fun routes(o: JSONObject) = o.items("routes") {
            it.id("routeId")
            Route(it.id("id"), it.direction(), it.points("points"), it.bool("approximate") || it.flag("branch"),
                it.number("opacity") ?: 1.0, it.optional("shape")?.let(RouteShapeRef::read))
        }

        private fun stops(o: JSONObject, key: String) = o.items(key) {
            Stop(it.id("placeId"), it.id("locationId"), it.geo("coordinate"), it.text("label"), it.string("secondaryLabel"),
                it.role(), it.number("weight") ?: 0.0, it.number("bearingDeg"), it.palette(), it.flag("selected"),
                it.optional("routeOccurrence")?.let(StopOccurrence::read))
        }

        private fun highlights(o: JSONObject) = o.items("highlights") {
            it.id("id")
            Highlight(it.points("points"), if (it.has("polygon")) it.points("polygon") else emptyList(), it.palette(), it.flag("selected"),
                it.choice("kind", "boardingArea", "approach", "lane", "bay", "island", "crossing", "nextBus", "planLeg", "planStop", "planStart",
                    "planDestination"))
        }

        private fun callouts(o: JSONObject) = o.items("callouts") {
            val target = it.optional("target")
            target?.let { t ->
                when (t.choice("kind", "stop", "routeStop")) {
                    "stop" -> t.id("placeId")
                    else -> { t.id("routeId"); t.direction(); require(t.int("occurrence") >= 0) }
                }
                t.id("locationId")
            }
            Callout(it.id("id"), it.choice("kind", "boardingSide", "selectedStop", "routeStop", "terminus"), it.geo("anchor"),
                it.id("text"), it.string("secondaryText"), it.palette(), it.choice("emphasis", "selected", "normal", "muted"),
                it.num("priority"), it.bool("leader"), target != null)
        }.unique { it.id }
    }
}
internal data class Phase(val state: String, val until: Double, val flashing: Boolean)
internal data class LampWindow(val on: Boolean, val until: Double)
internal data class Lamp(val move: String, val windows: List<LampWindow>)
internal data class Signal(val id: String, val position: Geo, val bearing: Double, val phases: List<Phase>,
    val countdown: Boolean, val lamps: List<Lamp>, val emphasis: String?, val kerb: Boolean) {
    companion object {
        fun read(o: JSONObject) = Signal(o.id("id"), o.geo("coordinate"), o.num("bearingDeg"),
            o.items("phases") { Phase(it.choice("state", "red", "amber", "green"), it.num("validUntilEpochMs"), it.flag("flashing")) }.ascending { it.until },
            o.flag("showCountdown"),
            o.optionalItems("arrowLamps") { lamp ->
                Lamp(lamp.choice("move", "L", "S", "R"), lamp.items("windows") { LampWindow(it.bool("on"), it.num("validUntilEpochMs")) }.ascending { it.until })
            }.unique { it.move }, if (o.has("emphasisMove")) o.choice("emphasisMove", "L", "S", "R") else null,
            o.has("placement") && o.choice("placement", "junction", "kerbPost") == "kerbPost")
    }
}
internal data class Watch(val id: String, val vehicle: String?, val point: Geo?, val margin: Double) {
    companion object {
        fun read(o: JSONObject): Watch {
            val target = o.obj("target")
            val vehicle = target.choice("kind", "vehicle", "point") == "vehicle"
            return Watch(o.id("id"), if (vehicle) target.id("id") else null, if (vehicle) null else target.geo("coordinate"),
                o.num("marginPt").also { require(it >= 0) })
        }
    }
}
internal data class PathRef(val generation: Long, val id: String) {
    fun json() = json("generation" to generation, "id" to id)
    companion object { fun read(o: JSONObject) = PathRef(o.sequence("generation"), o.id("id")) }
}
internal data class MotionPath(val ref: PathRef, val points: List<Geo>, val metres: List<Double>, val shape: RoadShapeKey? = null) {
    companion object {
        fun read(o: JSONObject) = MotionPath(PathRef.read(o.obj("ref")), o.points("points"),
            o.getJSONArray("cumulativeMetres").mapItems(::finite).ascending { it }, o.optional("shape")?.let(RoadShapeKey::read)).apply {
            require(points.size == metres.size)
            require((points.isEmpty() && shape != null) || (points.size >= 2 && metres.first() >= 0))
        }
    }
}
internal data class Knot(val at: Double, val distance: Double, val speed: Double, val breakBefore: Boolean)
internal sealed interface Motion {
    data class Matched(val ref: PathRef, val knots: List<Knot>, val offset: Pair<Double, Double>?) : Motion
    data class Point(val position: Geo, val heading: Double) : Motion
}
internal data class VehicleTrack(val id: String, val label: String, val role: Role, val color: String?, val chip: String?,
    val passed: Boolean, val until: Double, val snap: Boolean, val motion: Motion) {
    companion object {
        private fun readKnots(o: JSONObject): List<Knot> {
            if (o.has("knots")) return o.items("knots") {
                Knot(it.num("atEpochMs"), it.num("distanceMetres"), it.num("speedMetresPerSecond"), it.flag("breakBefore"))
            }
            val compact = o.obj("motion")
            val at = compact.num("at")
            val t = compact.getJSONArray("t")
            val s = compact.getJSONArray("s")
            val v = compact.getJSONArray("v")
            require(t.length() == s.length() && t.length() == v.length())
            val breaks = if (compact.has("brk")) compact.getJSONArray("brk").mapItems {
                val n = finite(it)
                n.toInt().also { i -> require(n == i.toDouble() && i in 1 until t.length()) }
            }.toSet() else emptySet()
            return List(t.length()) { i ->
                val time = at + finite(t.get(i))
                require(time.isFinite())
                Knot(time, finite(s.get(i)), finite(v.get(i)), i in breaks)
            }
        }

        fun read(o: JSONObject): VehicleTrack {
            require(o.has("pathRef") != o.has("pointPosition"))
            if (o.has("feedId")) o.choice("feedId", "tpe", "ntpc")
            val motion = if (o.has("pathRef")) Motion.Matched(PathRef.read(o.obj("pathRef")),
                readKnots(o).ascending { it.at }.also { require(it.isNotEmpty()) },
                if (o.has("offsetMetres")) o.getJSONArray("offsetMetres").let { require(it.length() == 2); finite(it.get(0)) to finite(it.get(1)) } else null)
            else o.obj("pointPosition").let { Motion.Point(it.geo("coordinate"), it.number("headingDeg") ?: 0.0) }
            return VehicleTrack(o.id("id"), o.text("label"), o.role(), if (o.has("colorHex")) o.color("colorHex") else null,
                o.string("chipText"), o.flag("passed"), o.num("validUntilEpochMs"), o.choice("correction", "snap", "continuous") == "snap", motion)
        }
    }
}
internal data class FleetDelta(val paths: List<MotionPath>, val tracks: List<VehicleTrack>) {
    companion object {
        fun read(o: JSONObject) = FleetDelta(o.optionalItems("paths", MotionPath::read).unique { it.ref },
            o.items("tracks", VehicleTrack::read).unique { it.id })
    }
}

internal data class Scene(val context: Long, val viewport: Viewport, val basemap: Basemap, val transit: Transit,
    val signals: List<Signal>, val rider: Rider, val interaction: Interaction, val profile: Profile, val watches: List<Watch>) {
    companion object {
        /** A snapshot ([whole]: initialize, resume) or a transaction's parts over [previous] (§19 C1: a context part left out is unchanged). */
        fun read(o: JSONObject, context: Long, previous: Scene? = null, whole: Boolean = previous == null) = Scene(
            context, o.optional("viewport")?.let(Viewport::read) ?: requireNotNull(previous).viewport,
            o.optional("basemap")?.let(Basemap::read) ?: requireNotNull(previous).basemap,
            o.optional("context")?.let { if (whole) Transit.read(it) else Transit.replace(it, requireNotNull(previous).transit) }
                ?: requireNotNull(previous).transit,
            o.optional("signals")?.items("heads", Signal::read)?.unique { it.id } ?: previous?.signals ?: emptyList(),
            o.optional("location")?.let(Rider::read) ?: requireNotNull(previous).rider,
            o.optional("interaction")?.let(Interaction::read) ?: requireNotNull(previous).interaction,
            o.optional("profile")?.let(Profile::read) ?: requireNotNull(previous).profile,
            if (o.has("watches")) o.items("watches", Watch::read).unique { it.id } else previous?.watches ?: emptyList(),
        )
    }
}

internal data class StyleConfig(val effective: JSONObject, val clamped: Boolean) {
    private val a = effective.obj("appearance")
    val preferences = effective.obj("preferences")
    val focusedHz = preferences.num("focusedFleetHz")
    val contextHz = preferences.num("contextFleetHz")
    val lowHz = preferences.num("lowPowerFleetHz")
    val normalFps = preferences.int("normalMaxFps")
    val lowFps = preferences.int("lowPowerMaxFps")
    val maxPaths = preferences.int("maxCachedPaths")
    val minZoom = a.num("minFleetZoom")
    val closeZoom = a.num("closeUpZoomThreshold")
    val badgeSize = a.num("badgeFontSizePt")
    val dot = a.obj("dotRadiusPt").let { listOf(it.num("minZoom"), it.num("midZoom"), it.num("closeZoom")) }
    val size = a.obj("vehicle3dMetres").let { listOf(it.num("length"), it.num("width"), it.num("height")) }
    val approach = a.color("approachColorHex")
    val selected = a.color("selectedColorHex")
    val vehicle = a.color("defaultVehicleColorHex")
    companion object {
        fun read(input: JSONObject): StyleConfig {
            val o = JSONObject(input.toString())
            val a = o.obj("appearance")
            val p = o.obj("preferences")
            require(o.int("schemaVersion") == 1 && a.int("schemaVersion") == 1 && p.int("schemaVersion") == 1)
            o.put("configRevision", o.id("configRevision").trim().also { require(it.isNotEmpty()) })
            var clamped = false
            fun clamp(obj: JSONObject, key: String, min: Double, max: Double, integer: Boolean = false) {
                val raw = obj.num(key).also { require(it > 0) }
                val value = (if (integer) raw.roundToInt().toDouble() else raw).coerceIn(min, max)
                clamped = clamped || raw != value
                obj.put(key, if (integer) value.toInt() else value)
            }
            clamp(p, "focusedFleetHz", 4.0, 30.0); clamp(p, "contextFleetHz", 1.0, 20.0); clamp(p, "lowPowerFleetHz", 1.0, 10.0)
            clamp(p, "normalMaxFps", 20.0, 60.0, true); clamp(p, "lowPowerMaxFps", 10.0, 30.0, true); clamp(p, "maxCachedPaths", 32.0, 512.0, true)
            return StyleConfig(o, clamped).apply { require((dot + size + listOf(minZoom, closeZoom, badgeSize)).all { it > 0 }) }
        }

        fun bundled() = read(JSONObject("""
            {"schemaVersion":1,"configRevision":"bundled-v1","appearance":{"schemaVersion":1,"approachColorHex":"#ad480f",
            "selectedColorHex":"#c7703a","defaultVehicleColorHex":"#26598f","dotRadiusPt":{"minZoom":2.5,"midZoom":5,"closeZoom":7.5},
            "vehicle3dMetres":{"length":11.2,"width":2.5,"height":3.3},"closeUpZoomThreshold":15.8,"minFleetZoom":12,"badgeFontSizePt":11},
            "preferences":{"schemaVersion":1,"focusedFleetHz":20,"contextFleetHz":12,"lowPowerFleetHz":8,"normalMaxFps":60,
            "lowPowerMaxFps":30,"maxCachedPaths":160}}
        """.trimIndent()))
    }
}
