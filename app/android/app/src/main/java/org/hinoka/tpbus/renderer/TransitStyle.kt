package org.hinoka.tpbus.renderer

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import org.json.JSONObject
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.expressions.Expression.*
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.TransitionOptions
import org.maplibre.android.style.layers.FillLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property.*
import org.maplibre.android.style.layers.PropertyFactory.*
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point
import org.maplibre.geojson.Polygon
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.pow

internal val boardingColors = listOf("#146d50", "#4c5f9b", "#8a5a12", "#9b3d5e", "#1f6f8b")
internal fun Geo.latLng() = org.maplibre.android.geometry.LatLng(lat, lon)
internal fun Geo.point() = Point.fromLngLat(lon, lat)
internal fun Point.geo() = Geo(longitude(), latitude())

/**
 * Marked pedestrian crossings in the stop view (`crossing` highlights), drawn as the web map's `zebra` (backends/gl-js/map-adapter.ts) and
 * iOS's CrossingStyle: a dashed line along the crossing, as wide as a stripe is long, so its dashes read as the stripes.
 */
internal object CrossingStyle {
    /** The stripes' length across the crossing in metres: the line's width (the web map's `wPx(3.6)`). */
    const val WIDTH_M = 3.6
    /** Stripe and gap along the crossing, in line widths. Butt caps keep the stripes apart. */
    val dash = arrayOf(0.25f, 0.25f)
    /** The web map's `0.92 * stylized`: crossings are sent only while a place is open, where the stop view is fully stylized. */
    const val OPACITY = 0.92f
    /** The sage theme's zebra colour (src/core/theme.ts `marks.zebra`): for a style that does not name its own (the bundled one). */
    const val DEFAULT_COLOR = "#fbfaf2"
    private val hex = Regex("#[0-9a-fA-F]{6}")
    /**
     * The map theme's zebra colour, which the page writes into the compiled base style's root `metadata` (native-renderer-client.ts
     * `NATIVE_ZEBRA_METADATA`): the style is in the map theme throughout, so the crossings are too. Sage's for a style without it.
     */
    fun color(style: JSONObject?): String =
        style?.optJSONObject("metadata")?.optString("tpbus:zebra")?.takeIf { hex.matches(it) } ?: DEFAULT_COLOR
    private val zooms = listOf(14.0, 16.0, 17.0, 18.0, 19.0, 20.0, 22.0)
    /** Metres per dp at zoom 0 (512 dp tiles) at Taipei's latitude, as src/core/theme.ts `metresToPx`. */
    private val mppZ0 = 78271.517 * cos(25.03 * PI / 180)
    fun widthDp(zoom: Double) = WIDTH_M * 2.0.pow(zoom) / mppZ0
    fun width(): Expression = interpolate(linear(), zoom(), *zooms.map { stop(it, widthDp(it)) }.toTypedArray())
}

internal data class SemanticHit(val kind: String, val id: String, val distance: Double, val fields: JSONObject) {
    fun json() = fields.put("kind", kind).put("screenDistancePt", distance)
    private val rank get() = when (kind) { "stop", "routeStop", "callout" -> 0; "vehicle" -> 1; else -> 2 }
    companion object {
        val order = compareBy<SemanticHit>({ it.rank }, { it.distance }, { it.id })
        fun overlay(kind: String, id: String, distance: Double) = SemanticHit(kind, id, distance, json("id" to id))
    }
}

internal fun baseStopFeatures(stops: List<BaseStop>): FeatureCollection = FeatureCollection.fromFeatures(stops.map { stop ->
    Feature.fromGeometry(stop.position.point()).apply {
        addStringProperty("place", stop.place)
        addStringProperty("location", stop.location)
        addStringProperty("zh", stop.zh)
        addStringProperty("en", stop.en)
        addNumberProperty("sort", -stop.weight)
    }
})

/** Android-only diagnostic counters; kept across style reloads. */
internal class TransitSourceWrites {
    var baseStops = 0L
    var activeStops = 0L
    var routes = 0L
    var highlights = 0L

    fun reset() { baseStops = 0; activeStops = 0; routes = 0; highlights = 0 }
    fun json() = json("baseStops" to baseStops, "activeStops" to activeStops, "routes" to routes, "highlights" to highlights)
}

