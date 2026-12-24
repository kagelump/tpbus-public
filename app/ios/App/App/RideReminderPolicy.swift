// The get-off reminder's decisions on iOS, as pure functions: which requests conflict with the session on hand, what a matcher
// result does to the status, how finely location is sampled, when and how the alert goes out, and how a session ends. RideReminderRuntime
// (RideReminder.swift) applies them; tests/native/RideReminderPolicyTests.swift tests them without a device. What a relaunch does with a
// saved ride is RideResume.swift.
import CoreLocation
import Foundation

enum RideReminderPolicy {
    /// States in which the session is still tracking toward the alert.
    static let activeStates: Set<String> = ["acquiring", "tracking", "approaching", "uncertain"]
    /// The fix that raised an alert must be at most this old when the notification settings come back, or no alert goes out.
    static let alertFixMaxAgeMs: Double = 15_000
    /// While tracking, the session is saved on a state change and otherwise at most this often.
    static let persistEveryMs: Double = 10_000

    // MARK: - Requests

    /// The session the runtime holds, as the request checks see it.
    struct Current: Equatable {
        var id: String
        var active: Bool
        var submission: String?
    }

    /**
     A start conflicts unless it names the active session it replaces (or none when nothing is active), is not the session on hand again,
     and no alert of the active session is on its way to the system.
     */
    static func startConflicts(_ current: Current?, replaceSessionId: String?, sessionId: String?) -> Bool {
        let active = current?.active == true ? current?.id : nil
        return active != replaceSessionId || current?.id == sessionId || (current?.active == true && current?.submission == "pending")
    }

    /// A stop applies only to the active session it names.
    static func stopConflicts(_ current: Current?, sessionId: String?) -> Bool {
        guard let current, current.active else { return true }
        return current.id != sessionId
    }

    /**
     Why a destination change is refused, or nil when it may go to the matcher. It must name the active session at its current revision,
     before any alert, and an occurrence after the first stop.
     */
    static func destinationChangeRejection(_ current: Current?, sessionId: String?, revision: Int, requestedRevision: Int?,
                                           occurrence: Int?, stopCount: Int) -> String? {
        guard let current, current.active, current.id == sessionId, revision == requestedRevision, current.submission == "none" else {
            return "session-conflict"
        }
        guard let occurrence, (1..<max(1, stopCount)).contains(occurrence) else { return "invalid-destination" }
        return nil
    }

    // MARK: - Fixes

    /// The matcher's answer for one fix (`RideMatchResult` in native/ride-reminder/matcher.h), as plain values.
    struct Match: Equatable {
        var state: Int
        var reason: Int
        var alert: Int
        var highConfidence: Bool
        var lastPassed: Int
        var next: Int
        var remaining: Int
        var distance: Double
        var estimatedSeconds: Double

        /// A fix the matcher set aside as stale: it does not count as the latest one.
        var setAside: Bool { reason == 1 }
    }

    /**
     Which of one delivery's matches decides it (the system can hand over several fixes at once), or nil when none counts: the latest one,
     unless an earlier fix raised the alert and the latest is still a confident match on the route that merely stopped moving
     (`keepsAlert`). A latest fix off the route, ambiguous or uncertain takes the alert back, as a single fix would.
     */
    static func decisive(_ matches: [Match]) -> Int? {
        guard let last = matches.indices.last(where: { !matches[$0].setAside }) else { return nil }
        // Back through the unbroken run of fixes that leave an alert standing; any other fix took it back.
        for i in matches.indices.reversed() where i <= last && !matches[i].setAside {
            if matches[i].alert > 0 { return i }
            if !keepsAlert(matches[i]) { return last }
        }
        return last
    }

    /// A later fix that leaves an earlier alert standing: tracking or approaching, with nothing wrong with the fix.
    static func keepsAlert(_ m: Match) -> Bool { (m.state == 2 || m.state == 3) && m.reason == 0 }

    /// What one fix does to the session.
    enum Outcome: Equatable {
        /// The bus passed the destination before an alert.
        case missed
        /// The status to publish: state, reason, confidence and the progress values the matcher knows (an unknown one is left out).
        case progress(state: String, reason: String?, confidence: String, values: [String: Double])
        /// A result outside the matcher's range: the fix is ignored.
        case ignored
    }

