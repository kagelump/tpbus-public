package org.hinoka.tpbus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The start/stop lifecycle of the shared Android location service: which providers are registered at what interval as
 * leases come and go, the compass, permission changes, a failed registration, a switched-off provider and `latest()`. The
 * service's pure rules are in [LocationServiceTest]; this drives [LocationLeases] through a fake device.
 */
class LocationLeasesTest {
    private data class Fix(val provider: String, val atMs: Long, val accuracy: Float? = 10f)

    private class FakeDevices : LocationDevices<Fix> {
        override var precise = true
        var coarse = true
        override val granted get() = precise || coarse
        override var hasCompass = true
        var compassRegisters = true
        val providers = mutableSetOf("gps", "network")
        val disabled = mutableSetOf<String>()
        var failRequest: String? = null
        val lastKnown = HashMap<String, Fix>()
        var clock = 100_000L
        /** Every registration change, in order: "gps@1000", "-network", "compass", "-compass". */
        val log = mutableListOf<String>()
        override fun hasProvider(provider: String) = provider in providers
        override fun enabled(provider: String) = provider in providers && provider !in disabled
        override fun requestUpdates(provider: String, interval: Long) {
            if (provider == failRequest) throw SecurityException("revoked")
            log += "$provider@$interval"
        }
        override fun removeUpdates(provider: String) { log += "-$provider" }
        override fun lastKnown(provider: String) = if (provider == "network" && "network-throws" in disabled) error("boom") else lastKnown[provider]
        override fun startCompass() = compassRegisters.also { if (it) log += "compass" }
        override fun stopCompass() { log += "-compass" }
        override fun now() = clock
        override fun elapsedNanos(fix: Fix) = fix.atMs * 1_000_000
        override fun accuracy(fix: Fix) = fix.accuracy
    }

    private lateinit var device: FakeDevices
    private lateinit var leases: LocationLeases<Fix>
    private val received = HashMap<String, MutableList<Fix>>()
    private val compass = HashMap<String, MutableList<Double>>()
    private val unavailable = mutableListOf<String>()

    private fun client(name: String, interval: Long, gpsOnly: Boolean = false, heading: Boolean = false) = LocationClient<Fix>(
        interval, gpsOnly, heading,
        fix = { received.getOrPut(name) { mutableListOf() }.addAll(it) },
        compass = { compass.getOrPut(name) { mutableListOf() }.add(it) },
        unavailable = { unavailable += name },
    )

    @Before fun setUp() {
        device = FakeDevices()
        leases = LocationLeases(device)
    }

    @Test fun oneLeaseRegistersBothProvidersAndReleasingItStopsThem() {
        leases.listen("watch", client("watch", 1000))
        assertEquals(listOf("gps@1000", "network@1000"), device.log)
        assertEquals(mapOf("gps" to 1000L, "network" to 1000L), leases.registrations)
        leases.release("watch")
        assertEquals(listOf("gps@1000", "network@1000", "-gps", "-network"), device.log)
        assertTrue(leases.registrations.isEmpty())
        assertEquals(0, leases.leaseCount)
    }

    @Test fun theFastestLeaseSetsTheIntervalAndLeavingRestoresTheSlowerOne() {
        leases.listen("watch", client("watch", 1000))
        leases.listen("locate", client("locate", 500))
        leases.release("locate")
        assertEquals(listOf("gps@1000", "network@1000", "gps@500", "network@500", "gps@1000", "network@1000"), device.log)
    }

    @Test fun anUnchangedIntervalDoesNotReregister() {
        leases.listen("watch", client("watch", 1000))
        leases.listen("other", client("other", 1000))
        leases.listen("watch", client("watch", 1000)) // the same lease again (a resume)
        leases.release("other")
        assertEquals(listOf("gps@1000", "network@1000"), device.log)
    }

    @Test fun releasingTwiceOrAnUnknownLeaseChangesNothing() {
        leases.listen("watch", client("watch", 1000))
        leases.release("watch")
        leases.release("watch")
        leases.release("never")
        assertEquals(listOf("gps@1000", "network@1000", "-gps", "-network"), device.log)
    }

    @Test fun aGpsOnlyLeaseRegistersOnlyGps() {
        leases.listen("ride", client("ride", 1000, gpsOnly = true))
        assertEquals(listOf("gps@1000"), device.log)
        leases.listen("watch", client("watch", 2000))
        assertEquals(listOf("gps@1000", "network@2000"), device.log) // GPS stays at the ride's faster interval
        leases.release("ride")
        assertEquals(listOf("gps@1000", "network@2000", "gps@2000"), device.log)
    }

