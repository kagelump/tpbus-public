package org.hinoka.tpbus

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.GeomagneticField
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat

/** Process-owned device fixes. Every consumer has an independent main-thread lease; the lease rules live in [LocationLeases]. */
internal class LocationService private constructor(context: Context) {
    private val manager = context.getSystemService(LocationManager::class.java)
    private val sensors = context.getSystemService(SensorManager::class.java)
    private val rotation = sensors.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
    private val main = Handler(Looper.getMainLooper())
    private val app = context.applicationContext

    data class Client(
        val interval: Long,
        val gpsOnly: Boolean = false,
        val heading: Boolean = false,
        val fix: (List<Location>) -> Unit,
        val compass: (Double) -> Unit = {},
        val unavailable: () -> Unit = {},
    )
    private val matrix = FloatArray(9)
    private val orientation = FloatArray(3)
    private var declination = 0f
    private var declinationAt = 0L
    private var lastHeadingAt = 0L
    private val compass = object : SensorEventListener {
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
        override fun onSensorChanged(event: SensorEvent) {
            if (event.accuracy == SensorManager.SENSOR_STATUS_UNRELIABLE) return
            val now = SystemClock.elapsedRealtime()
            if (!headingDue(now, lastHeadingAt)) return
            lastHeadingAt = now
            SensorManager.getRotationMatrixFromVector(matrix, event.values)
            SensorManager.getOrientation(matrix, orientation)
            leases.compass(trueHeading(orientation[0].toDouble(), declination))
        }
    }
    private val listeners: Map<String, LocationListener> = LocationLeases.PROVIDERS.associateWith { provider ->
        @Suppress("OVERRIDE_DEPRECATION")
        object : LocationListener {
            override fun onLocationChanged(location: Location) = deliver(provider, listOf(location))
            override fun onLocationChanged(locations: MutableList<Location>) = deliver(provider, locations)
            override fun onProviderEnabled(provider: String) = Unit
            override fun onProviderDisabled(provider: String) { leases.providerDisabled(provider) }
            override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) = Unit
        }
    }

    private fun allowed(permission: String) = ContextCompat.checkSelfPermission(app, permission) == PackageManager.PERMISSION_GRANTED
    val precise get() = allowed(Manifest.permission.ACCESS_FINE_LOCATION)
    val gpsOn get() = devices.enabled(LocationManager.GPS_PROVIDER)
    val granted get() = precise || allowed(Manifest.permission.ACCESS_COARSE_LOCATION)

    private val devices: LocationDevices<Location> = object : LocationDevices<Location> {
        override val precise get() = this@LocationService.precise
        override val granted get() = this@LocationService.granted
        override val hasCompass get() = rotation != null
        override fun hasProvider(provider: String) = manager.allProviders.contains(provider)
        override fun enabled(provider: String) = runCatching { manager.isProviderEnabled(provider) }.getOrDefault(false)
        @SuppressLint("MissingPermission")
        override fun requestUpdates(provider: String, interval: Long) {
            manager.requestLocationUpdates(provider, interval, 0f, listeners.getValue(provider), main.looper)
        }
        override fun removeUpdates(provider: String) { manager.removeUpdates(listeners.getValue(provider)) }
        @SuppressLint("MissingPermission")
        override fun lastKnown(provider: String): Location? = manager.getLastKnownLocation(provider)
        override fun startCompass() = sensors.registerListener(compass, rotation, SensorManager.SENSOR_DELAY_UI, main)
        override fun stopCompass() { sensors.unregisterListener(compass) }
        override fun now() = SystemClock.elapsedRealtime()
        override fun elapsedNanos(fix: Location) = fix.elapsedRealtimeNanos
        override fun accuracy(fix: Location) = if (fix.hasAccuracy()) fix.accuracy else null
    }
    private val leases: LocationLeases<Location> = LocationLeases(devices)

    /** Changes one lease; a rejected change leaves the other clients subscribed. */
    fun listen(id: Any, client: Client) {
        check(Looper.myLooper() == Looper.getMainLooper())
        leases.listen(id, LocationClient(client.interval, client.gpsOnly, client.heading, client.fix, client.compass, client.unavailable))
    }

    fun release(id: Any) { leases.release(id) }

    fun latest(maxAge: Long): Location? = leases.latest(maxAge)

    private fun deliver(provider: String, fixes: List<Location>) {
        val latest = leases.deliver(provider, fixes) ?: return
        val now = SystemClock.elapsedRealtime()
        if (declinationAt == 0L || now - declinationAt > 60_000) {
            declinationAt = now
            declination = GeomagneticField(latest.latitude.toFloat(), latest.longitude.toFloat(), latest.altitude.toFloat(), latest.time).declination
        }
    }

    companion object {
        private const val GPS_PREFERENCE_MS = 10_000L
        private const val HEADING_EVERY_MS = 125L
        /** A fix this accurate anchors a nearby search, whichever provider it came from. */
        private const val GOOD_ENOUGH_M = 50f
        /** An app allowed only an approximate location gets a new fix at most every 10 minutes (Android's MIN_COARSE_INTERVAL_MS), so one this
         *  old is the newest there is. */
        private const val APPROXIMATE_KNOWN_MS = 600_000L
        /** With no newer approximate fix by the timeout, one this old still says which part of town: LAST_FIX_MAX_MS in core/user-fix.ts. */
        internal const val APPROXIMATE_FALLBACK_MS = 1_800_000L
        /** An approximate one-shot ends this much before the page's own timer, so the page hears its answer. */
        private const val APPROXIMATE_HEAD_START_MS = 1000L

        /** How old a known fix may be to answer a one-shot at once; null when a precise, high-accuracy one waits for a new fix. */
        internal fun knownFixMaxAge(high: Boolean, approximate: Boolean): Long? =
            if (approximate) APPROXIMATE_KNOWN_MS else if (high) null else 60_000L

        /** Whether a new fix ends a one-shot now: GPS or a fix good enough, or any fix when only an approximate location is allowed. */
        internal fun answers(provider: String?, accuracy: Float?, approximate: Boolean) =
            approximate || provider == LocationManager.GPS_PROVIDER || (accuracy != null && accuracy <= GOOD_ENOUGH_M)

        /** How long a one-shot waits, from the page's [timeout] (ms). */
        internal fun oneShotTimeout(timeout: Long, approximate: Boolean) =
            (if (approximate) timeout - APPROXIMATE_HEAD_START_MS else timeout).coerceIn(1, 60_000)

        /** Whether a client listens to [provider]: GPS needs precise permission; the network provider any permission, unless the client is GPS-only. */
        internal fun needsProvider(provider: String, gpsOnly: Boolean, precise: Boolean, granted: Boolean) =
            if (provider == LocationManager.GPS_PROVIDER) precise else !gpsOnly && granted

        /** A fix at [at] (elapsed ms) is delivered when it is the provider's first for the lease or at least 80% of the interval after the last. */
        internal fun due(at: Long, last: Long?, interval: Long) = last == null || at - last >= interval * 0.8

        /** A provider switched off leaves a client without fixes when it is GPS-only or no other registered provider is still on. */
        internal fun unavailableWhenDisabled(gpsOnly: Boolean, otherProviderEnabled: Boolean) = gpsOnly || !otherProviderEnabled

        /** When a fix was taken, on the phone's own clock (epoch ms), from its age: [Location.getTime] is GPS time, so on a phone whose clock
         *  is off the page would read a new fix as an old one and draw the dot grey. A fix with no monotonic stamp keeps its own time. */
        internal fun takenAt(wallMs: Long, elapsedNanos: Long, fixElapsedNanos: Long, fixWallMs: Long) =
            if (fixElapsedNanos > 0) wallMs - (elapsedNanos - fixElapsedNanos) / 1_000_000 else fixWallMs

        /** Compass readings go out at most every 125 ms. */
        internal fun headingDue(now: Long, lastAt: Long) = now - lastAt >= HEADING_EVERY_MS

        /** Degrees clockwise from true north, in [0, 360), from the rotation-vector azimuth (radians, magnetic) and the local declination. */
        internal fun trueHeading(azimuthRad: Double, declination: Float) = (Math.toDegrees(azimuthRad) + declination + 360) % 360

        /** A network fix at [at] yields to a GPS fix delivered within the window unless it is at least as accurate. */
        internal fun supersededByGps(at: Long, accuracy: Float?, gpsAt: Long, gpsAccuracy: Float, interval: Long) =
            at - gpsAt < maxOf(interval * 3, GPS_PREFERENCE_MS) && (accuracy == null || accuracy > gpsAccuracy)

        private var instance: LocationService? = null
        fun get(context: Context): LocationService = instance ?: LocationService(context.applicationContext).also { instance = it }
    }
}
