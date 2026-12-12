package org.hinoka.tpbus.renderer

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The shared wire fixtures: what NativeRendererClient sends, as recorded by app/tests/renderer-wire-fixtures.test.ts, read through
 * the same RendererWire readers the plugin and controller use. A payload change this reader does not understand fails here.
 */
class RendererWireFixtureTest {
    private fun fixture(platform: String): List<Pair<String, Pair<String, JSONObject>>> {
        val text = javaClass.getResourceAsStream("/wire/$platform.json")!!.bufferedReader().use { it.readText() }
        val file = JSONObject(text)
        assertEquals(platform, file.getString("platform"))
        val messages = file.getJSONArray("messages")
        return List(messages.length()) {
            val m = messages.getJSONObject(it)
            m.getString("name") to (m.getString("channel") to m.getJSONObject("payload"))
        }
    }

    /** Every message, decoded in order as the plugin and controller decode it; the scenes each update produced, by message name. */
    private fun decodeAll(platform: String): Map<String, Any> {
        val out = LinkedHashMap<String, Any>()
        var scene: Scene? = null
        for ((name, message) in fixture(platform)) {
            val (channel, o) = message
            try {
                when (channel) {
                    "initialize" -> {
                        assertEquals(PROTOCOL_VERSION, o.int("protocolVersion"))
                        o.sequence("generation")
                        val snapshot = o.obj("initialScene")
                        scene = Scene.read(snapshot, snapshot.sequence("contextEpoch"))
                        FleetDelta.read(snapshot.obj("fleet"))
                        CameraAxes.read(o.obj("initialCamera"))
                        out["$name.style"] = StyleConfig.read(o.obj("styleConfig"))
                        out[name] = scene
                    }
                    "post" -> {
                        assertEquals(PROTOCOL_VERSION, o.int("protocolVersion"))
                        o.sequence("generation")
                        when (o.choice("kind", "update", "requestCamera", "cancelCamera")) {
                            "update" -> {
                                val tx = o.obj("transaction")
                                tx.sequence("revision")
                                val parts = tx.obj("replace")
                                val epoch = if (tx.has("contextEpoch")) tx.sequence("contextEpoch") else scene!!.context
                                scene = Scene.read(parts, epoch, scene)
                                out[name] = scene
                                parts.optional("fleet")?.let { out["$name.fleet"] = FleetDelta.read(it) }
                            }
                            "requestCamera" -> out[name] = CameraRequest.read(o.obj("command"))
                            "cancelCamera" -> out[name] = o.id("cancelCommandId")
                        }
                    }
                    "resume" -> {
                        o.sequence("revision")
                        val snapshot = o.obj("snapshot")
                        out[name] = Scene.read(snapshot, snapshot.sequence("contextEpoch"), scene, whole = true)
                        out["$name.fleet"] = FleetDelta.read(snapshot.obj("fleet"))
                    }
                    else -> throw AssertionError("unknown channel $channel")
                }
            } catch (e: Throwable) {
                throw AssertionError("$platform fixture message '$name' does not decode: $e", e)
            }
        }
        return out
    }

    @Test fun everyAndroidMessageDecodes() {
        val all = decodeAll("android")
        assertTrue(all.keys.containsAll(listOf("initialize", "update.context.stopOpen", "update.fleet", "requestCamera.fit", "resume")))
    }

    // The Kotlin reader also takes the iOS wire shape (routes and paths by shape reference, knots as columns), so a renderer that
    // reports those capabilities later reads the same messages.
    @Test fun everyIosMessageDecodes() {
        val all = decodeAll("ios")
        val fleet = all["update.fleet.fleet"] as FleetDelta
        assertTrue(fleet.paths[1].points.isEmpty())
        assertEquals(RoadShapeKey("tpe:R307:0", "a1b2c3d4"), fleet.paths[1].shape)
        val knots = (fleet.tracks[0].motion as Motion.Matched).knots
        assertEquals(listOf(false, false, true), knots.map { it.breakBefore })
        assertEquals(listOf(0.0, 4_000.0, 9_000.0), knots.map { it.at - knots[0].at })
        val stop = (all["update.context.stopOpen"] as Scene).transit
        assertTrue(stop.routes[0].points.isEmpty())
        assertEquals(RouteShapeRef(RoadShapeKey("tpe:R307:0", "a1b2c3d4"), 3, 5), stop.routes[0].shape)
    }

    @Test fun stopContextChannels() {
        val all = decodeAll("android")
        val open = all["update.context.stopOpen"] as Scene
        assertEquals(2L, open.context)
        val t = open.transit
        assertEquals(3, t.routes[0].points.size)
        assertEquals(0.6, t.routes[0].opacity, 0.0)
        assertEquals(listOf(Role.FOCUSED, Role.RELEVANT, Role.CONTEXT), t.stops.map { it.role })
        assertEquals(listOf(true, false, false), t.stops.map { it.selected })
        assertEquals(listOf(0, 1, null), t.stops.map { it.palette })
        assertEquals("Taipei Main Station", t.stops[0].secondary)
        assertEquals(listOf("boardingArea", "lane", "approach", "bay", "island", "crossing"), t.highlights.map { it.kind })
        assertEquals(4, t.highlights[0].polygon.size)
        assertEquals(listOf(true, true, false), t.callouts.map { it.actionable })
        assertEquals(listOf("selected", "normal", "muted"), t.callouts.map { it.emphasis })

        // A side switch moves emphasis only; the epoch stays.
        val switched = all["update.context.sideSwitch"] as Scene
        assertEquals(2L, switched.context)
        assertEquals(listOf(false, true, false), switched.transit.stops.map { it.selected })
        assertEquals(listOf(Role.RELEVANT, Role.FOCUSED, Role.CONTEXT), switched.transit.stops.map { it.role })
        assertEquals(listOf("normal", "selected", "muted"), switched.transit.callouts.map { it.emphasis })

        // A part that does not replace the context keeps the one before (Scene.read's previous).
        assertTrue((all["update.signals"] as Scene).transit === switched.transit)
        val closed = all["update.context.close"] as Scene
        assertEquals(4L, closed.context)
        assertTrue(closed.transit.stops.isEmpty() && closed.transit.routes.isEmpty() && closed.transit.callouts.isEmpty())
    }

