package org.hinoka.tpbus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LeaveNoticeTest {
    private val min = 60_000L

    @Test
    fun `says when to leave by before the time, to leave now from then on, and nothing once it is no use`() {
        val says = { now: Long -> LeaveNotice.choose(now * min, at = 20 * min, until = 23 * min, early = "by", title = "now") }
        assertEquals(listOf("by", "by", "now", "now", null), listOf<Long>(10, 19, 20, 22, 23).map(says))
        assertNull(says(40))
    }

    @Test
    fun `may come from ten minutes before, but not at once`() {
        assertEquals(20 * min, LeaveNotice.from(0, at = 30 * min))
        assertEquals(3 * min, LeaveNotice.from(0, at = 5 * min))
        assertEquals(min, LeaveNotice.from(0, at = 2 * min))
    }

    @Test
    fun `takes a time as JSON has it`() {
        val data = org.json.JSONObject("{\"at\": 1798146000000, \"by\": 1798146000000.5}")
        assertEquals(1798146000000L, LeaveNotice.time(data.opt("at")))
        assertEquals(1798146000000L, LeaveNotice.time(data.opt("by")))
        assertNull(LeaveNotice.time(data.opt("until")))
    }
}
