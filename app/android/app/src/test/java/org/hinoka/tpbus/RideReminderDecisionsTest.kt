package org.hinoka.tpbus

import java.io.File
import org.hinoka.tpbus.RideReminderPolicy.Outcome
import org.hinoka.tpbus.RideReminderPolicy.Text
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The get-off reminder's shared decisions (app/tests/fixtures/ride-reminder/decisions.json) against RideReminderPolicy.kt. The same file is
 * read by tests/native/RideReminderPolicyTests.swift and the TypeScript simulator's tests, so the three cannot drift apart.
 */
class RideReminderDecisionsTest {
    private val p = RideReminderPolicy

    // Found beside the renderer's wire fixtures, whose directory build.gradle passes in (no Gradle change for this file).
    private val fixture: JSONObject = run {
        val wire = System.getProperty("tpbus.wireContract") ?: "../../tests/fixtures/renderer/wire-contract"
        JSONObject(File(File(wire).parentFile.parentFile, "ride-reminder/decisions.json").readText())
    }

    private fun cases(section: String): List<JSONObject> = fixture.getJSONArray(section).let { a -> (0 until a.length()).map { a.getJSONObject(it) } }
    private fun result(a: JSONArray) = DoubleArray(a.length()) { a.getDouble(it) }
    private fun JSONObject.str(key: String): String? = if (isNull(key)) null else getString(key)
    private fun JSONObject.current(): Pair<String?, Boolean> =
        if (isNull("current")) null to false else getJSONObject("current").let { it.getString("id") to it.getBoolean("active") }

    @Test fun outcomes() {
        for (c in cases("outcome")) {
            val want = c.getJSONObject("expect")
            val got = p.outcome(result(c.getJSONArray("result")))
            if (want.has("missed")) {
                assertEquals(c.getString("name"), Outcome.Missed, got)
                continue
            }
            val w = want.getJSONObject("progress")
            val v = w.getJSONObject("values")
            val values = v.keys().asSequence().associateWith { v.getDouble(it) }
            assertEquals(c.getString("name"), Outcome.Progress(w.getString("state"), w.str("reason"), w.getString("confidence"), values), got)
        }
    }

    @Test fun alerts() {
        for (c in cases("alert")) {
            val got = p.outcome(result(c.getJSONArray("result")))
            val kind = (got as? Outcome.Alert)?.let { p.alertKind(it.next) }
            assertEquals(c.getString("name"), c.str("expect"), kind)
        }
    }

    @Test fun repeats() {
        val at = fixture.getJSONArray("alertRepeatsMs")
        assertEquals((0 until at.length()).map { at.getLong(it) }, p.ALERT_REPEATS_MS)
        for (c in cases("repeats")) {
            val since = if (c.isNull("sinceTouchMs")) null else c.getLong("sinceTouchMs")
            assertEquals(c.getString("name"), c.getBoolean("expect"), p.repeats(c.getBoolean("appOnScreen"), since))
        }
        for (c in cases("passedStop")) {
            val nearest = if (c.isNull("nearest")) Double.POSITIVE_INFINITY else c.getDouble("nearest")
            assertEquals(c.getString("name"), c.getBoolean("expect"), p.passedStop(nearest, c.getDouble("away")))
        }
    }

    @Test fun setAsideAndKeepsAlert() {
        for (c in cases("setAside")) assertEquals(c.getString("name"), c.getBoolean("expect"), p.setAside(result(c.getJSONArray("result"))))
        for (c in cases("keepsAlert")) assertEquals(c.getString("name"), c.getBoolean("expect"), p.keepsAlert(result(c.getJSONArray("result"))))
    }

    @Test fun decisive() {
        for (c in cases("decisive")) {
            val results = c.getJSONArray("results").let { a -> (0 until a.length()).map { result(a.getJSONArray(it)) } }
            val want = if (c.isNull("expect")) null else c.getInt("expect")
            assertEquals(c.getString("name"), want, p.decisive(results))
        }
    }

    @Test fun servedProgress() {
        fun JSONObject.int(key: String): Int? = if (isNull(key)) null else getInt(key)
        for (c in cases("served")) {
            val marks = c.getJSONArray("passBy").let { a -> List(a.length()) { a.getInt(it) == 1 } }
            val want = c.getJSONObject("expect").let { RideReminderPolicy.Served(it.int("lastPassed"), it.int("next"), it.int("remaining")) }
            assertEquals(c.getString("name"), want, p.served(c.int("lastPassed"), c.int("next"), c.int("remaining"), c.int("destination"), marks))
        }
    }

    @Test fun requests() {
        for (c in cases("stopConflicts")) {
            val (id, active) = c.current()
            assertEquals(c.getString("name"), c.getBoolean("expect"), p.stopConflicts(id, active, c.getString("sessionId")))
        }
        for (c in cases("startConflicts")) {
            val (id, active) = c.current()
            assertEquals(c.getString("name"), c.getBoolean("expect"), p.startConflicts(id, active, c.str("replaceSessionId"), c.getString("sessionId")))
        }
    }

    @Test fun endings() {
        for (c in cases("expired"))
            assertEquals(c.getString("name"), c.getBoolean("expect"), p.expired(c.str("state"), c.getLong("expiresAtMs"), c.getLong("now")))
        for (c in cases("announcesEnd"))
            assertEquals(
                c.getString("name"),
                c.getBoolean("expect"),
                p.announcesEnd(c.getString("state"), c.str("reason"), c.getBoolean("announce"), c.getBoolean("foreground")),
            )
    }

    @Test fun texts() {
        fun text(o: JSONObject) = Text(o.getString("title"), o.getString("body"))
        for (c in cases("alertText"))
            assertEquals(
                c.toString(),
                text(c.getJSONObject("expect")),
                p.alertText(c.getString("kind") == "next", c.getBoolean("proximity"), c.getBoolean("zh"), c.getString("destination")),
            )
        for (c in cases("readyText"))
            assertEquals(c.toString(), text(c.getJSONObject("expect")), p.readyText(c.getBoolean("zh"), c.getString("destination")))
        for (c in cases("pastText"))
            assertEquals(
                c.toString(), text(c.getJSONObject("expect")),
                p.pastText(c.getBoolean("zh"), c.getString("destination"), if (c.isNull("next")) null else c.getString("next"), c.getBoolean("left")),
            )
        for (c in cases("namesNext")) assertEquals(c.toString(), c.getBoolean("expect"), p.namesNext(c.getDouble("aheadM")))
        for (c in cases("endText"))
            assertEquals(c.toString(), text(c.getJSONObject("expect")), p.endText(c.getBoolean("missed"), c.getBoolean("zh"), c.getString("destination")))
    }
}
