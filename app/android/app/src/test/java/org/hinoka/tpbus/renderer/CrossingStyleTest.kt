package org.hinoka.tpbus.renderer

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class CrossingStyleTest {
    @Test
    fun colourIsTheOneTheCompiledStyleNames() {
        // As native-renderer-client.ts compileNativeBaseStyle writes it (NATIVE_ZEBRA_METADATA), here the classic theme's.
        assertEquals("#b8b4aa", CrossingStyle.color(JSONObject("""{"version":8,"metadata":{"other":1,"tpbus:zebra":"#b8b4aa"}}""")))
        // A style without it (the bundled one, or one cached by an older page) or with something else there: sage's.
        assertEquals(CrossingStyle.DEFAULT_COLOR, CrossingStyle.color(JSONObject("""{"version":8}""")))
        assertEquals(CrossingStyle.DEFAULT_COLOR, CrossingStyle.color(JSONObject("""{"metadata":{"tpbus:zebra":"red"}}""")))
        assertEquals(CrossingStyle.DEFAULT_COLOR, CrossingStyle.color(null))
    }

    @Test
    fun widthIsTheStripeLengthOnTheGround() {
        assertEquals(13.3, CrossingStyle.widthDp(18.0), 0.05)
        assertEquals(2.0, CrossingStyle.widthDp(18.0) / CrossingStyle.widthDp(17.0), 1e-9)
    }
}
