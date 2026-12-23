package org.hinoka.tpbus

import org.hinoka.tpbus.LocationService.Companion.due
import org.hinoka.tpbus.LocationService.Companion.needsProvider
import org.hinoka.tpbus.LocationService.Companion.supersededByGps
import org.hinoka.tpbus.LocationService.Companion.unavailableWhenDisabled

/**
 * What [LocationLeases] needs from the device: permissions, the providers and the compass. [LocationService] backs it with
 * `LocationManager` and `SensorManager`; JVM tests back it with a fake, since the Android framework classes are stubs there.
 * [F] is the fix type (`android.location.Location` in the app).
 */
internal interface LocationDevices<F> {
    val precise: Boolean
    val granted: Boolean
    /** Whether the device has a rotation-vector sensor at all. */
    val hasCompass: Boolean
    fun hasProvider(provider: String): Boolean
    fun enabled(provider: String): Boolean
    /** Registers (or re-registers at a new interval) the provider's listener. May throw, e.g. a revoked permission. */
    fun requestUpdates(provider: String, interval: Long)
    fun removeUpdates(provider: String)
    fun lastKnown(provider: String): F?
    /** Starts compass readings; false when the sensor would not register. */
    fun startCompass(): Boolean
    fun stopCompass()
    /** Elapsed realtime, in ms (the clock fixes are stamped with). */
    fun now(): Long
    fun elapsedNanos(fix: F): Long
    fun accuracy(fix: F): Float?
}

/** One consumer's needs. Each consumer holds an independent lease keyed by an id of its choosing. */
internal data class LocationClient<F>(
    val interval: Long,
    val gpsOnly: Boolean = false,
    val heading: Boolean = false,
    val fix: (List<F>) -> Unit,
    val compass: (Double) -> Unit = {},
    val unavailable: () -> Unit = {},
)

/**
 * The lease book behind [LocationService]: which providers are registered and at what interval, when the compass runs, and
 * which fixes each lease receives. Not thread-safe; [LocationService] calls it on the main thread only.
 */
internal class LocationLeases<F>(private val devices: LocationDevices<F>) {
    private class Lease<F>(val client: LocationClient<F>, val last: MutableMap<String, Long> = HashMap()) {
        /** Newest GPS fix delivered to this lease (elapsed ms) and its accuracy, to keep coarse fixes from overriding it. */
        var gpsAt = Long.MIN_VALUE / 2
        var gpsAccuracy = Float.MAX_VALUE
    }
    private val clients = LinkedHashMap<Any, Lease<F>>()
    private val registered = HashMap<String, Long>()
    private var listeningHeading = false
    private var sample: F? = null
    /** Whether [sample] came with precise permission. One from before the person changed that is not used: an area is not a place. */
    private var samplePrecise = false

    /** Interval each provider is registered at (absent: not registered). */
    val registrations: Map<String, Long> get() = HashMap(registered)
    val compassRunning get() = listeningHeading
    val leaseCount get() = clients.size

    private fun needs(c: LocationClient<F>, provider: String) = needsProvider(provider, c.gpsOnly, devices.precise, devices.granted)

    /** Adds or changes one lease; a rejected change leaves the other clients subscribed and this one as it was. */
    fun listen(id: Any, client: LocationClient<F>) {
        check(devices.granted && (!client.gpsOnly || devices.precise))
        check(PROVIDERS.any { needs(client, it) && devices.enabled(it) })
        val previous = clients[id]
        clients[id] = Lease(client, previous?.last ?: HashMap()).also { lease ->
            previous?.let { lease.gpsAt = it.gpsAt; lease.gpsAccuracy = it.gpsAccuracy }
        }
        try {
            reconcile()
        } catch (error: Exception) {
            if (previous == null) clients.remove(id) else clients[id] = previous
            runCatching { reconcile() }
            throw error
        }
    }

    fun release(id: Any) {
        if (clients.remove(id) != null) runCatching { reconcile() }
    }

    /** The newest allowed fix no older than [maxAge] ms: the providers' last known fixes or the last one delivered. */
    fun latest(maxAge: Long): F? {
        if (!devices.granted) return null
        val now = devices.now()
        val cached = PROVIDERS.filter { it != GPS || devices.precise }.mapNotNull { runCatching { devices.lastKnown(it) }.getOrNull() }
        val allowedSample = sample?.takeIf { samplePrecise == devices.precise }
        return (cached + listOfNotNull(allowedSample)).filter {
            now - devices.elapsedNanos(it) / 1_000_000 in 0..maxAge
        }.maxByOrNull { devices.elapsedNanos(it) }
    }

    /** Fixes from [provider]: kept as the latest sample, then thinned per lease and handed out. Returns the newest fix, if allowed. */
    fun deliver(provider: String, fixes: List<F>): F? {
        if (!devices.granted || (provider == GPS && !devices.precise)) return null
        val latest = fixes.maxByOrNull { devices.elapsedNanos(it) } ?: return null
        if (devices.elapsedNanos(latest) >= (sample?.let { devices.elapsedNanos(it) } ?: 0)) {
            sample = latest
            samplePrecise = devices.precise
        }
        for ((id, lease) in clients.toList()) {
            if (clients[id] !== lease || !needs(lease.client, provider)) continue
            val accepted = fixes.filter {
                val at = devices.elapsedNanos(it) / 1_000_000
                val last = lease.last[provider]
                // While GPS is delivering, a coarser network fix would make the dot jump back and forth.
                val superseded = provider != GPS && supersededByGps(at, devices.accuracy(it), lease.gpsAt, lease.gpsAccuracy, lease.client.interval)
                (!superseded && due(at, last, lease.client.interval)).also { yes ->
                    if (yes) lease.last[provider] = at
                    if (yes && provider == GPS) {
                        lease.gpsAt = at
                        lease.gpsAccuracy = devices.accuracy(it) ?: Float.MAX_VALUE
                    }
                }
            }
            if (accepted.isNotEmpty()) lease.client.fix(accepted)
        }
        return latest
    }

    /** The user switched [provider] off: tell each client it leaves without fixes. */
    fun providerDisabled(provider: String) {
        clients.values.toList().filter {
            needs(it.client, provider) && unavailableWhenDisabled(it.client.gpsOnly, registered.keys.any { p -> p != provider && devices.enabled(p) })
        }.forEach { it.client.unavailable() }
    }

    /** One (already throttled) compass reading, in degrees from true north, to every lease that asked for heading. */
    fun compass(degrees: Double) {
        clients.values.toList().filter { it.client.heading }.forEach { it.client.compass(degrees) }
    }

    private fun reconcile() {
        for (provider in PROVIDERS) {
            val requested = clients.values.filter { needs(it.client, provider) }.minOfOrNull { it.client.interval }
            if (requested == registered[provider]) continue
            if (requested == null) {
                devices.removeUpdates(provider)
                registered.remove(provider)
            } else if (devices.hasProvider(provider)) {
                devices.requestUpdates(provider, requested)
                registered[provider] = requested
            }
        }
        val heading = devices.hasCompass && clients.values.any { it.client.heading }
        if (heading && !listeningHeading) listeningHeading = devices.startCompass()
        if (!heading && listeningHeading) { devices.stopCompass(); listeningHeading = false }
    }

    companion object {
        // LocationManager.GPS_PROVIDER and NETWORK_PROVIDER, spelled out so the JVM tests need no framework class.
        const val GPS = "gps"
        const val NETWORK = "network"
        val PROVIDERS = listOf(GPS, NETWORK)
    }
}
