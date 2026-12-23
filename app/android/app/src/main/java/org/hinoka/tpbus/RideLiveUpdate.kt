package org.hinoka.tpbus

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * The ride's Live Update: what the tracking notification says while a reminder runs, the Android counterpart of the iOS Live
 * Activity (RideLiveActivityContent.swift) and the journey bar (src/core/journey.ts). Pure: no Android types, so the JVM tests cover it.
 * Stop-first, as on iOS: the stops left are the big number and the status chip; the rough minutes stay small.
 */

/** How long a fix keeps its progress on screen, as on iOS: after that the card says it is waiting for a location update. */
internal const val RIDE_CARD_FRESH_MS = 15_000L

/** BOARDING: at the stop the ride starts from, before the bus has left it (the rider is waiting for the bus, or just got on). */
internal enum class RideCardPhase { ACQUIRING, UNCERTAIN, BOARDING, TRACKING, APPROACHING, WAITING }

internal data class RideCard(
    val destination: String,
    val phase: RideCardPhase,
    /** The next stop's name, when it is not the get-off stop. */
    val nextStop: String? = null,
    val remainingStops: Int? = null,
    val estimatedMinutes: Int? = null,
    /** A stop was passed on this ride, so the line starts with it. */
    val passed: Boolean = false,
    /** Where the bus is between the last stop passed and the next one, 0–1, in tenths. */
    val busFraction: Double? = null,
    /** A GPS location alert: no stops to count or draw. */
    val locationOnly: Boolean = false,
    /** Progress is shown until then (the fix plus 15 s, or the ride's expiry). Null: nothing on the card goes stale. */
    val validUntilMs: Long? = null,
    /** BOARDING: the stop the rider waits at. */
    val boardingStop: String? = null,
    /** Stops from where the ride began (the boarding stop, or where tracking found the bus) to the get-off stop: the bar's length. */
    val rideStops: Int? = null,
    /** One stop left, but so far off that the alert still waits (`alertComesLater` in src/core/journey.ts). */
    val alertLater: Boolean = false,
    /** No stop count, but the alert works (`countless` in src/core/journey.ts): a fresh fix on a ride without a road shape. */
    val countless: Boolean = false,
) {
    fun sameDisplay(other: RideCard) = copy(validUntilMs = null) == other.copy(validUntilMs = null)

    fun withoutExpiredProgress(now: Long): RideCard =
        if (validUntilMs == null || validUntilMs > now) this else RideCard(destination, RideCardPhase.WAITING, locationOnly = locationOnly)

    /** Fresh progress: the card shows a count (or, for a location alert, that the GPS alert is on). */
    val fresh: Boolean get() = phase == RideCardPhase.TRACKING || phase == RideCardPhase.APPROACHING || phase == RideCardPhase.BOARDING

    companion object {
        /** The stop the ride starts from and the stops from it to the get-off stop, while the bus has not yet left that stop. */
        data class Boarding(val stop: String, val stops: Int)

        fun phase(state: String) = when (state) {
            "acquiring" -> RideCardPhase.ACQUIRING
            "tracking" -> RideCardPhase.TRACKING
            "approaching" -> RideCardPhase.APPROACHING
            else -> RideCardPhase.UNCERTAIN
        }

        /** Where the bus is between the last stop passed and the next, from road distances: the rule of `journeyBusFraction`. */
        fun busFraction(lastPassed: Int?, next: Int?, destination: Int?, remainingDistance: Double?, distances: List<Double?>): Double {
            if (lastPassed == null || next == null || destination == null || remainingDistance == null) return 0.0
            val from = distances.getOrNull(lastPassed) ?: return 0.0
            val to = distances.getOrNull(next) ?: return 0.0
            val end = distances.getOrNull(destination) ?: return 0.0
            if (!(to > from)) return 0.0
            return min(1.0, max(0.0, (end - remainingDistance - from) / (to - from)))
        }

        /**
         * The card for a status. Counts, minutes and the line show only for fresh, high-confidence progress (or a location alert's fresh
         * fix); otherwise the card says in words what is known, never an old number (AGENTS.md: ETAs are load-bearing truth).
         */
        fun make(
            destination: String, state: String, nextStop: String?, remainingStops: Int?, estimatedSeconds: Double?,
            highConfidence: Boolean, fixMs: Long?, expiresMs: Long, nowMs: Long, locationOnly: Boolean = false,
            passed: Boolean = false, busFraction: Double? = null, boarding: Boarding? = null, rideStops: Int? = null,
            remainingDistance: Double? = null, countless: Boolean = false,
        ): RideCard {
            val phase = phase(state)
            val stale = min(fixMs?.plus(RIDE_CARD_FRESH_MS) ?: expiresMs, expiresMs)
            val trusted = (phase == RideCardPhase.TRACKING || phase == RideCardPhase.APPROACHING) && (highConfidence || locationOnly) &&
                fixMs != null && fixMs <= nowMs + 1000
            // Progress that was good but whose fix is now too old: iOS's stale card ("Waiting for a location update"), not "uncertain".
            if (trusted && nowMs >= stale) return RideCard(destination, RideCardPhase.WAITING, locationOnly = locationOnly)
            if (trusted && fixMs != null && nowMs - fixMs <= RIDE_CARD_FRESH_MS) {
                if (locationOnly) return RideCard(destination, phase, locationOnly = true, validUntilMs = stale)
                // Still at the boarding stop: the stops to ride, no minutes (they would count the wait as riding) and no bus yet.
                if (boarding != null) {
                    return RideCard(destination, RideCardPhase.BOARDING, remainingStops = boarding.stops, validUntilMs = stale,
                        boardingStop = boarding.stop, rideStops = boarding.stops)
                }
                val minutes = estimatedSeconds?.takeIf { it.isFinite() && it in 0.0..10_800.0 }?.let { max(1, (it / 60).roundToInt()) }
                return RideCard(
                    destination, phase, nextStop, remainingStops?.takeIf { it >= 0 }, minutes, passed,
                    busFraction?.let { (it.coerceIn(0.0, 1.0) * 10).roundToInt() / 10.0 }, validUntilMs = stale,
                    rideStops = rideStops?.takeIf { it >= 1 },
                    alertLater = remainingStops == 1 && remainingDistance != null && remainingDistance > 2000 &&
                        !(estimatedSeconds != null && estimatedSeconds <= 180),
                )
            }
            if (countless && phase == RideCardPhase.UNCERTAIN && fixMs != null && fixMs <= nowMs + 1000 && nowMs < stale)
                return RideCard(destination, phase, validUntilMs = stale, countless = true)
            return RideCard(destination, if (phase == RideCardPhase.ACQUIRING) phase else RideCardPhase.UNCERTAIN, locationOnly = locationOnly)
        }
    }
}

