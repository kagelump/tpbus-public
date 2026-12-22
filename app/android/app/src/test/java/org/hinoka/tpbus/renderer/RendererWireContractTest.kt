package org.hinoka.tpbus.renderer

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * The shared native wire fixtures: the payloads NativeRendererClient sends, committed by tests/renderer-wire-contract.test.ts in
 * app/tests/fixtures/renderer/wire-contract/ and read here as TPBusRendererPlugin and AndroidRendererController read them. WireContractTests.swift
 * decodes the same files. A key the TypeScript side sends that these readers never look at fails here, unless [ignored] names it.
 */
class RendererWireContractTest {
    /**
     * Keys the Android renderer receives and does not read today, with the reason. Paths as [scenePath] gives them (`[]` for array items).
     * Each is an iOS feature Android has not drawn yet: when Android draws it, its reader reads the key and the entry goes.
     */
    private val ignored = mapOf(
        "scene.context.stops[].glow" to "no selected-stop glow",
        "scene.context.routeStops[].routeOccurrence.isLoop" to "no loop marker on route stops",
        "scene.context.highlights[].towardStart" to "no lane chevrons",
        "scene.context.highlights[].widthMetres" to "lanes and bays draw at one width",
        "scene.context.highlights[].colour" to "a train leg draws in its palette slot",
        "scene.context.highlights[].label" to "no trip marks: a mark is a single point, which draws nothing",
        "scene.fleet.tracks[].approachToMetres" to "no next-bus road moving with the bus",
        "scene.fleet.tracks[].muted" to "no faint buses in the stop view",
        "scene.fleet.tracks[].lastReportEpochMs" to "no debug report-age label",
        "scene.profile.labelsAvoidBusPaths" to "iOS debug experiment",
    ) + listOf("", ".visible", ".selected", ".selected.at", ".selected.name", ".selected.exits", ".selected.exits[].at",
        ".selected.exits[].label", ".selected.exits[].near").associate { "scene.metro$it" to "no MRT layer: this renderer does not report metroLayer" }

    /** One path for a scene key wherever it arrives (initialize, update, resume), so [ignored] names it once. */
    private fun scenePath(path: String) = path.replace(Regex("^(initialScene|transaction\\.replace|snapshot)\\."), "scene.")

    private val dir = File(System.getProperty("tpbus.wireContract") ?: "../../tests/fixtures/renderer/wire-contract")

    /** A JSONObject that records every key a reader gets, by path. org.json's typed getters all go through [get]. */
    private class Tracked(source: JSONObject, private val path: String, private val seen: MutableSet<String>) : JSONObject() {
        init {
            for (k in source.keys()) super.put(k, wrap(source.get(k), if (path.isEmpty()) k else "$path.$k", seen))
        }

        override fun get(key: String): Any {
            seen += if (path.isEmpty()) key else "$path.$key"
            return super.get(key)
        }

        companion object {
            fun wrap(v: Any, path: String, seen: MutableSet<String>): Any = when (v) {
                is JSONObject -> Tracked(v, path, seen)
                is JSONArray -> JSONArray().also { a -> for (i in 0 until v.length()) a.put(wrap(v.get(i), "$path[]", seen)) }
                else -> v
            }
        }
    }

    private fun keyPaths(v: Any, prefix: String = "", out: MutableSet<String> = mutableSetOf()): Set<String> {
        when (v) {
            is JSONObject -> for (k in v.keys()) {
                val p = if (prefix.isEmpty()) k else "$prefix.$k"
                out += p
                keyPaths(v.get(k), p, out)
            }
            is JSONArray -> for (i in 0 until v.length()) keyPaths(v.get(i), "$prefix[]", out)
        }
        return out
    }

    private fun manifest() = JSONObject(File(dir, "manifest.json").readText()).getJSONArray("fixtures").mapItems { it as JSONObject }
    private fun raw(file: String) = JSONObject(File(dir, file).readText())

    /** The scene an update applies onto: the initialize fixture's. */
    private val initial by lazy { raw("initialize.json").obj("initialScene").let { Scene.read(it, it.sequence("contextEpoch")) } }

    /**
     * Reads a payload as the plugin and controller do before applying it: true when they would apply it, false when they would refuse it
     * (invalidPayload, or a camera command the controller rejects). Route shapes and paths are resolved at apply time, not here.
     */
    private fun read(entry: String, o: JSONObject, seen: MutableSet<String>): Boolean = runCatching {
        when (entry) {
            "initialize" -> {
                require(o.int("protocolVersion") == PROTOCOL_VERSION)
                o.sequence("generation")
                val snapshot = o.obj("initialScene")
                Scene.read(snapshot, snapshot.sequence("contextEpoch"))
                FleetDelta.read(snapshot.obj("fleet"))
                CameraAxes.read(o.obj("initialCamera"))
                o.string("baseStyleJSON")
                // StyleConfig keeps the whole object as the effective config it stores and returns: every key in it is kept.
                o.optional("styleConfig")?.let { StyleConfig.read(it); seen += keyPaths(it, "styleConfig") }
            }
            "submit" -> {
                o.sequence("generation")
                require(o.int("protocolVersion") == PROTOCOL_VERSION)
                when (o.choice("kind", "update", "requestCamera", "cancelCamera")) {
                    "update" -> {
                        val tx = o.obj("transaction")
                        tx.sequence("revision")
                        tx.sequence("generation")
                        val epoch = if (tx.has("contextEpoch")) tx.sequence("contextEpoch") else initial.context
                        val parts = tx.obj("replace")
                        o.string("baseStyleJSON")
                        Scene.read(parts, epoch, initial)
                        parts.optional("fleet")?.let(FleetDelta::read)
                    }
                    "requestCamera" -> CameraRequest.read(o.obj("command"))
                    else -> o.id("cancelCommandId")
                }
            }
            "resume" -> {
                o.sequence("revision")
                val snap = o.obj("snapshot")
                Scene.read(snap, snap.sequence("contextEpoch"), initial, whole = true)
                snap.optional("fleet")?.let(FleetDelta::read)
                o.string("baseStyleJSON")
            }
            "applyStyleConfig" -> { StyleConfig.read(o); seen += keyPaths(o) }
            else -> fail("unknown entry $entry")
        }
    }.isSuccess