    private static let states = ["acquiring", "uncertain", "tracking", "approaching"]
    private static let reasons: [String?] = [nil, "location-stale", "location-inaccurate", "off-route", "ambiguous", "implausible-motion"]

    static func outcome(_ m: Match) -> Outcome {
        if m.state == 4 { return .missed }
        guard states.indices.contains(m.state), reasons.indices.contains(m.reason) else { return .ignored }
        var values: [String: Double] = [:]
        for (key, value) in [
            ("lastPassedOccurrence", Double(m.lastPassed)), ("nextOccurrence", Double(m.next)), ("remainingStops", Double(m.remaining)),
            ("remainingDistanceM", m.distance), ("estimatedSeconds", m.estimatedSeconds),
        ] where value >= 0 {
            values[key] = value
        }
        let confidence = m.highConfidence ? "high" : m.remaining >= 0 ? "medium" : "low"
        return .progress(state: states[m.state], reason: reasons[m.reason], confidence: confidence, values: values)
    }

    // MARK: - Points the bus only drives past

    /// Progress in stops the bus serves, as the rider is told it.
    struct Served: Equatable {
        var lastPassed: Int?
        var next: Int?
        var remaining: Int?
    }

    /// How many rows strictly between two occurrences the bus only drives past (`passBy` in the snapshot).
    static func passBysBetween(_ passBy: [Bool], after: Int, before: Int) -> Int {
        passBy.indices.filter { $0 > after && $0 < before && passBy[$0] }.count
    }

    /**
     The matcher's progress without the points the bus only drives past, for everything the rider sees or hears. The status keeps the
     matcher's rows, which the page reads against the same snapshot and corrects the same way (`journeyView` in src/core/journey.ts).
     Without marks, as from an older page, nothing changes.
     */
    static func served(lastPassed: Int?, next: Int?, remaining: Int?, destination: Int?, passBy: [Bool]) -> Served {
        func marked(_ i: Int) -> Bool { passBy.indices.contains(i) && passBy[i] }
        var last = lastPassed, next = next, left = remaining
        while let i = last, i > 0, marked(i) { last = i - 1 }
        while let i = next, i != destination, marked(i) { next = i + 1 }
        if let destination, let rows = remaining { left = rows - passBysBetween(passBy, after: destination - rows, before: destination) }
        return Served(lastPassed: last, next: next, remaining: left)
    }

    // MARK: - Field telemetry

    /// The matcher's fix reasons that `rideStats` counts, by `RideFixReason`.
    static let statKeys: [Int: String] = [1: "stale", 2: "inaccurate", 3: "offRoute", 4: "ambiguous", 5: "implausible"]

    /**
     The ride's counts after one more fix (`rideStats` in the status, for the page's field telemetry): how many fixes, how many the matcher
     found stale, inaccurate, off the route, ambiguous or moving implausibly, and the longest gap between two fixes (`gapMs`, nil for the
     first fix). No place or time is kept.
     */
    static func countFix(_ stats: [String: Double], reason: Int, gapMs: Double?) -> [String: Double] {
        var next = stats
        next["fixes", default: 0] += 1
        for key in statKeys.values where next[key] == nil { next[key] = 0 }
        if let key = statKeys[reason] { next[key, default: 0] += 1 }
        next["maxGapMs"] = max(next["maxGapMs"] ?? 0, gapMs ?? 0)
        return next
    }

    /// What the fix that raised the alert left to go, for the status (`alertStops`, `alertDistanceM`, `alertSeconds`); unknown is left out.
    static func alertValues(_ m: Match, destination: Int? = nil, passBy: [Bool] = []) -> [String: Double] {
        let stops = served(lastPassed: nil, next: nil, remaining: m.remaining, destination: destination, passBy: passBy).remaining ?? -1
        var values: [String: Double] = [:]
        for (key, value) in [("alertStops", Double(stops)), ("alertDistanceM", m.distance), ("alertSeconds", m.estimatedSeconds)]
        where value >= 0 && value.isFinite {
            values[key] = value
        }
        return values
    }

