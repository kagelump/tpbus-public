package org.hinoka.tpbus.renderer

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class StopCatalogTest {
    private fun catalog(vararg rows: Any?) = JSONObject().put("version", "v1").put("sides", JSONArray(rows.toList()))
    private fun row(vararg v: Any?) = JSONArray(v.toList())

    @Test fun readsRowsAndSkipsBadOnes() {
        val c = StopCatalog.read(
            catalog(
                row("tpe:P1", "tpe:L1", 121.5, 25.04, "市政府", "City Hall", 3.0),
                row("tpe:P2", "tpe:L2", 121.6, 25.05, "松山", "", JSONObject.NULL), // no English: the name; no weight: 0
                row("tpe:P3", "tpe:L3", 121.6, 25.05, "南港"), // the optional columns left out
                row("", "tpe:L4", 121.5, 25.0, "x"), // no place
                row("tpe:P5", "tpe:L5", 200.0, 25.0, "x"), // longitude out of range
                row("tpe:P7", "tpe:L7", 121.5, 25.0), // no name
                "not a row",
            ),
        )
        assertEquals("v1", c.version)
        assertEquals(listOf("tpe:L1", "tpe:L2", "tpe:L3"), c.sides.map { it.location })
        assertEquals(BaseStop("tpe:P1", "tpe:L1", Geo(121.5, 25.04), "市政府", "City Hall", 3.0), c.sides[0])
        assertEquals("松山" to 0.0, c.sides[1].en to c.sides[1].weight)
        assertEquals("南港" to 0.0, c.sides[2].en to c.sides[2].weight)
    }

    @Test fun aCatalogWithNoUsableRowIsRefused() {
        assertThrows(IllegalArgumentException::class.java) { StopCatalog.read(catalog(row("", "tpe:L1", 121.5, 25.0, "x"))) }
    }

    @Test fun oneLabelPerNearbyClusterOfAPlace() {
        fun stop(place: String, loc: String, lat: Double, zh: String = "站") = BaseStop(place, loc, Geo(121.5, lat), zh, zh, 0.0)
        val m = 1.0 / 111_320 // about a metre of latitude
        val out = BaseStop.clustered(
            listOf(
                stop("A", "a1", 25.0),
                stop("A", "a2", 25.0 + 40 * m), // 40 m from a1: same cluster, unlabelled
                stop("A", "a3", 25.0 + 200 * m), // 200 m: a cluster of its own
                stop("B", "b1", 25.0 + 10 * m), // another place: its own label
                stop("A", "a4", 25.0 + 5 * m, zh = ""), // no name: left as it is, never a cluster lead
            ),
        )
        assertEquals(listOf("站", "", "站", "站", ""), out.map { it.zh })
        assertEquals(listOf("a1", "a2", "a3", "b1", "a4"), out.map { it.location })
    }
}
