package org.hinoka.tpbus

import android.content.Context
import android.location.Location
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * A ride's trace for field tests, kept on the device only when the rider turned it on (Developer options, debug builds): one JSON object
 * per line, `start` (the route snapshot, destination, boarding), every `fix` with what the matcher made of it, `sampling` changes,
 * `destination` changes, the `alert` and the `end`. The last [KEEP] rides are kept, in the app's files under `ride-traces/` (shared through
 * the app's FileProvider). The same format as iOS's RideTrace; `scripts/ride-trace.mjs` reads both. No raw position is kept otherwise.
 */
internal class RideTrace private constructor(private val file: File) {
    /** Appends a line off the main thread, in order. */
    fun write(line: JSONObject) {
        val text = line.toString() + "\n"
        writer.execute { runCatching { file.appendText(text) } }
    }

    fun fix(time: Long, now: Long, fix: Location, speed: Double, bearing: Double, r: DoubleArray, background: Boolean) = write(
        JSONObject().put("k", "fix").put("t", time).put("now", now).put("lon", fix.longitude).put("lat", fix.latitude)
            .put("acc", fix.accuracy.toDouble()).put("spd", finite(speed)).put("crs", finite(bearing)).put("bg", background)
            .put("r", JSONArray().also { a -> r.forEach { a.put(finite(it)) } }),
    )

    companion object {
        const val KEEP = 10
        private val writer = Executors.newSingleThreadExecutor()

        /** A number JSON can hold, else null (JSONObject refuses NaN). */
        fun finite(value: Double): Any = if (value.isFinite()) value else JSONObject.NULL

        fun folder(context: Context) = File(context.filesDir, "ride-traces")

        /** The trace for a session, or null when it can't be written. */
        fun open(context: Context, sessionId: String): RideTrace? = runCatching {
            val folder = folder(context).apply { mkdirs() }
            val file = File(folder, "ride-$sessionId.jsonl").apply { if (!exists()) createNewFile() }
            files(context).drop(KEEP).forEach { it.delete() }
            RideTrace(file)
        }.getOrNull()

        /** Waits (up to 2 s) for the lines already handed to [write] to reach their files, so a share right after a ride ends is whole. */
        fun flush() {
            runCatching { writer.submit {}.get(2, java.util.concurrent.TimeUnit.SECONDS) }
        }

        /** The kept traces, newest first. */
        fun files(context: Context): List<File> =
            folder(context).listFiles { f -> f.name.endsWith(".jsonl") }?.sortedByDescending { it.lastModified() } ?: emptyList()
    }
}
