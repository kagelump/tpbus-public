package org.hinoka.tpbus.renderer

import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.os.Trace
import android.util.Log
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import org.hinoka.tpbus.MainActivity
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CompletableFuture

@CapacitorPlugin(name = "TPBusRenderer")
class TPBusRendererPlugin : Plugin() {
    private var controller: AndroidRendererController? = null
    private var foreground = true
    private var lastGeneration = -1L
    private var pageListener: WebViewListener? = null
    private var destroyed = false
    private var pageEpoch = 0L
    private val rendererAssets by lazy {
        val assets = context.assets
        CompletableFuture.supplyAsync { RendererAssets.load(assets) }
    }
    private val debug by lazy { (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0 }

    override fun load() {
        pageListener = object : WebViewListener() {
            override fun onPageStarted(webView: WebView) {
                pageEpoch++
                controller?.dispose()
                controller = null
                lastGeneration = -1
            }

            override fun onRenderProcessGone(webView: WebView, detail: RenderProcessGoneDetail): Boolean {
                pageEpoch++
                controller?.dispose()
                controller = null
                // The crashed WebView cannot be used again: take it out and destroy it (Android's guidance for a handled crash), then
                // recreate the activity, which builds a new bridge, WebView and page.
                (webView.parent as? ViewGroup)?.removeView(webView)
                webView.destroy()
                activity.recreate()
                return true
            }
        }
        // Not in load() itself: Capacitor's Bridge.Builder loads the plugins inside `new Bridge(...)` and only then sets the bridge's
        // listener list (`setWebViewListeners`), replacing whatever a plugin added from load(). A listener added there is dropped, so a
        // renderer crash reached no handler and Chromium aborted the whole app. The builder finishes within this main-thread
        // message; the next one adds the listener to the list that stays.
        bridge.executeOnMainThread {
            val listener = pageListener
            if (!destroyed && listener != null) bridge.addWebViewListener(listener)
        }
    }

    @PluginMethod
    fun initialize(call: PluginCall) = ui(call) {
        val epoch = pageEpoch
        // A capable client can send references as soon as initialize returns. Await local
        // assets here instead of rejecting valid references during cold loading.
        rendererAssets.whenComplete { data, error ->
            ui(call) {
                require(epoch == pageEpoch) { "Renderer initialization canceled" }
                if (error != null) call.reject("Renderer assets failed to load")
                else initialize(call, data)
            }
        }
    }

    private fun initialize(call: PluginCall, data: RendererAssets) {
        val o = parse(call)
        require(o.int("protocolVersion") == PROTOCOL_VERSION)
        val g = o.sequence("generation")
        require(g > lastGeneration)
        val snapshot = o.obj("initialScene")
        val scene = Scene.read(snapshot, snapshot.sequence("contextEpoch"))
        val resolution = ShapeResolution(data.shapes)
        val transit = resolution.transit(scene.transit)
        val fleet = resolution.fleet(FleetDelta.read(snapshot.obj("fleet")))
        resolution.check()
        val camera = CameraAxes.read(o.obj("initialCamera"))
        val storage = RendererStorage(context)
        val style = o.string("baseStyleJSON")?.let { runCatching { validateBaseStyle(it) }.getOrNull() }
        val validConfig = o.optional("styleConfig")?.let { runCatching { StyleConfig.read(it) }.getOrNull() }
        controller?.dispose()
        controller = null
        val next = AndroidRendererController(activity as MainActivity, bridge.webView, g, scene.copy(transit = transit), camera, fleet,
            style, storage, validConfig ?: storage.config(), foreground, data, debug) {
            notifyListeners("rendererEvent", JSObject(it.toString()))
        }
        controller = next
        lastGeneration = g
        if (validConfig != null) storage.save(validConfig)
        next.start()
        call.resolve(JSObject().put("protocolVersion", PROTOCOL_VERSION).put("closeUpVehicleQuads", true)
            .put("tiltLevels", JSONArray(listOf("flat", "tilted"))).put("persistentOfflineBasemap", true)
            .put("stopCatalog", data.stops != null).put("routeShapes", data.shapes.count > 0).put("compactMotion", true)
            .put("planLegs", true).put("planMarks", true))
    }

    // Capacitor dispatches calls in order; the UI queue retains that order for transactions and camera commands.
    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    fun submit(call: PluginCall) {
        activity.runOnUiThread {
            try {
                val active = controller
                if (!destroyed && active != null) {
                    val raw = payload(call)
                    val start = if (debug) System.nanoTime() else 0L
                    val envelope = if (debug) {
                        Trace.beginSection("TPBus bridge decode")
                        try { JSONObject(raw) } finally { Trace.endSection() }
                    } else JSONObject(raw)
                    active.submit(envelope, if (debug) raw else null, if (debug) System.nanoTime() - start else 0L)
                }
            } catch (_: Exception) { /* An unidentifiable envelope cannot produce a typed reply. */ }
        }
    }

    @PluginMethod
    fun suspend(call: PluginCall) = ui(call) { controller?.suspend(); call.resolve() }

    @PluginMethod
    fun resume(call: PluginCall) = ui(call) { controller?.resume(parse(call)); call.resolve() }

    @PluginMethod
    fun dispose(call: PluginCall) = ui(call) {
        pageEpoch++
        controller?.dispose()
        controller = null
        call.resolve()
    }

    @PluginMethod
    fun applyStyleConfig(call: PluginCall) = ui(call) {
        val active = requireNotNull(controller)
        call.resolve(JSObject(active.applyConfig(payload(call)).toString()))
    }

    @PluginMethod
    fun getDiagnostics(call: PluginCall) = ui(call) { call.resolve(JSObject(requireNotNull(controller).diagnostics().toString())) }

    @PluginMethod
    fun resetDiagnostics(call: PluginCall) = ui(call) { controller?.resetDiagnostics(); call.resolve() }

    /** The native map keeps the density it was built with, so a new one (Display size, a foldable's other screen) builds it afresh. */
    override fun handleOnConfigurationChanged(newConfig: Configuration) {
        super.handleOnConfigurationChanged(newConfig)
        if (controller?.density?.let { it != activity.resources.displayMetrics.density } == true) activity.recreate()
    }

    override fun handleOnResume() { foreground = true; controller?.setForeground(true) }
    override fun handleOnPause() { foreground = false; controller?.setForeground(false) }
    override fun handleOnDestroy() {
        destroyed = true
        pageListener?.let(bridge::removeWebViewListener)
        pageListener = null
        controller?.dispose()
        controller = null
    }

    private fun payload(call: PluginCall) = requireNotNull(call.getString("payload")).also { require(it.length <= 32_000_000) }
    private fun parse(call: PluginCall) = JSONObject(payload(call))
    private fun ui(call: PluginCall, action: () -> Unit) {
        activity.runOnUiThread {
            if (destroyed) call.reject("Renderer activity destroyed")
            else try {
                action()
            } catch (e: Exception) {
                // Class name only: request payloads can carry coordinates.
                Log.w("TPBusRenderer", "request rejected: ${e.javaClass.simpleName}")
                call.reject("Invalid renderer request or unavailable renderer")
            }
        }
    }
}
