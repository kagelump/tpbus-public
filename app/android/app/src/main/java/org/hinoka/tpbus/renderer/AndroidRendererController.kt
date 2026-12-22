package org.hinoka.tpbus.renderer

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.ContentObserver
import android.graphics.PointF
import android.location.Location
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.Trace
import android.provider.Settings
import android.util.AtomicFile
import android.webkit.WebView
import androidx.core.content.ContextCompat
import org.hinoka.tpbus.LocationService
import org.hinoka.tpbus.MainActivity
import org.json.JSONArray
import org.json.JSONObject
import org.maplibre.android.MapLibre
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.Style
import org.maplibre.android.offline.OfflineManager
import org.maplibre.android.tile.TileOperation
import java.io.File
import kotlin.math.abs

internal class RendererStorage(context: Context) {
    private val prefs = context.getSharedPreferences("renderer-v1", Context.MODE_PRIVATE)
    private val styleFile = AtomicFile(File(context.filesDir, "renderer-base-v1.json"))
    fun config() = runCatching { StyleConfig.read(JSONObject(prefs.getString("config", null)!!)) }.getOrElse { StyleConfig.bundled() }
    fun save(config: StyleConfig) { prefs.edit().putString("config", config.effective.toString()).apply() }
    fun style() = runCatching { validateBaseStyle(styleFile.readFully().toString(Charsets.UTF_8)) }.getOrNull()
    fun saveStyle(style: String) {
        runCatching {
            val out = styleFile.startWrite()
            try { out.write(style.toByteArray(Charsets.UTF_8)); styleFile.finishWrite(out) }
            catch (error: Exception) { styleFile.failWrite(out); throw error }
        }
    }

    fun camera(scene: Scene) = runCatching {
        val o = JSONObject(prefs.getString("checkpoint", null)!!)
        if (o.sequence("contextEpoch") != scene.context || o.text("contextKey") != contextKey(scene)) null
        else CameraAxes.read(o.obj("axes"))
    }.getOrNull()

    fun saveCamera(scene: Scene, axes: CameraAxes) {
        val old = camera(scene)
        if (old != null && old.tilt == axes.tilt && abs(old.zoom!! - axes.zoom!!) < 0.01 &&
            abs(old.bearing!! - axes.bearing!!) < 0.25 && old.center != null && axes.center != null &&
            kotlin.math.hypot(old.center.lon - axes.center.lon, old.center.lat - axes.center.lat) < 1e-6
        ) return
        prefs.edit().putString("checkpoint", json("contextEpoch" to scene.context, "contextKey" to contextKey(scene), "axes" to axes.json()).toString()).apply()
    }

    private fun contextKey(scene: Scene) = JSONArray(listOf(
        scene.transit.routes.map { it.id }.sorted(),
        scene.transit.stops.filter { it.selected || it.occurrence?.selected == true }
            .map { "${it.id}:${it.occurrence?.direction}:${it.occurrence?.index}" }.sorted(),
    )).toString()
}

internal fun validateBaseStyle(raw: String): String {
    require(raw.length <= 2_000_000)
    val json = JSONObject(raw)
    require(json.int("version") == 8)
    require(json.obj("sources").length() > 0)
    val layers = json.getJSONArray("layers").mapItems { it as JSONObject }
    require(layers.isNotEmpty())
    layers.unique { it.id("id").also { id -> require(!id.startsWith("tpbus-") || id == "tpbus-style-crossfade") } }
    return raw
}