    struct Sampling: Equatable {
        var accuracy: CLLocationAccuracy
        var distanceFilter: CLLocationDistance

        static let finest = Sampling(accuracy: kCLLocationAccuracyBest, distanceFilter: kCLDistanceFilterNone)
        static let near = Sampling(accuracy: kCLLocationAccuracyNearestTenMeters, distanceFilter: 15)
        static let far = Sampling(accuracy: kCLLocationAccuracyNearestTenMeters, distanceFilter: 40)
    }

    /**
     How finely to sample next. Anything short of confident tracking, or within 400 m or 45 s of the stop, samples every fix; within four
     stops, 1.2 km or 90 s, every 15 m; farther out, every 40 m. A negative distance or time means unknown.
     */
    static func sampling(state: String, highConfidence: Bool, remaining: Int, distance: Double, estimatedSeconds: Double) -> Sampling {
        if state != "tracking" || !highConfidence || distance < 400 || (0...45).contains(estimatedSeconds) { return .finest }
        if remaining <= 4 || distance < 1200 || (0...90).contains(estimatedSeconds) { return .near }
        return .far
    }

    /// Whether to save the session after a fix: on a state change, else when the last save is older than `persistEveryMs`.
    static func persistAfterFix(stateChanged: Bool, now: Double, lastWrite: Double) -> Bool {
        stateChanged || now - lastWrite > persistEveryMs
    }

    // MARK: - Alert

    enum AlertKind: Equatable {
        /// Get off at the next stop.
        case next
        /// The stop may be approaching (the matcher is not sure enough for "next").
        case qualified
    }

    /// Whether a fix's alert may still go out at `now`: one alert per session, from a fix that is fresh enough.
    static func alertKind(alert: Int, fixAtMs: Double, now: Double) -> AlertKind? {
        guard alert > 0, now - fixAtMs <= alertFixMaxAgeMs else { return nil }
        return alert == 1 ? .next : .qualified
    }

    /// Whether an alert check may start: none is running and none was handed to the system for this session.
    static func mayCheckAlert(checking: Bool, submission: String?) -> Bool {
        !checking && submission == "none"
    }

    /// The Live Activity alerts in the background unless the session asks for a notification; in the foreground, a notification does.
    static func alertViaLiveActivity(alertVia: String?, appActive: Bool) -> Bool {
        alertVia != "notification" && !appActive
    }

    /// The alert comes again this long after it first did, unless the rider has seen it or the bus has passed the stop.
    static let alertRepeatsMs: [Double] = [8_000, 16_000]
    /// The alert's sound, in the app's bundle (scripts/build-alert-sound.mjs): 4 s, as the system's own is over in 1.
    static let alertSound = "ride-alert.wav"

    private static let alertPrefix = "tpbus.ride."

    /// With the app on screen and touched this recently the rider is awake, and the alert comes once.
    static let awakeTouchMs = 30_000.0

    /// Whether the alert comes again. `sinceTouchMs`: since the rider last touched or opened the app; nil when they have not.
    static func repeats(appOnScreen: Bool, sinceTouchMs: Double?) -> Bool {
        guard appOnScreen, let since = sinceTouchMs else { return true }
        return !(0...awakeTouchMs).contains(since)
    }

    /// The identifiers of a session's notifications: the alert's (or that of its ending without one), then one for each repeat.
    static func notificationIds(session: String) -> [String] {
        [alertPrefix + session] + alertRepeatsMs.indices.map { "\(alertPrefix)\(session).\($0 + 2)" }
    }

    /// The same for the second alert, that the bus has carried the rider past the stop.
    static func pastIds(session: String) -> [String] {
        ["\(alertPrefix)\(session).past"] + alertRepeatsMs.indices.map { "\(alertPrefix)\(session).past.\($0 + 2)" }
    }

    /// How long after the alert the app follows the bus at most, for a rider who has not answered it.
    static let pastWatchMs = 10 * 60_000.0

    /// The same once positions have stopped coming.
    static let pastQuietMs = 3 * 60_000.0

    /// Whether that alert names the next stop, `aheadM` metres on: nearer than this the bus may be past it before the rider is up.
    static func namesNext(aheadM: Double) -> Bool { aheadM >= 150 }