/** Private layer and feature IDs; only semantic identities leave the backend. */
internal class TransitStyle(
    private val style: Style,
    private val catalog: FeatureCollection?,
    private val writes: TransitSourceWrites,
    /** The zebra crossings' colour (CrossingStyle.color). */
    private val zebraColor: String = CrossingStyle.DEFAULT_COLOR,
) {
    private val routes = source("tpbus-routes")
    private val marks = source("tpbus-highlights")
    private val crossings = LineLayer("tpbus-crossings", marks.id)
    private val base = source("tpbus-base-stops", catalog?.also { writes.baseStops++ })
    private val stops = source("tpbus-stops")
    private val press = source("tpbus-stop-press")
    private val pressGlow = CircleLayer("tpbus-stop-press-glow", press.id)
    private var pressing = false
    private var lastRoutes: List<Route>? = null
    private var lastHighlights: Triple<List<Highlight>, String, String>? = null
    private var lastInlineBase: List<BaseStop>? = null
    private var lastActive: ActiveStopsAppearance? = null
    private var lastBaseStyle: StopBaseAppearance? = null

    private data class ActiveStopsAppearance(val stops: List<Stop>, val pills: Set<Geo>, val color: String, val route: Boolean)
    private data class StopBaseAppearance(val label: String, val exclude: List<String>, val dim: Boolean, val hidden: Boolean)

    init {
        style.addLayer(FillLayer("tpbus-highlights-fill", marks.id).withFilter(eq(geometryType(), literal("Polygon")))
            .withProperties(fillColor(toColor(get("color"))), fillOpacity(0.24f)))
        style.addLayer(LineLayer("tpbus-highlights-line", marks.id)
            .withFilter(all(eq(geometryType(), literal("LineString")), neq(get("kind"), literal("crossing"))))
            .withProperties(lineColor(toColor(get("color"))), lineWidth(get("width")), lineCap(LINE_CAP_ROUND), lineJoin(LINE_JOIN_ROUND)))
        // Crossings are zebras, over the lanes, in the style's map theme's colour.
        style.addLayer(crossings.withFilter(all(eq(geometryType(), literal("LineString")), eq(get("kind"), literal("crossing"))))
            .withProperties(lineColor(zebraColor), lineWidth(CrossingStyle.width()), lineDasharray(CrossingStyle.dash),
                lineOpacity(CrossingStyle.OPACITY), lineCap(LINE_CAP_BUTT), lineJoin(LINE_JOIN_ROUND)))
        style.addLayer(LineLayer("tpbus-route-casing", routes.id).withProperties(lineColor(Color.WHITE),
            lineOpacity(get("opacity")), lineWidth(7f), lineCap(LINE_CAP_ROUND), lineJoin(LINE_JOIN_ROUND)))
        for (dashed in listOf(false, true)) {
            val line = LineLayer(if (dashed) "tpbus-route-dash" else "tpbus-route", routes.id)
                .withFilter(eq(get("dashed"), literal(dashed))).withProperties(lineColor(toColor(get("color"))),
                    lineOpacity(get("opacity")), lineWidth(4f), lineCap(LINE_CAP_ROUND), lineJoin(LINE_JOIN_ROUND))
            if (dashed) line.setProperties(lineDasharray(arrayOf(1.4f, 1.0f)))
            style.addLayer(line)
        }
        // Still white chevrons along the solid route line, pointing the way the bus travels (each feature runs from one stop to the next),
        // as the web map's `rt-chev` and iOS's `tpbus-route-chev`. Not on the dashed approximate stretches.
        style.addImage("tpbus-route-chev", chevronIcon())
        style.addLayer(SymbolLayer("tpbus-route-chev", routes.id).withFilter(eq(get("dashed"), literal(false))).withProperties(
            symbolPlacement(SYMBOL_PLACEMENT_LINE), symbolSpacing(72f), iconImage("tpbus-route-chev"),
            iconRotationAlignment(ICON_ROTATION_ALIGNMENT_MAP), iconPitchAlignment(ICON_PITCH_ALIGNMENT_MAP),
            iconAllowOverlap(true), iconIgnorePlacement(true), iconOpacity(get("opacity"))).also { it.minZoom = 14f })

        // The transient glow is a separate source below the markers, never a rebuild of stops.
        pressGlow.setProperties(circleRadius(interpolate(linear(), zoom(),
            stop(11, 12), stop(15, 18), stop(18, 24))),
            circleColor(Color.rgb(173, 72, 15)), circleBlur(0.55f), circleOpacity(0f))
        pressGlow.circleOpacityTransition = TransitionOptions(80, 0)
        style.addLayer(pressGlow)
        style.addImage("tpbus-stop-square", squareIcon(), true)
        style.addLayer(SymbolLayer(BASE_DOT, base.id).withProperties(iconImage("tpbus-stop-square"),
            iconSize(0.23f), iconColor(Color.rgb(20, 109, 80)), iconHaloColor(Color.WHITE), iconHaloWidth(1.4f),
            iconAllowOverlap(true), iconIgnorePlacement(true)))
        style.addLayer(SymbolLayer(BASE_LABEL, base.id).withProperties(
            textFont(arrayOf("Noto Sans Regular")), textSize(11f), textColor(Color.rgb(20, 109, 80)),
            textHaloColor(Color.WHITE), textHaloWidth(1.4f),
            textVariableAnchor(arrayOf(TEXT_ANCHOR_TOP, TEXT_ANCHOR_BOTTOM, TEXT_ANCHOR_LEFT, TEXT_ANCHOR_RIGHT)),
            textRadialOffset(0.75f), textPadding(3f), textMaxWidth(13f), symbolSortKey(get("sort")),
        ))
        style.addLayer(SymbolLayer(STOP_DOT, stops.id).withProperties(iconImage("tpbus-stop-square"),
            iconSize(get("size")), iconRotate(get("bearing")), iconRotationAlignment(ICON_ROTATION_ALIGNMENT_MAP),
            iconColor(toColor(get("color"))), iconHaloColor(Color.WHITE), iconHaloWidth(1.4f),
            iconAllowOverlap(true), iconIgnorePlacement(true)))
        style.addLayer(SymbolLayer(STOP_LABEL, stops.id).withFilter(neq(get("label"), literal(""))).withProperties(
            textField(get("label")), textFont(arrayOf("Noto Sans Regular")), textSize(get("textSize")),
            textColor(toColor(get("color"))), textHaloColor(Color.WHITE), textHaloWidth(1.4f),
            textVariableAnchor(arrayOf(TEXT_ANCHOR_TOP, TEXT_ANCHOR_BOTTOM, TEXT_ANCHOR_LEFT, TEXT_ANCHOR_RIGHT)),
            textRadialOffset(0.75f), textPadding(3f), textMaxWidth(13f), symbolSortKey(get("sort")),
        ))
    }

    private fun source(id: String, features: FeatureCollection? = null) =
        GeoJsonSource(id, features ?: FeatureCollection.fromFeatures(emptyList<Feature>())).also(style::addSource)

    fun setTransit(scene: Scene, config: StyleConfig) {
        val context = scene.transit
        if (lastRoutes != context.routes) {
            lastRoutes = context.routes
            routes.setGeoJson(FeatureCollection.fromFeatures(context.routes.filter { it.points.size >= 2 }.map { r ->
                Feature.fromGeometry(LineString.fromLngLats(r.points.map(Geo::point))).apply {
                    addStringProperty("color", if (r.direction == 0) "#146d50" else "#2f5f9e")
                    addNumberProperty("opacity", r.opacity.coerceIn(0.0, 1.0))
                    addBooleanProperty("dashed", r.dashed)
                }
            }))
            writes.routes++
        }
        val highlights = Triple(context.highlights, config.selected, config.approach)
        if (lastHighlights != highlights) {
            lastHighlights = highlights
            marks.setGeoJson(FeatureCollection.fromFeatures(buildList {
                for (h in context.highlights) {
                    val color = h.color?.let(boardingColors::get) ?: if (h.selected) config.selected else config.approach
                    if (h.polygon.size >= 3) {
                        val ring = (h.polygon + h.polygon.first()).map(Geo::point)
                        add(Feature.fromGeometry(Polygon.fromLngLats(listOf(ring))).apply { addStringProperty("color", color) })
                    }
                    if (h.lines.size >= 2) add(Feature.fromGeometry(LineString.fromLngLats(h.lines.map(Geo::point))).apply {
                        addStringProperty("color", color)
                        addStringProperty("kind", h.kind)
                        addNumberProperty("width", if (h.selected || h.kind == "approach" || h.kind == "nextBus") 5 else 3)
                    })
                }
            }))
            writes.highlights++
        }

        val layers = StopLayers.from(context)
        if (catalog == null && !layers.route) {
            val inline = context.stops.filter { it.occurrence == null }
                .map { BaseStop(it.place, it.id, it.position, it.label, it.label, it.weight) }
            if (lastInlineBase != inline) {
                lastInlineBase = inline
                base.setGeoJson(baseStopFeatures(BaseStop.clustered(inline)))
                writes.baseStops++
            }
        }
        setBaseAppearance(StopBaseAppearance(if (scene.basemap.language == "en") "en" else "zh",
            layers.excludeFromBase, layers.dimBase, layers.route))

        val activePositions = layers.active.mapTo(HashSet()) { it.position }
        val pills = context.callouts.asSequence().filter { it.kind == "selectedStop" || it.kind == "routeStop" || it.kind == "terminus" }
            .map { it.position }.filter { it in activePositions }.toSet()
        val active = ActiveStopsAppearance(layers.active, pills, config.selected, layers.route)
        if (lastActive != active) {
            lastActive = active
            stops.setGeoJson(FeatureCollection.fromFeatures(layers.active.map { s ->
                val r = s.occurrence
                val focused = s.selected || r?.selected == true || r?.destination == true
                Feature.fromGeometry(s.position.point()).apply {
                    addStringProperty("place", s.place)
                    addStringProperty("location", s.id)
                    addNumberProperty("bearing", s.bearing ?: 0)
                    if (r != null) {
                        addStringProperty("route", r.route)
                        addNumberProperty("direction", r.direction)
                        addNumberProperty("occurrence", r.index)
                    }
                    addNumberProperty("size", if (focused) 0.38 else if (s.role == Role.CONTEXT) 0.23 else 0.30)
                    addNumberProperty("textSize", if (focused) 13 else 11)
                    val color = if (focused) config.selected else s.palette?.let(boardingColors::get)
                        ?: if (r?.direction == 1) "#2f5f9e" else "#146d50"
                    addStringProperty("color", color)
                    val showLabel = s.position !in pills && (!layers.route || focused || r?.context == true || r?.terminal == true)
                    addStringProperty("label", if (showLabel) listOfNotNull(s.label, s.secondary?.takeIf { it.isNotBlank() }).joinToString("\n") else "")
                    val priority = if (focused) 400 else if (r?.context == true) 300 else s.role.ordinal * 80
                    addNumberProperty("sort", -(priority + s.weight.coerceIn(0.0, 70.0)))
                }
            }))
            writes.activeStops++
        }
    }

    private fun setBaseAppearance(next: StopBaseAppearance) {
        val old = lastBaseStyle
        if (old == next) return
        lastBaseStyle = next
        val dot = style.getLayerAs<SymbolLayer>(BASE_DOT) ?: return
        val label = style.getLayerAs<SymbolLayer>(BASE_LABEL) ?: return
        if (old == null || old.exclude != next.exclude || old.label != next.label) {
            val excluded = if (next.exclude.isEmpty()) null else not(Expression.`in`(get("location"), literal(next.exclude.toTypedArray())))
            dot.setFilter(excluded ?: literal(true))
            val hasLabel = neq(get(next.label), literal(""))
            label.setFilter(if (excluded == null) hasLabel else all(hasLabel, excluded))
            if (old?.label != next.label) label.setProperties(textField(get(next.label)))
        }
        if (old?.hidden != next.hidden) {
            val visible = visibility(if (next.hidden) NONE else VISIBLE)
            dot.setProperties(visible)
            label.setProperties(visible)
        }
        if (old?.dim != next.dim) {
            dot.setProperties(iconOpacity(if (next.dim) 0.55f else 0.95f))
            label.setProperties(textOpacity(if (next.dim) 0.6f else 1f))
        }
    }

    fun pressStop(map: MapLibreMap, x: Float, y: Float, density: Float) {
        val nearest = stopFeatures(map, x, y, density).mapNotNull { it.geometry() as? Point }
            .minByOrNull { point ->
                val p = map.projection.toScreenLocation(point.geo().latLng())
                hypot(x - p.x, y - p.y)
            } ?: return
        press.setGeoJson(Feature.fromGeometry(nearest))
        pressGlow.setProperties(circleOpacity(0.5f))
        pressing = true
    }

    fun releasePress() {
        if (!pressing) return
        pressGlow.setProperties(circleOpacity(0f))
        pressing = false
    }

    private var landmarkProfile: Pair<Boolean, Boolean>? = null

    fun setLandmarks(subdued: Boolean, low: Boolean) {
        val next = subdued to low
        if (landmarkProfile == next) return
        landmarkProfile = next
        for (id in listOf("poi_r1", "poi_r7", "poi_r20")) style.getLayerAs<SymbolLayer>(id)?.setProperties(
            visibility(if (low) NONE else VISIBLE), textOpacity(if (subdued) 0.55f else 1f), iconOpacity(if (subdued) 0.55f else 1f),
        )
    }

    companion object {
        private const val BASE_DOT = "tpbus-base-stop-dot"
        private const val BASE_LABEL = "tpbus-base-stop-label"
        private const val STOP_DOT = "tpbus-stop-dot"
        private const val STOP_LABEL = "tpbus-stop-label"

        private fun stopFeatures(map: MapLibreMap, x: Float, y: Float, density: Float): List<Feature> {
            val r = 14 * density
            return map.queryRenderedFeatures(RectF(x - r, y - r, x + r, y + r), STOP_DOT, STOP_LABEL, BASE_DOT, BASE_LABEL)
        }

        fun hits(map: MapLibreMap, x: Float, y: Float, density: Float): List<SemanticHit> {
            return stopFeatures(map, x, y, density).mapNotNull { f ->
                val geo = f.geometry() as? Point ?: return@mapNotNull null
                val loc = f.getStringProperty("location") ?: return@mapNotNull null
                val p = map.projection.toScreenLocation(geo.geo().latLng())
                val distance = hypot((x - p.x).toDouble(), (y - p.y).toDouble()) / density
                if (f.hasProperty("route")) {
                    val route = f.getStringProperty("route")
                    val dir = f.getNumberProperty("direction").toInt()
                    val occ = f.getNumberProperty("occurrence").toInt()
                    SemanticHit("routeStop", "$route:$dir:$occ:$loc", distance,
                        json("routeId" to route, "direction" to dir, "occurrence" to occ, "locationId" to loc))
                } else {
                    val place = f.getStringProperty("place") ?: return@mapNotNull null
                    SemanticHit("stop", "$place:$loc", distance, json("placeId" to place, "locationId" to loc))
                }
            }.distinctBy { it.kind to it.id }
        }

        /** A white chevron pointing east in a 12 dp box (48 px at 4 px per dp, as the bitmap's density says), inside the 4 dp route line. */
        private fun chevronIcon(): Bitmap {
            val bitmap = Bitmap.createBitmap(48, 48, Bitmap.Config.ARGB_8888)
            bitmap.density = 4 * android.util.DisplayMetrics.DENSITY_DEFAULT
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.WHITE
                style = Paint.Style.STROKE
                strokeWidth = 4.8f
                strokeCap = Paint.Cap.ROUND
                strokeJoin = Paint.Join.ROUND
            }
            val path = android.graphics.Path().apply { moveTo(20.4f, 16.8f); lineTo(27.6f, 24f); lineTo(20.4f, 31.2f) }
            Canvas(bitmap).drawPath(path, paint)
            return bitmap
        }

        private fun squareIcon(): Bitmap {
            val bitmap = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
            canvas.drawRoundRect(3f, 3f, 29f, 29f, 7f, 7f, paint)
            return bitmap
        }
    }
}