internal class AndroidRendererController(
    private val activity: MainActivity,
    web: WebView,
    val generation: Long,
    initialScene: Scene,
    initialCamera: CameraAxes,
    initialFleet: FleetDelta,
    initialStyle: String?,
    private val storage: RendererStorage,
    initialConfig: StyleConfig,
    private var foreground: Boolean,
    private val assets: RendererAssets,
    debug: Boolean,
    private val emitEvent: (JSONObject) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val probe = if (debug) InteractionProbe(main, { web.display?.refreshRate }) { line ->
        web.evaluateJavascript("console.info(" + JSONObject.quote(line) + ")", null)
    } else null
    internal val density = activity.resources.displayMetrics.density
    private val power = activity.getSystemService(PowerManager::class.java)
    private val connectivity = activity.getSystemService(ConnectivityManager::class.java)
    private val locationService = LocationService.get(activity)
    private val locationLease = Any()
    private val clock = RendererClock(System::currentTimeMillis, SystemClock::elapsedRealtime)
    private val fleet = FleetStore(generation, initialConfig.maxPaths)
    private val overlay = TransitOverlay(activity, fleet, clock)
    private var config = initialConfig
    private var scene = initialScene
    private var revision = 0L
    private var seenRevision = 0L
    private var phase = "initializing"
    private var basemap = "loading"
    private var suspended = false
    private var disposed = false
    private var renderEnabled = false
    private var map: MapLibreMap? = null
    private var layers: TransitStyle? = null
    private var styleRequest: String? = initialStyle ?: storage.style()
    private var stylePending = true
    private var requestedStyleSerial = 0
    private var loadedStyleSerial = -1
    private var loadedStyle: String? = null
    private var fallbackStage = 0
    private var sawTile = false
    private var retryCount = 0
    private var tapSeq = 0
    private var inputContext = scene.context
    private var deviceFix: Location? = null
    private var deviceHeading: Double? = null
    private var subscribedHeading: Boolean? = null
    private var lastWatches = HashMap<String, Boolean>()
    private val sourceWrites = TransitSourceWrites()
    private var basemapFrames = 0L
    private var bridgeIn = 0L
    private var bridgeOut = 0L
    private var connectivityRegistered = false
    private var powerRegistered = false
    private var loadingArmed = false
    private var retryArmed = false

    private val loadingTimeout = Runnable {
        loadingArmed = false
        if (renderEnabled && !disposed && basemap == "loading") {
            if (loadedStyleSerial != requestedStyleSerial) styleFailed()
            else { setBasemap("unavailable"); scheduleRetry() }
        }
    }
    private val retry = Runnable {
        retryArmed = false
        if (renderEnabled && !disposed && basemap == "unavailable" && retryCount < 3) {
            retryCount++
            reloadStyle()
        }
    }
    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            main.post {
                if (!disposed && basemap != "usable") { retryCount = 0; scheduleRetry() }
            }
        }
    }
    private val powerReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) { if (!disposed) applyEnvironment() }
    }
    private var osReduced = readReducedMotion()
    private val motionObserver = object : ContentObserver(main) {
        override fun onChange(selfChange: Boolean) {
            osReduced = readReducedMotion()
            if (!disposed) applyEnvironment()
        }
    }
    private fun readReducedMotion() = Settings.Global.getFloat(activity.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    private val low get() = scene.profile.low || power.isPowerSaveMode
    private val reduced get() = scene.profile.reduced || osReduced
    private val camera: RendererCamera
    private val surface: RendererSurface

    init {
        requireNotNull(initialCamera.center)
        requireNotNull(initialCamera.zoom)
        requireNotNull(initialCamera.bearing)
        requireNotNull(initialCamera.tilt)
        MapLibre.getInstance(activity.applicationContext)
        OfflineManager.getInstance(activity.applicationContext).setMaximumAmbientCacheSize(150L * 1024 * 1024, null)

        try { fleet.commit(initialFleet) } catch (missing: MissingPaths) { reject(generation, 0, "missingPath", missing.refs) }
        val seed = if (generation == 1L) storage.camera(scene) ?: initialCamera else initialCamera
        camera = RendererCamera(generation, seed, density, main, ::emit, { scene }, { watches(true) }, overlay::cameraMoved,
            { probe?.noteInset() }) { context, axes ->
            if (context == scene.context) storage.saveCamera(scene, axes)
        }
        surface = RendererSurface(activity, web, seed, overlay, ::acceptsTouch,
            { down ->
                if (down) { inputContext = scene.context; camera.contactStarted() } else camera.contactEnded()
            }, ::resolveTap, { x, y -> map?.let { m -> layers?.pressStop(m, x, y, density) } },
            { layers?.releasePress() }, camera::doubleTap, { scene.interaction.zoom && scene.interaction.doubleTap },
            { if (!disposed) fail() })
        overlay.afterDraw = { if (!camera.isMoving) reportWatchChanges() }
        surface.mapView.addOnTileActionListener { operation, _, _, _, _, _, source ->
            if (operation == TileOperation.EndParse && source == "openmaptiles") sawTile = true
        }
        surface.mapView.addOnDidFinishRenderingFrameListener { fully, _, _ ->
            if (renderEnabled) {
                basemapFrames++
                if (fully && sawTile && layers != null && loadedStyleSerial == requestedStyleSerial) setBasemap("usable")
            }
        }
        surface.mapView.addOnDidFailLoadingMapListener {
            if (!disposed && phase != "failed" && renderEnabled) {
                val serial = requestedStyleSerial
                main.post { if (!disposed && renderEnabled && serial == requestedStyleSerial) styleFailed() }
            }
        }
        surface.mapView.addOnRenderErrorListener {
            main.post { if (!disposed) fail() }
        }
        surface.mapView.getMapAsync { ready ->
            if (!disposed) {
                try {
                    map = ready
                    ready.setTileCacheEnabled(true)
                    ready.addOnMapClickListener {
                        surface.confirmSingleTap()
                        true
                    }
                    overlay.attach(ready)
                    camera.attach(ready)
                    applyEnvironment()
                    camera.drain()
                } catch (_: Exception) { fail() }
            }
        }
    }

    fun start() {
        ContextCompat.registerReceiver(activity, powerReceiver, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED),
            ContextCompat.RECEIVER_NOT_EXPORTED)
        powerRegistered = true
        activity.contentResolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, motionObserver)
        connectivityRegistered = runCatching { connectivity.registerDefaultNetworkCallback(network) }.isSuccess
        status()
        applyEnvironment()
    }

    fun setForeground(on: Boolean) { foreground = on; applyEnvironment() }
    private fun applyEnvironment() {
        if (disposed) return
        val visible = foreground && !suspended && scene.profile.visible && phase != "failed"
        if (renderEnabled && !visible) {
            probe?.cancel()
            surface.cancelTouches()
            camera.setEnvironment(false, low, reduced)
            overlay.setRunning(false)
            surface.setRunning(false)
            clearLoadingTimeout()
            clearRetry()
        }
        renderEnabled = visible
        syncLocation()
        overlay.setScene(overlayScene(), config, low, reduced, false)
        if (visible) {
            surface.setRunning(true)
            surface.mapView.setMaximumFps(if (low) config.lowFps else config.normalFps)
            val wasReady = phase == "ready"
            if (map != null && !wasReady) setPhase("ready")
            camera.setEnvironment(true, low, reduced)
            overlay.setRunning(map != null)
            layers?.setLandmarks(scene.basemap.subdued, low)
            if (map != null && stylePending) reloadStyle()
            else if (basemap == "loading") armLoadingTimeout()
            else if (basemap == "unavailable") scheduleRetry()
        } else if (phase != "failed") setPhase("suspended")
    }

    private fun overlayScene(): Scene {
        val rider = scene.rider
        if (!rider.device || !rider.visible) return scene
        val fix = deviceFix
        return scene.copy(rider = rider.copy(
            position = fix?.let { Geo(it.longitude, it.latitude) } ?: rider.position,
            accuracy = fix?.takeIf(Location::hasAccuracy)?.accuracy?.toDouble() ?: rider.accuracy,
            heading = deviceHeading ?: rider.heading,
        ))
    }

    private fun syncLocation() {
        val wants = renderEnabled && scene.rider.visible && scene.rider.device && locationService.granted
        if (!wants) {
            locationService.release(locationLease)
            subscribedHeading = null
            deviceFix = null
            deviceHeading = null
            return
        }
        val heading = scene.rider.showHeading
        if (heading == subscribedHeading) return
        deviceFix = locationService.latest(30_000)
        val started = runCatching {
            locationService.listen(locationLease, LocationService.Client(1000, heading = heading, fix = { fixes ->
                val last = fixes.last()
                if (last.elapsedRealtimeNanos >= (deviceFix?.elapsedRealtimeNanos ?: 0)) {
                    deviceFix = last
                    overlay.setScene(overlayScene(), config, low, reduced, false)
                }
            }, compass = {
                val changed = deviceHeading?.let { old -> abs((it - old + 540) % 360 - 180) > 2 } ?: true
                if (changed) {
                    deviceHeading = it
                    overlay.setScene(overlayScene(), config, low, reduced, false)
                }
            }, unavailable = {
                deviceFix = null
                overlay.setScene(overlayScene(), config, low, reduced, false)
            }))
        }.isSuccess
        if (started) subscribedHeading = heading
    }

    fun submit(envelope: JSONObject, payload: String?, decodeNs: Long) {
        if (disposed) return
        bridgeIn++
        val generationIn = envelope.sequence("generation")
        val version = envelope.int("protocolVersion")
        val kind = envelope.choice("kind", "update", "requestCamera", "cancelCamera")
        if (probe != null && payload != null) {
            val tx = if (kind == "update") envelope.optJSONObject("transaction") else null
            if (renderEnabled && generationIn == generation && version == PROTOCOL_VERSION && tx != null &&
                tx.optLong("revision", -1) > seenRevision) {
                probe.beginIfContext(tx.optJSONObject("replace")?.has("context") == true)
            }
            probe.noteDecode(decodeNs, payload)
        }
        when (kind) {
            "update" -> {
                val tx = envelope.obj("transaction")
                val rev = tx.sequence("revision")
                if (generationIn != generation || tx.sequence("generation") != generation) {
                    reject(generationIn, rev, "staleGeneration")
                } else if (version != PROTOCOL_VERSION) {
                    reject(generation, rev, "invalidPayload")
                } else {
                    if (rev <= seenRevision) return
                    try {
                        val parts = tx.obj("replace")
                        val epoch = if (tx.has("contextEpoch")) tx.sequence("contextEpoch") else scene.context
                        val rawStyle = envelope.string("baseStyleJSON")
                        if (probe == null) applyScene(parts, epoch, rev, rawStyle)
                        else {
                            Trace.beginSection("TPBus scene apply")
                            val started = System.nanoTime()
                            try { applyScene(parts, epoch, rev, rawStyle) }
                            finally {
                                Trace.endSection()
                                probe.noteUpdate(parts.keys(), System.nanoTime() - started)
                            }
                        }
                        // Only applied revisions are seen: a rejected one (e.g. missingPath) can be resent with its paths.
                        seenRevision = rev
                    } catch (missing: MissingRouteShapes) {
                        reject(generation, rev, "missingRouteShape", missingRouteShapes = missing.keys)
                    } catch (missing: MissingPaths) {
                        reject(generation, rev, "missingPath", missing.refs)
                    } catch (_: Exception) {
                        reject(generation, rev, "invalidPayload")
                    }
                }
            }
            "requestCamera" -> {
                if (generationIn == generation && version == PROTOCOL_VERSION) {
                    probe?.noteCamera()
                    val o = envelope.obj("command")
                    val parsed = runCatching { CameraRequest.read(o) }.getOrNull()
                    if (parsed == null) camera.reject(o.id("id"), o.sequence("contextEpoch"))
                    else camera.request(parsed)
                }
            }
            "cancelCamera" -> if (generationIn == generation && version == PROTOCOL_VERSION) camera.cancel(envelope.id("cancelCommandId"))
        }
    }

    private fun applyScene(parts: JSONObject, epoch: Long, rev: Long, rawStyle: String?, whole: Boolean = false) {
        require(epoch >= scene.context)
        val parsed = Scene.read(parts, epoch, scene, whole)
        val baseStyle = rawStyle?.let(::validateBaseStyle)
        val resolution = ShapeResolution(assets.shapes)
        val next = if (parsed.transit === scene.transit) parsed else parsed.copy(transit = resolution.transit(parsed.transit))
        val delta = parts.optional("fleet")?.let(FleetDelta::read)?.let(resolution::fleet)
        // Validate both channels against the bundled data, before mutating the live scene or fleet.
        resolution.check()
        if (delta != null) fleet.commit(delta)
        val old = scene
        if (old.context != next.context) {
            surface.cancelTouches(keepLandedPress = true)
            camera.interruptAll()
            lastWatches.clear()
        }
        scene = next
        revision = rev
        emit(json("kind" to "sceneApplied", "generation" to generation, "revision" to revision))

        try {
            lastWatches.keys.retainAll(scene.watches.map { it.id }.toSet())
            if (old.profile != next.profile || old.rider != next.rider || old.interaction != next.interaction) applyEnvironment()
            if (old.viewport != next.viewport) camera.viewportChanged()
            if (old.transit !== next.transit || old.basemap.language != next.basemap.language) layers?.setTransit(scene, config)
            if (old.basemap.subdued != next.basemap.subdued) layers?.setLandmarks(scene.basemap.subdued, low)
            if (baseStyle != null && baseStyle != styleRequest) {
                styleRequest = baseStyle
                retryCount = 0
                stylePending = true
                if (renderEnabled) reloadStyle()
            }
            if (old != next || delta != null) overlay.setScene(overlayScene(), config, low, reduced, delta != null)
            camera.drain()
        } catch (_: Exception) { fail() }
    }

    fun suspend() {
        bridgeIn++
        suspended = true
        applyEnvironment()
    }

    fun resume(o: JSONObject) {
        bridgeIn++
        val rev = o.sequence("revision")
        if (rev >= seenRevision) {
            val snap = o.obj("snapshot")
            seenRevision = maxOf(seenRevision, rev)
            try {
                applyScene(snap, snap.sequence("contextEpoch"), rev, o.string("baseStyleJSON"), whole = true)
            } catch (missing: MissingRouteShapes) {
                reject(generation, rev, "missingRouteShape", missingRouteShapes = missing.keys)
            } catch (missing: MissingPaths) {
                reject(generation, rev, "missingPath", missing.refs)
            } catch (_: Exception) {
                reject(generation, rev, "invalidPayload")
            }
        }
        clock.reanchor()
        fleet.reanchor()
        suspended = false
        applyEnvironment()
    }

    fun applyConfig(raw: String): JSONObject {
        bridgeIn++
        val candidate = runCatching { StyleConfig.read(JSONObject(raw)) }.getOrNull()
        if (candidate != null) {
            config = candidate
            storage.save(candidate)
            fleet.limit = candidate.maxPaths
            layers?.setTransit(scene, config)
            applyEnvironment()
        }
        return json("accepted" to (candidate != null), "clamped" to (candidate?.clamped == true), "effectiveJson" to config.effective.toString())
    }

    private fun reloadStyle() {
        if (!renderEnabled || disposed || map == null) return
        stylePending = false
        fallbackStage = 0
        loadStyle(styleRequest)
    }

    private fun loadStyle(raw: String?) {
        val m = map ?: return
        clearLoadingTimeout()
        val serial = ++requestedStyleSerial
        layers = null
        surface.compositor.setExpectStamps(false)
        sawTile = false
        setBasemap("loading")
        if (phase != "initializing" && phase != "ready") setPhase("recovering")
        val builder = if (raw == null) {
            val bundled = activity.assets.open("public/style-liberty.json").bufferedReader().use { it.readText() }
            Style.Builder().fromJson(JSONObject(bundled).put("sprite", "asset://public/map/sprite/ofm").toString())
        } else Style.Builder().fromJson(raw)
        val zebra = CrossingStyle.color(raw?.let { runCatching { JSONObject(it) }.getOrNull() })
        m.setStyle(builder) { style ->
            if (disposed || serial != requestedStyleSerial) return@setStyle
            try {
                val installed = TransitStyle(style, assets.stops, sourceWrites, zebra)
                style.addLayer(FrameStamp.layer())
                surface.compositor.setExpectStamps(true)
                installed.setTransit(scene, config)
                installed.setLandmarks(scene.basemap.subdued, low)
                layers = installed
                loadedStyle = raw
                loadedStyleSerial = serial
                if (raw != null) storage.saveStyle(raw)
                if (renderEnabled) setPhase("ready")
            } catch (_: Exception) { main.post { if (!disposed && serial == requestedStyleSerial) styleFailed() } }
        }
        armLoadingTimeout()
    }

    private fun styleFailed() {
        if (!renderEnabled) return
        if (loadedStyleSerial != requestedStyleSerial && fallbackStage < 2) {
            val fallback = if (fallbackStage++ == 0) (loadedStyle ?: storage.style())?.takeUnless { it == styleRequest } else null
            if (fallback == null) fallbackStage = 2
            loadStyle(fallback)
        } else if (loadedStyleSerial != requestedStyleSerial) {
            fail()
        } else if (basemap != "usable") {
            setBasemap("unavailable")
            scheduleRetry()
        }
    }

    private fun scheduleRetry() {
        if (retryArmed || !renderEnabled || retryCount >= 3 || connectivity.activeNetwork == null) return
        retryArmed = true
        main.postDelayed(retry, 2000L shl retryCount)
    }

    private fun armLoadingTimeout() {
        if (!loadingArmed && renderEnabled && basemap == "loading") {
            loadingArmed = true
            main.postDelayed(loadingTimeout, 6500)
        }
    }

    private fun clearLoadingTimeout() { main.removeCallbacks(loadingTimeout); loadingArmed = false }
    private fun clearRetry() { main.removeCallbacks(retry); retryArmed = false }

    private fun fail() {
        if (phase == "failed" || disposed) return
        phase = "failed"
        basemap = "unavailable"
        applyEnvironment()
        status()
    }

    private fun acceptsTouch(x: Float, y: Float): Boolean = renderEnabled && map != null && scene.interaction.enabled &&
        scene.viewport.excluded.none { it.contains((x / density).toDouble(), (y / density).toDouble()) }

    private fun resolveTap(x: Float, y: Float): (() -> Unit)? {
        if (!acceptsTouch(x, y) || inputContext != scene.context) return null
        val m = map ?: return null
        val hits = (overlay.hits(x, y) + TransitStyle.hits(m, x, y, density))
            .sortedWith(SemanticHit.order).distinctBy { it.kind to it.id }
        val p = m.projection.fromScreenLocation(PointF(x, y))
        val epoch = scene.context
        val hitRevision = revision
        return { if (epoch == scene.context && acceptsTouch(x, y)) tap(Geo(p.longitude, p.latitude), hits, hitRevision) }
    }

    private fun tap(position: Geo, hits: List<SemanticHit>, hitRevision: Long) {
        emit(json("kind" to "tap", "generation" to generation, "contextEpoch" to scene.context, "sceneRevision" to hitRevision,
            "interactionId" to "tap-$generation-${++tapSeq}", "coordinate" to position.json(),
            "candidates" to JSONArray(hits.map(SemanticHit::json) + listOf(json("kind" to "map", "coordinate" to position.json())))))
    }

    private fun watches(record: Boolean): List<JSONObject> {
        val m = map ?: return emptyList()
        val band = camera.band()
        return scene.watches.map {
            val pt = it.point ?: it.vehicle?.let(overlay::drawnVehicle)
            val p = pt?.let { pos -> m.projection.toScreenLocation(pos.latLng()) }
            val inside = p != null && band.w > 0 && band.h > 0 && band.inset(it.margin)
                .contains((p.x / density).toDouble(), (p.y / density).toDouble())
            if (record) lastWatches[it.id] = inside
            json("id" to it.id, "inside" to inside)
        }
    }

    private fun reportWatchChanges() {
        if (!renderEnabled || scene.watches.isEmpty()) return
        for (w in watches(false)) {
            val old = lastWatches.put(w.id("id"), w.bool("inside"))
            if (old != null && old != w.bool("inside"))
                emit(json("kind" to "framingWatchChanged", "generation" to generation, "contextEpoch" to scene.context, "watch" to w))
        }
    }

    fun diagnostics() = json("generation" to generation, "presentedRevision" to revision, "basemapFrames" to basemapFrames,
        "overlayFrames" to overlay.frames, "overlayMotionTicks" to overlay.motionTicks, "overlayVehiclesVisible" to overlay.visibleCount,
        "overlayVehiclesTotal" to fleet.trackCount, "bridgeMessagesIn" to bridgeIn, "bridgeMessagesOut" to bridgeOut,
        "effectivePreferences" to config.preferences, "lowPowerMode" to low, "pinnedPathCount" to fleet.pinned.size,
        "cachedPathCount" to fleet.count,
        // Android-only: static data/assets and independent source re-writes.
        "stopCatalogSides" to assets.stopCount, "roadShapePatterns" to assets.shapes.count, "transitSourceWrites" to sourceWrites.json(),
        // Android-only, outside the v1 snapshot type: single-buffer composition counters.
        "composition" to json("mapLatches" to surface.compositor.mapLatches, "stampMisses" to surface.compositor.stampMisses,
            "composites" to surface.compositor.composites, "overlayOnlyComposites" to surface.compositor.overlayOnlyComposites))

    fun resetDiagnostics() {
        basemapFrames = 0; overlay.frames = 0; overlay.motionTicks = 0; bridgeIn = 0; bridgeOut = 0
        sourceWrites.reset()
        surface.compositor.resetCounters()
    }
    private fun setPhase(value: String) { if (phase != value) { phase = value; status() } }
    private fun setBasemap(value: String) {
        if (value != "loading") clearLoadingTimeout()
        if (value == "usable") { retryCount = 0; clearRetry() }
        if (basemap != value) { basemap = value; status() }
    }
    private fun status() = emit(json("kind" to "status", "status" to json("generation" to generation, "phase" to phase, "basemap" to basemap)))
    private fun reject(g: Long, rev: Long, reason: String, missing: List<PathRef>? = null, missingRouteShapes: List<String>? = null) =
        emit(json("kind" to "sceneRejected", "generation" to g, "revision" to rev, "reason" to reason,
            "recoverable" to (missing != null || missingRouteShapes != null),
            "missingPaths" to missing?.let { JSONArray(it.map(PathRef::json)) },
            "missingRouteShapes" to missingRouteShapes?.let(::JSONArray)))

    private fun emit(event: JSONObject) {
        bridgeOut++
        probe?.noteEvent(event.optString("kind"))
        emitEvent(event)
    }

    fun dispose() {
        if (disposed) return
        suspend()
        disposed = true
        if (powerRegistered) {
            activity.unregisterReceiver(powerReceiver)
            activity.contentResolver.unregisterContentObserver(motionObserver)
        }
        if (connectivityRegistered) connectivity.unregisterNetworkCallback(network)
        probe?.cancel()
        main.removeCallbacksAndMessages(null)
        overlay.afterDraw = null
        surface.dispose()
        setPhase("disposed")
    }
}