/** Status keys hold matcher outputs as numbers (Double on the bridge); a stop count or occurrence is a non-negative whole number. */
internal fun stopNumber(value: Any?): Int? {
    val number = value as? Number ?: return null
    val integer = number.toInt()
    return if (number.toDouble() == integer.toDouble() && integer >= 0) integer else null
}

/**
 * The ride drawn as the notification's progress:
 *
 * - The bar is the whole ride, from where it began (the boarding stop) on the left to the get-off stop on the right, drawn by the
 *   style's end icon, the iOS card's ring (the system draws no point at either end of a bar). Its scale is fixed for the ride, so the
 *   bus only moves right.
 * - One dot, amber: the stop before the get-off stop, where the get-off alert fires (later on a long freeway leg). No other stop is drawn; the text counts them.
 * - The last few stops get even steps and a long ride's early stretch is drawn no longer than they are, so the dot keeps clear of the
 *   ring however long the ride.
 * - The dot fades while ahead of the bus and fills once passed (the style's own styling by progress); under the bus pill it is not drawn.
 */
internal data class RideTrack(val segments: List<Segment>, val points: List<Point>, val progress: Int, val max: Int) {
    enum class Kind { ROUTE, GAP, ALERT }
    data class Segment(val length: Int, val kind: Kind)
    data class Point(val position: Int, val kind: Kind = Kind.ALERT)