    /// The identifier of the notification that gives a GPS alert's early "get ready" step.
    static func readyId(session: String) -> String { "\(alertPrefix)\(session).ready" }

    /// The session one of those identifiers belongs to, or nil for a notification that is not the ride's.
    static func session(ofNotification id: String) -> String? {
        guard id.hasPrefix(alertPrefix) else { return nil }
        return String(id.dropFirst(alertPrefix.count).prefix { $0 != "." })
    }

    /// A fix less accurate than this does not say that the bus has passed the stop.
    static let passedAccuracyM: Double = 35

    /// Whether the bus has passed the stop, `awayM` metres from it now and `nearestM` at the nearest before: it was there, and is leaving.
    static func passedStop(nearestM: Double, awayM: Double) -> Bool { nearestM <= 60 && awayM >= nearestM + 40 }

    struct Text: Equatable {
        var title: String
        var body: String
    }

    /// The second alert, once the bus has carried the rider past the stop. `next`: the stop it comes to, when its name is known; `left`:
    /// whether one is left at all.
    static func pastText(chinese zh: Bool, destination: String, next: String?, left: Bool) -> Text {
        let title = zh ? "已過站：\(destination)" : "You’ve passed \(destination)"
        guard left else { return .init(title: title, body: zh ? "請儘快下車。" : "Get off as soon as you can.") }
        guard let next else { return .init(title: title, body: zh ? "請在下一站下車。" : "Get off at the next stop.") }
        return .init(title: title, body: zh ? "請在下一站「\(next)」下車。" : "Get off at the next stop, \(next).")
    }

    /// The early step of a GPS alert, about a minute out. It names a time, not a stop: the bus may still be at the stop before.
    static func readyText(chinese zh: Bool, destination: String) -> Text {
        zh ? .init(title: "快到了：\(destination)", body: "約 1～2 分鐘後到站，請準備下車，並留意站名")
            : .init(title: "Almost there: \(destination)", body: "About 1–2 minutes to your stop. Get ready, and check the stop name.")
    }

    static func alertText(_ kind: AlertKind, proximity: Bool, chinese zh: Bool, destination: String) -> Text {
        let next = kind == .next
        let title = next && !proximity
            ? (zh ? "下一站下車！" : "Get off at the next stop!")
            : (zh ? "目的地可能快到了，請留意站名" : "Your stop may be approaching. Check the stop name.")
        let body = next
            ? destination + (zh ? " — 請準備下車，並按下下車鈴。" : " — Get ready to alight and press the stop button.")
            : destination + (zh ? " — 如果下一站就是這裡，請按下車鈴。" : " — If this is the next stop, press the stop button.")
        return Text(title: title, body: body)
    }

    // MARK: - Ending

    /// The submission an ending session records: the one given, else an alert still on its way is unknown, else it is unchanged.
    static func submissionAtEnd(given: String?, current: String?) -> String? {
        if let given { return given }
        return current == "pending" ? "unknown" : current
    }

    /**
     Whether an ended ride (failed or missed, never cancelled or alerted) also posts a notification. Not when the app is open, where the
     journey bar says it, nor when notifications are what failed.
     */
    static func announcesEnd(state: String, reason: String?, announce: Bool, appActive: Bool) -> Bool {
        let unreachable: Set<String> = ["permission-notification", "notification-failed", "submission-unknown"]
        return (state == "failed" || state == "missed") && announce && !appActive && !unreachable.contains(reason ?? "")
    }

    static func endText(missed: Bool, chinese zh: Bool, destination: String) -> Text {
        Text(
            title: missed ? (zh ? "已經過目的地" : "Destination passed") : (zh ? "已停止追蹤" : "Tracking stopped"),
            body: missed
                ? destination
                : zh ? "不會再提醒「\(destination)」，請自行留意站名。" : "No alert will come for \(destination). Check the stop names."
        )
    }

    /// An active session whose expiry has come ends as expired.
    static func expired(state: String?, expiresAtMs: Double, now: Double) -> Bool {
        activeStates.contains(state ?? "") && expiresAtMs <= now
    }
}