    @Test fun approximatePermissionUsesTheNetworkProviderOnly() {
        device.precise = false
        leases.listen("watch", client("watch", 1000))
        assertEquals(listOf("network@1000"), device.log)
        assertThrows(IllegalStateException::class.java) { leases.listen("ride", client("ride", 1000, gpsOnly = true)) }
        assertEquals(1, leases.leaseCount)
    }

    @Test fun aLeaseIsRefusedWithoutPermissionOrWithEveryProviderOff() {
        device.precise = false
        device.coarse = false
        assertThrows(IllegalStateException::class.java) { leases.listen("watch", client("watch", 1000)) }
        device.precise = true
        device.coarse = true
        device.disabled += setOf("gps", "network")
        assertThrows(IllegalStateException::class.java) { leases.listen("watch", client("watch", 1000)) }
        assertTrue(device.log.isEmpty())
        assertEquals(0, leases.leaseCount)
    }

    @Test fun aMissingProviderIsSkipped() {
        device.providers -= "network"
        leases.listen("watch", client("watch", 1000))
        assertEquals(listOf("gps@1000"), device.log)
        assertEquals(mapOf("gps" to 1000L), leases.registrations)
    }

    @Test fun aFailedRegistrationRollsBackOnlyThatLease() {
        leases.listen("watch", client("watch", 1000))
        device.failRequest = "network"
        assertThrows(SecurityException::class.java) { leases.listen("locate", client("locate", 500)) }
        // GPS was already moved to 500 ms when the network request failed; the rollback puts it back for the remaining lease.
        assertEquals(listOf("gps@1000", "network@1000", "gps@500", "gps@1000"), device.log)
        assertEquals(1, leases.leaseCount)
        assertEquals(mapOf("gps" to 1000L, "network" to 1000L), leases.registrations)
    }

    @Test fun aFailedChangeKeepsTheLeasesPreviousNeeds() {
        leases.listen("watch", client("watch", 1000))
        device.failRequest = "gps"
        assertThrows(SecurityException::class.java) { leases.listen("watch", client("watch", 250)) }
        device.failRequest = null
        leases.deliver("gps", listOf(Fix("gps", 200_000)))
        leases.deliver("gps", listOf(Fix("gps", 200_500))) // too soon for the restored 1 s lease
        assertEquals(listOf(Fix("gps", 200_000)), received["watch"])
    }

    @Test fun theCompassRunsWhileAnyLeaseWantsHeading() {
        leases.listen("watch", client("watch", 1000, heading = true))
        leases.listen("locate", client("locate", 500))
        assertTrue(leases.compassRunning)
        leases.compass(42.0)
        assertEquals(listOf(42.0), compass["watch"])
        assertNull(compass["locate"])
        leases.listen("watch", client("watch", 1000)) // the page stops asking for heading
        assertFalse(leases.compassRunning)
        leases.release("locate")
        leases.release("watch")
        assertEquals(1, device.log.count { it == "compass" })
        assertEquals(1, device.log.count { it == "-compass" })
    }

    @Test fun noCompassWhenTheSensorIsMissingOrRefusesToRegister() {
        device.hasCompass = false
        leases.listen("watch", client("watch", 1000, heading = true))
        assertFalse(leases.compassRunning)
        device.hasCompass = true
        device.compassRegisters = false
        leases.listen("watch", client("watch", 1000, heading = true))
        assertFalse(leases.compassRunning)
        leases.release("watch")
        assertFalse("-compass" in device.log) // nothing to unregister
    }

    @Test fun eachLeaseIsThinnedToItsOwnInterval() {
        leases.listen("watch", client("watch", 1000))
        leases.listen("locate", client("locate", 500))
        for (at in listOf(200_000L, 200_500L, 201_000L)) leases.deliver("gps", listOf(Fix("gps", at)))
        assertEquals(listOf(200_000L, 200_500L, 201_000L), received["locate"]!!.map { it.atMs })
        assertEquals(listOf(200_000L, 201_000L), received["watch"]!!.map { it.atMs })
    }

    @Test fun aGpsOnlyLeaseNeverSeesNetworkFixes() {
        leases.listen("ride", client("ride", 1000, gpsOnly = true))
        leases.listen("watch", client("watch", 1000))
        leases.deliver("network", listOf(Fix("network", 200_000, 30f)))
        assertNull(received["ride"])
        assertEquals(1, received["watch"]!!.size)
    }

    @Test fun aCoarserNetworkFixYieldsToRecentGpsPerLease() {
        leases.listen("watch", client("watch", 1000))
        leases.deliver("gps", listOf(Fix("gps", 200_000, 5f)))
        leases.deliver("network", listOf(Fix("network", 201_000, 40f)))
        leases.deliver("network", listOf(Fix("network", 211_000, 40f))) // GPS quiet for 11 s: the network fix is used again
        assertEquals(listOf("gps", "network"), received["watch"]!!.map { it.provider })
        assertEquals(211_000L, received["watch"]!!.last().atMs)
    }