    companion object {
        /** Stops at the end of the ride drawn one even step each. */
        const val TAIL = 3
        const val STEP = 100

        /** Half the bus pill's width as a share of the bar (about 20 dp of a 290 dp bar): a dot this close is under it. */
        const val PILL_SHARE = 0.07

        fun of(card: RideCard): RideTrack? {
            val left = card.remainingStops?.takeIf { card.fresh && !card.locationOnly } ?: return null
            val stops = maxOf(1, left, card.rideStops ?: 0)
            // Stop k of the ride (0 where it began, `stops` the get-off stop) in bar units.
            val early = stops - TAIL
            val earlyLength = min(max(early, 0), TAIL) * STEP
            fun x(k: Double): Int = (if (early <= 0 || k >= early) earlyLength + (k - max(early, 0)) * STEP else k / early * earlyLength)
                .roundToInt()
            val max = x(stops.toDouble())
            val done = (stops - max(1, left)).toDouble() + if (left >= 1) card.busFraction ?: 0.0 else 1.0
            val bus = x(done.coerceIn(0.0, stops.toDouble()))
            val points = listOfNotNull(Point(x(stops - 1.0)).takeIf { stops >= 2 }).filter { abs(it.position - bus) > PILL_SHARE * max }
            return RideTrack(listOf(Segment(max, Kind.ROUTE)), points, bus, max)
        }
    }
}

/**
 * The words on the card, in the rider's language: the iOS Live Activity's (RideLiveActivityCopy in RideLiveActivityContent.swift), in its
 * order. The get-off stop first, then what the ride knows (the stops left and rough minutes while progress is fresh, otherwise words),
 * the next stop small, and the stops left as the status chip.
 */
internal class RideCardCopy(val card: RideCard, private val zh: Boolean) {
    private fun text(chinese: String, english: String) = if (zh) chinese else english

    /** The stops left, only while progress is fresh. */
    private val stops: Int? get() = card.remainingStops?.takeIf { card.fresh && !card.locationOnly }

    /**
     * None left (the bus is stopped at the get-off stop) is "Get off next", never "0 stops". One left is "1 stop left", as on iOS: a last
     * leg by freeway keeps this line for up to 27 km before the alert, whose own words "get off next" are.
     */
    private fun remaining(stops: Int) =
        if (stops < 1) text("下一站下車", "Get off next") else text("剩 $stops 站", if (stops == 1) "1 stop left" else "$stops stops left")

    /** The big line: the get-off stop, as on iOS. */
    val title: String get() = card.destination

    /** Under it: the stops left and the rough minutes while progress is fresh, otherwise what is known, in the iOS words. */
    val body: String
        get() {
            val left = stops
            if (card.phase == RideCardPhase.BOARDING && left != null) {
                val at = card.boardingStop?.let { text("在 $it 候車", "Waiting at $it") } ?: text("候車中", "Waiting for the bus")
                return "$at · ${text("搭 $left 站", if (left == 1) "1 stop" else "$left stops")}"
            }
            if (left != null) {
                // Shorter words beside the note: a collapsed notification shows about 40 characters.
                val minutes = card.estimatedMinutes?.let { text("約 $it 分鐘", if (card.alertLater) "~$it min" else "About $it min") }
                val later = if (card.alertLater) text("接近時通知您", "Alert when close") else null
                return listOfNotNull(remaining(left), minutes, later).joinToString(" · ")
            }
            return when {
                card.phase == RideCardPhase.WAITING -> text("位置尚未更新", "Waiting for a location update")
                card.locationOnly && card.fresh -> text("GPS 地點提醒", "GPS location alert")
                card.phase == RideCardPhase.ACQUIRING -> text("正在確認位置", "Finding your position")
                card.countless -> text("提醒已開啟，暫無站數", "Alert on · No stop count")
                else -> text("位置尚不確定", "Position uncertain")
            }
        }

    /** The status chip (Android 16 Live Updates), iOS's compact progress: the stops left, never minutes. Null without a fresh count. */
    val chip: String?
        get() = when {
            card.phase == RideCardPhase.BOARDING -> text("候車", "At stop")
            else -> stops?.let { if (it < 1) text("下一站", "Next") else text("$it 站", if (it == 1) "1 stop" else "$it stops") }
        }

    /** The small line (the notification's subtext): the next stop while progress is fresh and it is not the get-off stop. */
    val nextStop: String? get() = card.nextStop?.takeIf { stops != null }?.let { text("下一站 $it", "Next stop: $it") }

    /** The small line while boarding: which bus to take, as its sign reads (the route and where it is headed). */
    fun boardingLine(route: String, toward: String): String {
        val place = toward.removePrefix("往").trim()
        // A direction without a name of its own falls back to the route's name: "288 往 288" says nothing.
        return if (place.isEmpty() || place == route) route else text("$route 往 $place", "$route toward $place")
    }
}