    @Test fun routeContextOccurrences() {
        val all = decodeAll("android")
        val route = (all["update.context.route"] as Scene)
        // A ride-ahead step carries its highlight alone: the route's stops and pills are the ones held (contract §19 C1).
        val ahead = all["update.context.rideAhead"] as Scene
        assertTrue(ahead.transit.routeStops === route.transit.routeStops && ahead.transit.callouts === route.transit.callouts)
        assertEquals(listOf("approach"), ahead.transit.highlights.map { it.kind })
        assertEquals(3L, route.context)
        assertEquals(listOf(false, true), route.transit.routes.map { it.dashed }) // the approximate branch is dashed
        val occ = route.transit.stops.map { requireNotNull(it.occurrence) }
        assertEquals(listOf(0, 1, 2), occ.map { it.index })
        assertEquals(listOf(true, false, false), occ.map { it.selected })
        assertEquals(listOf(false, true, false), occ.map { it.context })
        assertEquals(listOf(true, false, true), occ.map { it.terminal })
        assertEquals(listOf(false, false, true), occ.map { it.destination })
        assertEquals(listOf("routeStop", "terminus"), route.transit.callouts.map { it.kind })
        assertTrue(route.transit.callouts.all { it.actionable })
        assertEquals("nextBus", route.transit.highlights.single().kind)
    }

    @Test fun fleetSignalsAndChrome() {
        val all = decodeAll("android")
        val fleet = all["update.fleet.fleet"] as FleetDelta
        assertEquals(listOf(2, 3), fleet.paths.map { it.points.size })
        val (bus, context, off) = fleet.tracks
        val matched = bus.motion as Motion.Matched
        assertEquals(PathRef(1, "p-shape"), matched.ref)
        assertEquals(0.5 to -1.5, matched.offset)
        assertEquals(listOf(false, false, true), matched.knots.map { it.breakBefore })
        assertEquals("#ad480f", bus.color)
        assertEquals("2 分 · 2 min", bus.chip)
        assertFalse(bus.snap)
        assertTrue(context.passed && context.snap)
        assertEquals(Role.CONTEXT, context.role)
        val point = off.motion as Motion.Point
        assertEquals(Geo(121.5175, 25.0481), point.position)
        assertEquals(85.0, point.heading, 0.0)

        val signals = (all["update.signals"] as Scene).signals
        assertEquals(listOf("SHJRJ10:92", "SKAXH10:3"), signals.map { it.id })
        val head = signals[0]
        assertEquals(listOf("green", "amber", "red"), head.phases.map { it.state })
        assertTrue(head.countdown && head.kerb)
        assertEquals("S", head.emphasis)
        assertEquals(listOf("L", "S"), head.lamps.map { it.move })
        assertEquals(listOf(true, false), head.lamps[1].windows.map { it.on })
        assertTrue(signals[1].phases.single().flashing)
        assertFalse(signals[1].countdown || signals[1].kerb)

        val chrome = all["update.chrome"] as Scene
        assertEquals(420.0, chrome.viewport.insets.bottom, 0.0)
        assertEquals(Basemap("sage", "paper", 1.0, "en", true), chrome.basemap)
        assertEquals(Rider(true, true, Geo(121.5172, 25.0477), 12.0, 40.0, true), chrome.rider)
        assertTrue(chrome.interaction.anchor && chrome.interaction.pitch && !chrome.interaction.doubleTap)
        assertEquals(Profile(low = true, visible = true, simplified = true, reduced = true), chrome.profile)
        assertEquals("tpe:bus-307", chrome.watches[0].vehicle)
        assertNull(chrome.watches[1].vehicle)
        assertEquals(Geo(121.5171, 25.0478), chrome.watches[1].point)
        // Signals outlive a chrome-only update.
        assertEquals(2, chrome.signals.size)
    }

    @Test fun cameraCommandsAndResume() {
        val all = decodeAll("android")
        val axes = all["requestCamera.axes"] as CameraRequest
        assertEquals("cam-1", axes.id)
        assertEquals(2L, axes.context)
        assertEquals(650, axes.durationMs)
        assertEquals(CameraAxes(Geo(121.5171, 25.0478), 17.5, 30.0, "tilted"), axes.axes)
        assertEquals(420.0, requireNotNull(axes.insets).bottom, 0.0)
        val fit = requireNotNull((all["requestCamera.fit"] as CameraRequest).fit)
        assertEquals(listOf(Geo(121.5171, 25.0478)), fit.required)
        assertEquals(2, fit.all.size)
        assertEquals(setOf(Axis.CENTER, Axis.ZOOM), fit.axes)
        assertEquals(24.0, fit.margin, 0.0)
        assertEquals(1.5, requireNotNull(fit.maxOut), 0.0)
        assertEquals("cam-2", all["cancelCamera"])

        val resumed = all["resume"] as Scene
        assertEquals(3L, resumed.context)
        assertEquals(3, resumed.transit.stops.size)
        assertEquals(2, resumed.signals.size)
        assertEquals(3, (all["resume.fleet"] as FleetDelta).tracks.size)
        assertNotNull((all["initialize.style"] as StyleConfig).preferences)
    }
}
