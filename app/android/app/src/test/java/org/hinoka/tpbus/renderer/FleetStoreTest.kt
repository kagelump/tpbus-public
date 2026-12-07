package org.hinoka.tpbus.renderer

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class FleetStoreTest {
    @Test fun sharedHermiteAndCorrectionGoldens() {
        val fixture = javaClass.getResourceAsStream("/motion-golden.json")!!.bufferedReader().use {
            JsonParser.parseReader(it).asJsonObject
        }
        for (item in fixture["hermiteCases"].asJsonArray) {
            val x = item.asJsonObject
            val breaks = x["brk"].asJsonArray.map { it.asInt }.toSet()
            val knots = x["t"].asJsonArray.mapIndexed { i, t ->
                Knot(x["at"].asDouble + t.asDouble, x["s"].asJsonArray[i].asDouble, x["v"].asJsonArray[i].asDouble, i in breaks)
            }
            for (query in x["queries"].asJsonArray) {
                val q = query.asJsonObject
                val sample = sampleMotion(knots, q["tMs"].asDouble)
                assertEquals(q["expectedS"].asDouble, sample.distance, 1e-9)
                assertEquals(q["expectedV"].asDouble, sample.speed, 1e-9)
                assertEquals(q["expectedEpoch"].asInt, sample.epoch)
            }
        }
        for (item in fixture["smootherCases"].asJsonArray) {
            val smoother = MotionSmoother()
            for (step in item.asJsonObject["steps"].asJsonArray) {
                val x = step.asJsonObject
                val s = smoother.step(MotionSample(x["s"].asDouble, x["v"].asDouble, x["epoch"].asInt), x["dtMs"].asDouble)
                assertTrue(s in x["expectedMinS"].asDouble..x["expectedMaxS"].asDouble)
                if (x.has("expectedFade")) assertEquals(x["expectedFade"].asDouble, smoother.fade, 1e-9)
            }
        }
    }

    @Test fun evictedPathReplaysAtomicallyAndCannotChangeIdentity() {
        val fleet = FleetStore(3, 1)
        val red = path("r")
        val blue = path("b")
        val green = path("g")
        val track = track("tpe:a", red.ref, 10_000.0)
        fleet.commit(FleetDelta(listOf(red, blue), listOf(track)))
        assertEquals(setOf("r"), fleet.pinned)
        assertEquals(1, fleet.count)
        val missing = assertThrows(MissingPaths::class.java) {
            fleet.commit(FleetDelta(listOf(green), listOf(track("ntpc:a", blue.ref, 30_000.0))))
        }
        assertEquals(listOf(blue.ref), missing.refs)
        assertEquals(1, fleet.count)
        assertEquals(listOf("tpe:a"), fleet.step(2000.0).map { it.track.id })
        assertThrows(IllegalArgumentException::class.java) {
            fleet.commit(FleetDelta(listOf(blue.copy(metres = listOf(0.0, 15.0))), emptyList()))
        }
        fleet.commit(FleetDelta(listOf(blue), listOf(track("ntpc:a", blue.ref, 30_000.0))))
        assertEquals(setOf("b"), fleet.pinned)
        assertEquals(listOf("ntpc:a"), fleet.step(11_000.0).map { it.track.id })
    }

    @Test fun pointTracksExpireIndependentlyAndReplacementNeedsNewGenerationPaths() {
        val f = FleetStore(4, 2)
        val p = path("r")
        val point = track("ntpc:x", p.ref, 2800.0).copy(motion = Motion.Point(Geo(121.535, 25.041), 75.0))
        assertThrows(MissingPaths::class.java) {
            f.commit(FleetDelta(emptyList(), listOf(track("tpe:x", p.ref, 2100.0), point)))
        }
        val nextPath = p.copy(ref = p.ref.copy(generation = 4))
        f.commit(FleetDelta(listOf(nextPath), listOf(track("tpe:x", nextPath.ref, 2100.0), point)))
        assertEquals(listOf("ntpc:x", "tpe:x"), f.step(2000.0).map { it.track.id })
        f.reanchor()
        val after = f.step(2100.0).single()
        assertEquals("ntpc:x", after.track.id)
        assertEquals(75.0, after.heading, 0.0)
        assertEquals(emptyList<Vehicle>(), f.step(2800.0))
        assertFalse(f.canAnimate(2800.0, 17.0, 12.0))
    }

    @Test fun clockReanchorsOnlyWhenMonotonicAndWallTimeDiverge() {
        var wall = 200_000L
        var time = 5000L
        val clock = RendererClock({ wall }, { time })
        var resets = 0
        wall += 202
        time += 200
        assertEquals(200_200.0, clock.now { resets++ }, 0.0)
        wall += 5000
        assertEquals(205_202.0, clock.now { resets++ }, 0.0)
        assertEquals(1, resets)
    }

    private fun path(id: String) = MotionPath(PathRef(3, id), listOf(Geo(121.53, 25.04), Geo(121.534, 25.04)), listOf(0.0, 400.0))
    private fun track(id: String, path: PathRef, until: Double) =
        VehicleTrack(id, "262", Role.RELEVANT, null, null, false, until, false,
            Motion.Matched(path, listOf(Knot(1000.0, 100.0, 10.0, false), Knot(3000.0, 120.0, 10.0, false)), null))
}
