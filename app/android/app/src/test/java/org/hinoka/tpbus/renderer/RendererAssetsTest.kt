package org.hinoka.tpbus.renderer

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class RendererAssetsTest {
    private val key = "tpe:R10443:0"
    private val realToken = "f75bcb7d"
    // Shared with RouteShapeStoreTests.swift and route-shape-token.test.ts.
    private val pattern = JSONObject("""{"h":3510965193,"p":[12146597,2508913,-11,4,-59,70,-102,-61,-79,-42,-36,-19,31,-56,-108,-58,66,-128,73,-103,-87,-60,-93,-66,-44,45,-24,26,-33,46,-75,126,-19,37,-48,96,-3,58,-1,129,1,14,7,36,49,103,49,125,16,21,75,67,108,-106,42,-34,28,-19,54,-28,45,-18,24,-7,84,-124,59,-70,76,-90,51,-56,71,-89,68,-93,20,-33,111,-138],"s":[0,39]}""")
    private fun bundle(pattern: JSONObject) = json("v" to 1, "patterns" to json(key to pattern))
    private fun store() = RouteShapeStore().also { it.load(bundle(pattern)) }
    private fun resolvePath(store: RouteShapeStore, payload: JSONObject): MotionPath {
        val r = ShapeResolution(store)
        val fleet = r.fleet(FleetDelta(listOf(MotionPath.read(payload)), emptyList()))
        r.check()
        return fleet.paths.single()
    }

    @Test fun measuresTheSharedTSAndSwiftPathAndKeepsBothTokensForALearnedPattern() {
        assertEquals("e0630a6c", RouteShapeStore.token(intArrayOf(12150000, 2503000, 10, -5, 20, 3, -2147483000, 5), intArrayOf(0, 1, 2)))
        assertEquals("1fc3a1c7", RouteShapeStore.token(intArrayOf(12150000, 2503000, 10, -5, 20, 4, -2147483000, 5), intArrayOf(0, 1, 2)))
        val store = store()
        val ref = PathRef(1, "route")
        val shape = RoadShapeKey(key, realToken)
        val path = store.path(ref, shape)!!
        assertEquals(40, path.points.size)
        assertEquals(11.950411757410398, path.metres[1], 0.01)
        assertEquals(1798.4126822782923, path.metres[20], 0.01)
        assertEquals(3581.8687730072634, path.metres.last(), 0.01)

        val learned = JSONObject(pattern.toString())
        learned.getJSONArray("p").put(3, 10)
        val learnedToken = RouteShapeStore.token(learned.getJSONArray("p").mapItems { (it as Number).toInt() }.toIntArray(), intArrayOf(0, 39))
        assertNotEquals(realToken, learnedToken)
        store.load(bundle(learned), overlay = true)
        assertEquals(path, store.path(ref, shape))
        assertNotEquals(path.points, store.path(ref, RoadShapeKey(key, learnedToken))!!.points)
        learned.put("h", 1)
        learned.getJSONArray("p").put(3, 11)
        val staleToken = RouteShapeStore.token(learned.getJSONArray("p").mapItems { (it as Number).toInt() }.toIntArray(), intArrayOf(0, 39))
        store.load(bundle(learned), overlay = true)
        assertNull(store.path(ref, RoadShapeKey(key, staleToken)))
    }

    @Test fun readsReferencedAndInlineLinesAndOnlyRejectsUnresolvedReferences() {
        val store = store()
        val shape = json("key" to key, "token" to realToken, "fromVertex" to 1, "toVertex" to 2)
        val route = json("id" to "span", "routeId" to "tpe:R10443", "direction" to 0, "points" to JSONArray(),
            "approximate" to false, "shape" to shape)
        fun read(r: JSONObject) = Transit.read(json("routes" to JSONArray(listOf(r)), "stops" to JSONArray(), "highlights" to JSONArray()))
        val r = ShapeResolution(store)
        val expected = listOf(Geo(121.46586, 25.08917), Geo(121.46527, 25.08987))
        assertEquals(expected, r.transit(read(route)).routes.single().points)
        r.check()

        shape.put("token", "another-token")
        val miss = ShapeResolution(store)
        miss.transit(read(route))
        miss.fleet(FleetDelta(listOf(MotionPath(PathRef(1, "missing"), emptyList(), emptyList(), RoadShapeKey("ntpc:R1:0", "expired"))), emptyList()))
        assertEquals(listOf(key, "ntpc:R1:0"), assertThrows(MissingRouteShapes::class.java, miss::check).keys)

        route.put("points", JSONArray(expected.map(Geo::json)))
        val fallback = ShapeResolution(store)
        assertEquals(expected, fallback.transit(read(route)).routes.single().points)
        fallback.check()
        assertNull(store.coordinates(RouteShapeRef(RoadShapeKey(key, realToken), 5, 40)))
    }

    @Test fun inlineAndReferencedFleetPathsShareIdentityEvenAfterEviction() {
        val store = store()
        val ref = PathRef(1, "route")
        val shape = json("key" to key, "token" to realToken)
        val wire = json("ref" to ref.json(), "shape" to shape, "points" to JSONArray(), "cumulativeMetres" to JSONArray())
        val native = resolvePath(store, wire)
        val fleet = FleetStore(1, 1)
        fleet.commit(FleetDelta(listOf(native), emptyList()))
        val inline = resolvePath(store, wire.put("points", JSONArray(native.points.map(Geo::json)))
            .put("cumulativeMetres", JSONArray(native.metres.map { kotlin.math.round(it * 100) / 100 })))
        fleet.commit(FleetDelta(listOf(inline), emptyList()))
        fleet.commit(FleetDelta(listOf(native.copy(ref = PathRef(1, "other"))), emptyList()))
        fleet.commit(FleetDelta(listOf(inline), emptyList()))
        assertThrows(IllegalArgumentException::class.java) {
            fleet.commit(FleetDelta(listOf(inline.copy(shape = null)), emptyList()))
        }
    }

    @Test fun compactColumnsMatchObjectKnotsIncludingAGapAndRejectMalformedColumns() {
        val base = json("id" to "tpe:bus", "label" to "262", "role" to "focused", "validUntilEpochMs" to 9000,
            "correction" to "continuous", "pathRef" to PathRef(1, "route").json())
        val compact = json("at" to 1000, "t" to JSONArray(listOf(0, 300, 500)), "s" to JSONArray(listOf(25, 30, 100)),
            "v" to JSONArray(listOf(6, 6, 0)), "brk" to JSONArray(listOf(2)))
        val inline = JSONArray(listOf(
            json("atEpochMs" to 1000, "distanceMetres" to 25, "speedMetresPerSecond" to 6),
            json("atEpochMs" to 1300, "distanceMetres" to 30, "speedMetresPerSecond" to 6),
            json("atEpochMs" to 1500, "distanceMetres" to 100, "speedMetresPerSecond" to 0, "breakBefore" to true),
        ))
        val expected = VehicleTrack.read(base.put("knots", inline))
        base.remove("knots")
        val actual = VehicleTrack.read(base.put("motion", compact))
        assertEquals(expected, actual)
        assertEquals(30.0, sampleMotion((actual.motion as Motion.Matched).knots, 1400.0).distance, 0.0)
        compact.put("brk", JSONArray(listOf(3)))
        assertThrows(IllegalArgumentException::class.java) { VehicleTrack.read(base) }
        compact.put("brk", JSONArray()).put("v", JSONArray(listOf(2, 2)))
        assertThrows(IllegalArgumentException::class.java) { VehicleTrack.read(base) }
    }

    @Test fun catalogKeepsAllSidesButNamesNearbySidesOnceAndFallsBackToChinese() {
        val catalog = StopCatalog.read(JSONObject("""{"version":"abcd","sides":[
            ["a","tpe:1",121.5,25.0,"公園","Park",5],
            ["a","tpe:2",121.5001,25.0,"公園","Park",5],
            ["a","tpe:3",121.502,25.0,"公園","",5],
            ["b","ntpc:1",121.5001,25.0,"醫院","Hospital",4],
            ["bad"]
        ]}"""))
        val base = BaseStop.clustered(catalog.sides)
        assertEquals(listOf("tpe:1", "tpe:2", "tpe:3", "ntpc:1"), base.map { it.location })
        assertEquals(listOf("Park", "", "公園", "Hospital"), base.map { it.en })
        val selected = Stop("a", "tpe:1", base[0].position, "Park", null, Role.FOCUSED, 5.0, null, 0, true, null)
        val neutral = selected.copy(id = "tpe:2", selected = false, role = Role.CONTEXT, palette = null)
        val browse = Transit(emptyList(), listOf(selected, neutral), emptyList(), emptyList(), emptyList())
        assertEquals(StopLayers(listOf(selected), listOf("tpe:1"), true, false), StopLayers.from(browse))
        val occurrence = neutral.copy(occurrence = StopOccurrence("tpe:R1", 0, 0, true, false, false, false))
        assertEquals(StopLayers(listOf(selected, occurrence), emptyList(), false, true), StopLayers.from(browse.copy(placeStops = listOf(selected), routeStops = listOf(occurrence))))
    }
}