    @Test fun readsEveryValidFixtureAndEveryKeyItIsSent() {
        val unread = sortedMapOf<String, List<String>>()
        val used = mutableSetOf<String>()
        val accepted = manifest().filter { it.text("expect") == "accept" }
        assertTrue(accepted.size > 10)
        for (f in accepted) {
            val file = f.text("file")
            val source = raw(file)
            val seen = mutableSetOf<String>()
            if (!read(f.text("entry"), Tracked(source, "", seen), seen)) {
                fail("$file: the Android plugin would refuse it")
            }
            val sent = keyPaths(source)
            val missing = (sent - seen).map(::scenePath).filter { it !in ignored }.sorted()
            if (missing.isNotEmpty()) unread[file] = missing
            used += sent.map(::scenePath).intersect(ignored.keys)
        }
        assertEquals("keys TypeScript sends that the Android readers never look at: read them or add them to `ignored` with the reason",
            emptyMap<String, List<String>>(), unread)
        assertEquals("`ignored` names keys no fixture sends any more", emptySet<String>(), ignored.keys - used)
    }

    @Test fun refusesEveryRejectFixtureMeantForIt() {
        for (f in manifest().filter { it.text("expect") == "reject" }) {
            val file = f.text("file")
            val meant = if (f.has("rejectedBy")) "android" in f.getJSONArray("rejectedBy").mapItems { it as String } else true
            val refused = !read(f.text("entry"), raw(file), mutableSetOf())
            assertEquals("$file: ${if (meant) "accepted" else "refused"}; the manifest says Android ${if (meant) "refuses" else "accepts"} it",
                meant, refused)
        }
    }

    @Test fun decodedValuesPerChannel() {
        val stop = raw("update-context-stop.json").obj("transaction")
        val scene = Scene.read(stop.obj("replace"), stop.sequence("contextEpoch"), initial)
        assertEquals(5L, scene.context)
        val route = scene.transit.routes[0]
        assertEquals(emptyList<Geo>(), route.points)
        assertEquals(RouteShapeRef(RoadShapeKey("tpe:R10443:0", "f75bcb7d"), 0, 2), route.shape)
        assertTrue(scene.transit.routes[1].dashed) // approximate branch
        assertEquals(listOf("tpe:loc-2001", "tpe:loc-2002", "ntpc:loc-88"), scene.transit.stops.map { it.id })
        assertEquals(Role.FOCUSED, scene.transit.stops[0].role)
        assertTrue(scene.transit.stops[0].selected)
        assertEquals(listOf("boardingArea", "lane"), scene.transit.highlights.map { it.kind })
        assertEquals(listOf(true, false), scene.transit.callouts.map { it.actionable })
        // Chrome parts the update did not replace come from the scene before it.
        assertEquals(initial.viewport, scene.viewport)

        val routeView = raw("update-context-route.json").obj("transaction").obj("replace")
        val occurrences = Scene.read(routeView, 6, initial).transit.stops.mapNotNull { it.occurrence }
        assertEquals(listOf(0, 1, 2), occurrences.map { it.index })
        assertTrue(occurrences[1].destination)
        assertTrue(occurrences[0].terminal)

        val close = Scene.read(raw("update-context-close.json").obj("transaction").obj("replace"), 7, initial)
        assertEquals(emptyList<Callout>(), close.transit.callouts)

        val fleet = FleetDelta.read(raw("update-fleet.json").obj("transaction").obj("replace").obj("fleet"))
        assertEquals(emptyList<Geo>(), fleet.paths[1].points)
        assertEquals(RoadShapeKey("tpe:R10443:0", "f75bcb7d"), fleet.paths[1].shape)
        val knots = (fleet.tracks[0].motion as Motion.Matched).knots
        assertEquals(listOf(10.0, 40.0, 52.0), knots.map { it.distance })
        assertEquals(listOf(false, false, true), knots.map { it.breakBefore })
        assertEquals(5_000.0, knots[1].at - knots[0].at, 0.0)
        assertEquals(85.0, (fleet.tracks[2].motion as Motion.Point).heading, 0.0)

        val fit = CameraRequest.read(raw("camera-fit.json").obj("command"))
        assertNotNull(fit.fit)
        assertEquals(14.0, fit.fit!!.min, 0.0)
        assertEquals(450, fit.durationMs)
        val axes = CameraRequest.read(raw("camera-axes.json").obj("command"))
        assertNull(axes.fit)
        assertEquals("tilted", axes.axes?.tilt)
        assertEquals("cam-fit-1", raw("camera-cancel.json").id("cancelCommandId"))

        val signals = Scene.read(raw("update-signals.json").obj("transaction").obj("replace"), 4, initial).signals
        assertTrue(signals.single().kerb)
        assertEquals("L", signals.single().emphasis)
    }
}
