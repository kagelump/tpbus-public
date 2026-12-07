package org.hinoka.tpbus.renderer

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.cos

internal data class BaseStop(val place: String, val location: String, val position: Geo, val zh: String, val en: String, val weight: Double) {
    companion object {
        /** One label per nearby cluster of the same place, as in Swift StopLabels (neutral mode). */
        fun clustered(stops: List<BaseStop>): List<BaseStop> {
            val leads = HashMap<String, MutableList<Geo>>()
            return stops.map { s ->
                if (s.zh.isEmpty() && s.en.isEmpty()) s else {
                    val points = leads.getOrPut(s.place) { ArrayList() }
                    val kx = METRES_PER_DEGREE * cos(s.position.lat * Math.PI / 180)
                    if (points.any {
                        val dx = (it.lon - s.position.lon) * kx
                        val dy = (it.lat - s.position.lat) * METRES_PER_DEGREE
                        dx * dx + dy * dy < 3600
                    }) s.copy(zh = "", en = "")
                    else s.also { points.add(it.position) }
                }
            }
        }
    }
}

/** The same generated artifact iOS uses. Place and location ids already carry their feed namespaces. */
internal data class StopCatalog(val version: String, val sides: List<BaseStop>) {
    companion object {
        fun read(o: JSONObject): StopCatalog {
            val version = o.id("version")
            val rows = o.getJSONArray("sides")
            val sides = ArrayList<BaseStop>(rows.length())
            for (i in 0 until rows.length()) {
                val row = rows.optJSONArray(i) ?: continue
                val s = try { readRow(row) } catch (_: Exception) { continue }
                sides.add(s)
            }
            require(sides.isNotEmpty())
            return StopCatalog(version, sides)
        }

        private fun readRow(row: JSONArray): BaseStop {
            val place = (row.get(0) as String).also { require(it.isNotEmpty()) }
            val location = (row.get(1) as String).also { require(it.isNotEmpty()) }
            val lon = finite(row.get(2)).also { require(it in -180.0..180.0) }
            val lat = finite(row.get(3)).also { require(it in -90.0..90.0) }
            val name = row.get(4) as String
            val english = (row.opt(5) as? String)?.takeIf { it.isNotEmpty() } ?: name
            val weight = (row.opt(6) as? Number)?.toDouble()?.takeIf(Double::isFinite) ?: 0.0
            return BaseStop(place, location, Geo(lon, lat), name, english, weight)
        }
    }
}

/** Catalog-neutral context and the small, independently updated set that gets selected/route styling. */
internal data class StopLayers(
    val active: List<Stop>,
    val excludeFromBase: List<String>,
    val dimBase: Boolean,
    val route: Boolean,
) {
    companion object {
        fun from(transit: Transit): StopLayers {
            val onRoute = transit.routes.isNotEmpty() || transit.stops.any { it.occurrence != null }
            val active = transit.stops.filter { s ->
                if (onRoute) s.occurrence != null || s.selected
                else s.selected || s.role != Role.CONTEXT || s.palette != null
            }
            val excluded = if (onRoute) emptyList() else active.map { it.id }.distinct().sorted()
            return StopLayers(active, excluded,
                !onRoute && active.any { it.selected || it.role == Role.FOCUSED }, onRoute)
        }
    }
}
