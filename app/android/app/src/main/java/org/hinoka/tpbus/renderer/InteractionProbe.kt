package org.hinoka.tpbus.renderer

import android.os.Handler
import android.util.Log
import android.view.Choreographer
import java.util.Locale
import kotlin.math.roundToInt

/** Debug bridge stats. The probe requests its own vsync callbacks for 2.5 s; an idle map still gets sampled. */
internal class InteractionProbe(
    private val main: Handler,
    private val refreshRate: () -> Float?,
    private val sink: (String) -> Unit,
) {
    private class Window(val frameBudgetMs: Double) {
        var lastFrameAt = 0L
        val gaps = ArrayList<Double>()
        val transactions = sortedMapOf<String, Int>()
        val applyMs = sortedMapOf<String, Double>()
        val events = sortedMapOf<String, Int>()
        var maxApply = 0.0
        var decodeMs = 0.0
        var decodeBytes = 0L
        var camera = 0
        var insets = 0
    }

    private val choreographer = Choreographer.getInstance()
    private var window: Window? = null
    private val frame = Choreographer.FrameCallback { sampleFrame() }
    private val finish = Runnable { finishWindow() }

    fun beginIfContext(context: Boolean) {
        if (!context || window != null) return
        val hz = refreshRate()?.takeIf { it > 0 } ?: 60f
        window = Window(1000.0 / hz)
        choreographer.postFrameCallback(frame)
        main.postDelayed(finish, 2500)
    }

    private fun sampleFrame() {
        val w = window ?: return
        val at = System.nanoTime()
        if (w.lastFrameAt != 0L) w.gaps.add((at - w.lastFrameAt) / 1e6)
        w.lastFrameAt = at
        choreographer.postFrameCallback(frame)
    }

    fun noteDecode(nanos: Long, payload: String) {
        val w = window ?: return
        w.decodeMs += nanos / 1e6
        w.decodeBytes += payload.toByteArray(Charsets.UTF_8).size
    }

    fun noteUpdate(parts: Iterator<String>, nanos: Long) {
        val w = window ?: return
        val key = parts.asSequence().sorted().joinToString("+").ifEmpty { "epoch" }
        val ms = nanos / 1e6
        w.transactions[key] = (w.transactions[key] ?: 0) + 1
        w.applyMs[key] = (w.applyMs[key] ?: 0.0) + ms
        w.maxApply = maxOf(w.maxApply, ms)
    }

    fun noteEvent(kind: String) {
        val events = window?.events ?: return
        events[kind] = (events[kind] ?: 0) + 1
    }

    fun noteCamera() { window?.let { it.camera++ } }
    fun noteInset() { window?.let { it.insets++ } }

    fun cancel() {
        window = null
        main.removeCallbacks(finish)
        choreographer.removeFrameCallback(frame)
    }

    private fun finishWindow() {
        val w = window ?: return
        cancel()
        w.gaps.sort()
        fun percentile(p: Double) = w.gaps.getOrNull((w.gaps.size * p).toInt()) ?: 0.0
        fun counts(map: Map<String, Int>) = map.entries.joinToString(" ") { "${it.key}×${it.value}" }
        val line = String.format(Locale.ROOT,
            "[tpbus] NATIVE WINDOW frames=%d p50=%.0f p95=%.0f max=%.0f slow(>34ms)=%d late=%d | " +
                "tx %s | applyMs %s maxApply=%.1f | decode %.0f ms %d KB | camera=%d insets=%d | out %s",
            w.gaps.size, percentile(0.5), percentile(0.95), w.gaps.lastOrNull() ?: 0.0, w.gaps.count { it > 34 },
            w.gaps.count { it > w.frameBudgetMs * 1.5 }, counts(w.transactions),
            w.applyMs.entries.joinToString(" ") { "${it.key}=${it.value.roundToInt()}" }, w.maxApply, w.decodeMs,
            w.decodeBytes / 1024, w.camera, w.insets, counts(w.events))
        Log.i("TPBusRenderer", line)
        sink(line)
    }
}
