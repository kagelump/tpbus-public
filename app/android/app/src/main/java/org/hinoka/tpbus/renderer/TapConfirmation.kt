package org.hinoka.tpbus.renderer

/** Holds the touch-up result until both MapLibre and the full double-tap interval agree. */
internal class TapConfirmation<T>(
    private val timeoutMs: Long,
    private val postAt: (Runnable, Long) -> Unit,
    private val remove: (Runnable) -> Unit,
    private val deliver: (T) -> Unit,
) {
    private data class Pending<T>(val value: T, val deadline: Long)
    private var pending: Pending<T>? = null
    private val dispatch = Runnable {
        val tap = pending
        pending = null
        if (tap != null) deliver(tap.value)
    }

    fun up(value: T, at: Long, waitsForZoom: Boolean) {
        cancel()
        if (waitsForZoom) pending = Pending(value, at + timeoutMs)
        else deliver(value)
    }

    fun confirmedByMap() {
        pending?.let {
            remove(dispatch)
            postAt(dispatch, it.deadline)
        }
    }

    fun cancel() {
        remove(dispatch)
        pending = null
    }
}
