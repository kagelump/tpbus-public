package org.hinoka.tpbus.renderer

import android.content.res.AssetManager
import android.util.Log
import org.json.JSONObject
import org.maplibre.geojson.FeatureCollection

internal class RendererAssets(
    val stops: FeatureCollection?,
    val stopCount: Int,
    val shapes: RouteShapeStore,
) {
    companion object {
        /** The plugin starts this work off main and resolves initialize only once the capabilities can be used. */
        fun load(assets: AssetManager): RendererAssets {
            fun read(path: String) = assets.open(path).bufferedReader().use { JSONObject(it.readText()) }

            val catalog = runCatching { StopCatalog.read(read("stop-catalog.json")) }
                .onFailure { Log.w("TPBusRenderer", "Bundled stop catalog unavailable; use inline stops") }.getOrNull()
            val features = catalog?.let { baseStopFeatures(BaseStop.clustered(it.sides)) }

            val shapes = RouteShapeStore()
            for (file in listOf("route-shapes", "route-shapes-ntpc", "route-shapes-learned", "route-shapes-learned-ntpc")) {
                try { shapes.load(read("public/geo/$file.json"), overlay = "-learned" in file) }
                catch (_: Exception) { /* A bundle may have no learned file; missing keys fall back to inline geometry. */ }
            }
            Log.i("TPBusRenderer", "Renderer assets: ${catalog?.sides?.size ?: 0} stop sides, ${shapes.count} road patterns")
            return RendererAssets(features, catalog?.sides?.size ?: 0, shapes)
        }
    }
}
