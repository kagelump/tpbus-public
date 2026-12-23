package org.hinoka.tpbus

import android.Manifest
import android.location.Location
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject

@CapacitorPlugin(name = "TPBusLocation", permissions = [
    Permission(alias = "location", strings = [Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION]),
])
class LocationServicePlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private val service get() = LocationService.get(context)
    private val watch = Any()
    private class Pending(val call: PluginCall, val timeout: Runnable) {
        var best: Location? = null
    }
    private val requests = LinkedHashMap<Any, Pending>()
    private var watching = false
    private var wantsHeading = false
    private var foreground = true

    private fun permission(): JSObject = JSObject().put("location", if (service.granted) "granted" else when (getPermissionState("location")) {
        PermissionState.DENIED -> "denied"
        else -> "prompt"
    })

    @PluginMethod
    override fun checkPermissions(call: PluginCall) = ui { call.resolve(permission()) }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) = ui {
        if (service.granted) call.resolve(permission()) else requestPermissionForAlias("location", call, "locationPermission")
    }

    @PermissionCallback
    private fun locationPermission(call: PluginCall) = ui { call.resolve(permission()) }

    @PluginMethod
    fun getCurrentPosition(call: PluginCall) = ui {
        if (!service.granted) return@ui call.reject("Location permission denied")
        val high = call.getBoolean("enableHighAccuracy", true) == true
        val approximate = !service.precise
        LocationService.knownFixMaxAge(high, approximate)?.let(service::latest)?.let { return@ui call.resolve(fix(it)) }
        val id = Any()
        // At the timeout, settle for the best fix seen rather than failing (approximate only: or the last one known, up to half an hour old).
        val timeout = Runnable {
            val best = requests[id]?.best ?: if (approximate) service.latest(LocationService.APPROXIMATE_FALLBACK_MS) else null
            if (finish(id)) best?.let { call.resolve(fix(it)) } ?: noFix(call, "Location timed out")
        }
        val pending = Pending(call, timeout)
        requests[id] = pending
        val started = runCatching {
            service.listen(id, LocationService.Client(500, fix = { fixes ->
                val f = fixes.last()
                if (pending.best.let { it == null || !it.hasAccuracy() || (f.hasAccuracy() && f.accuracy <= it.accuracy) }) pending.best = f
                if (LocationService.answers(f.provider, if (f.hasAccuracy()) f.accuracy else null, approximate) && finish(id)) {
                    call.resolve(fix(f))
                }
            }, unavailable = {
                val best = pending.best
                if (finish(id)) best?.let { call.resolve(fix(it)) } ?: noFix(call, "Location unavailable")
            }))
        }.isSuccess
        if (started) main.postDelayed(timeout, LocationService.oneShotTimeout((call.getInt("timeout", 10_000) ?: 10_000).toLong(), approximate))
        else if (finish(id)) noFix(call, "Location unavailable")
    }

    /** No fix to answer with. When only an approximate location is allowed and GPS is on, turning on precise location would bring one, so
     *  the code says that; the message is a timeout's, which a page that does not know the code reads. */
    private fun noFix(call: PluginCall, message: String) =
        if (!service.precise && service.gpsOn) call.reject("Location timed out", "APPROXIMATE") else call.reject(message)

    @PluginMethod
    fun startWatch(call: PluginCall) = ui {
        watching = true
        wantsHeading = call.getBoolean("heading", false) == true
        if (syncWatch()) call.resolve() else { watching = false; call.reject("Location unavailable") }
    }

    @PluginMethod
    fun stopWatch(call: PluginCall) = ui { watching = false; syncWatch(); call.resolve() }

    private fun syncWatch(): Boolean {
        if (!watching || !foreground) { service.release(watch); return true }
        return runCatching {
            service.listen(watch, LocationService.Client(1000, heading = wantsHeading,
                fix = { notifyListeners("fix", fix(it.last())) },
                compass = { notifyListeners("heading", JSObject().put("deg", it)) },
                unavailable = { notifyListeners("error", JSObject().put("code", 2).put("message", "Location unavailable")) }))
        }.isSuccess
    }

    private fun finish(id: Any): Boolean {
        val pending = requests.remove(id) ?: return false
        main.removeCallbacks(pending.timeout)
        service.release(id)
        return true
    }

    override fun handleOnResume() {
        foreground = true
        // E.g. location switched off while paused: tell JS instead of silently waiting for fixes.
        if (!syncWatch()) notifyListeners("error", JSObject().put("code", 2).put("message", "Location unavailable"))
    }
    // A pause (system dialog, app switch) keeps one-shot requests running until their own timeout.
    override fun handleOnPause() { foreground = false; syncWatch() }
    override fun handleOnDestroy() {
        watching = false
        handleOnPause()
        for (id in requests.keys.toList()) requests[id]?.call?.let { call -> if (finish(id)) call.reject("Location unavailable") }
    }

    /** `approximate` only when the person allows no better: the fix is then an area of about 2 km. */
    private fun fix(p: Location) = JSObject().put("lat", p.latitude).put("lon", p.longitude)
        .put("accuracy", if (p.hasAccuracy()) p.accuracy else JSONObject.NULL)
        .put("course", if (p.hasBearing()) p.bearing else JSONObject.NULL)
        .put("speed", if (p.hasSpeed()) p.speed else JSONObject.NULL)
        .put("takenAt", LocationService.takenAt(System.currentTimeMillis(), SystemClock.elapsedRealtimeNanos(), p.elapsedRealtimeNanos, p.time))
        .apply { if (!service.precise) put("approximate", true) }
    private fun ui(action: () -> Unit) = activity.runOnUiThread(action)
}