    @Test fun aLeaseKeepsItsThinningStateAcrossAChange() {
        leases.listen("watch", client("watch", 1000))
        leases.deliver("gps", listOf(Fix("gps", 200_000)))
        leases.listen("watch", client("watch", 1000, heading = true))
        leases.deliver("gps", listOf(Fix("gps", 200_400))) // still within the interval of the fix delivered before the change
        assertEquals(1, received["watch"]!!.size)
    }

    @Test fun aReleasedLeaseGetsNoFurtherFixes() {
        leases.listen("watch", client("watch", 1000))
        leases.listen("locate", client("locate", 500, gpsOnly = true))
        leases.release("locate")
        leases.deliver("gps", listOf(Fix("gps", 200_000)))
        assertNull(received["locate"])
        assertEquals(1, received["watch"]!!.size)
    }

    @Test fun aLeaseReleasedFromAFixCallbackGetsNothingMore() {
        leases.listen("first", LocationClient<Fix>(500, fix = { leases.release("other") }))
        leases.listen("other", client("other", 500))
        leases.deliver("gps", listOf(Fix("gps", 200_000)))
        assertNull(received["other"])
    }

    @Test fun fixesArriveOnlyWithPermission() {
        leases.listen("watch", client("watch", 1000))
        device.precise = false // the user downgraded to approximate while the watch ran
        assertNull(leases.deliver("gps", listOf(Fix("gps", 200_000))))
        assertNull(received["watch"])
        device.coarse = false
        assertNull(leases.deliver("network", listOf(Fix("network", 200_000))))
        assertNull(received["watch"])
    }

    @Test fun aSwitchedOffProviderReportsOnlyTheLeasesLeftWithoutFixes() {
        leases.listen("ride", client("ride", 1000, gpsOnly = true))
        leases.listen("watch", client("watch", 1000))
        device.disabled += "gps"
        leases.providerDisabled("gps")
        assertEquals(listOf("ride"), unavailable) // the watch still has the network provider
        device.disabled += "network"
        leases.providerDisabled("network")
        assertEquals(listOf("ride", "watch"), unavailable)
    }

    @Test fun latestPicksTheNewestFreshFix() {
        device.lastKnown["gps"] = Fix("gps", 95_000)
        device.lastKnown["network"] = Fix("network", 98_000)
        assertEquals(Fix("network", 98_000), leases.latest(60_000))
        assertNull(leases.latest(1_000)) // both older than a second
    }

    @Test fun latestIncludesTheLastDeliveredFixAndIgnoresFutureStamps() {
        device.lastKnown["gps"] = Fix("gps", 95_000)
        leases.listen("watch", client("watch", 1000))
        leases.deliver("network", listOf(Fix("network", 99_000)))
        assertEquals(Fix("network", 99_000), leases.latest(60_000))
        device.lastKnown["gps"] = Fix("gps", 100_500) // stamped after "now"
        assertEquals(Fix("network", 99_000), leases.latest(60_000))
    }

    @Test fun latestRespectsPermission() {
        device.lastKnown["gps"] = Fix("gps", 99_000)
        device.lastKnown["network"] = Fix("network", 90_000)
        device.precise = false
        assertEquals(Fix("network", 90_000), leases.latest(60_000)) // no GPS fix without precise permission
        device.coarse = false
        assertNull(leases.latest(60_000))
    }

    @Test fun latestDropsAGpsSampleAfterPreciseIsRevoked() {
        leases.listen("watch", client("watch", 1000))
        val fix = Fix("gps", 99_500)
        assertSame(fix, leases.deliver("gps", listOf(fix)))
        assertEquals(fix, leases.latest(60_000))
        device.precise = false
        assertNull(leases.latest(60_000))
    }

    @Test fun latestDropsAnApproximateSampleAfterPreciseIsAllowed() {
        device.precise = false
        leases.listen("watch", client("watch", 1000))
        val area = Fix("network", 99_500, accuracy = 2000f)
        leases.deliver("network", listOf(area))
        assertEquals(area, leases.latest(60_000))
        device.precise = true
        assertNull(leases.latest(60_000))
    }

    @Test fun latestSurvivesAProviderThatThrows() {
        device.lastKnown["gps"] = Fix("gps", 99_000)
        device.disabled += "network-throws"
        assertEquals(Fix("gps", 99_000), leases.latest(60_000))
    }

    @Test fun anOlderBatchDoesNotReplaceTheNewerSample() {
        leases.listen("watch", client("watch", 1000))
        leases.deliver("gps", listOf(Fix("gps", 99_500)))
        leases.deliver("network", listOf(Fix("network", 99_000)))
        assertEquals(Fix("gps", 99_500), leases.latest(60_000))
    }
}
