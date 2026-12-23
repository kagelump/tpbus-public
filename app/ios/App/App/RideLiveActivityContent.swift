import Foundation
#if os(iOS)
import ActivityKit
#endif

enum RideLiveActivityPhase: String, Codable, Hashable {
    case acquiring, uncertain, tracking, approaching, waiting
    /// The final card after the alert: tracking has stopped and the card stays until it is dismissed or times out.
    case alerted
    /// The final card of a ride that ended without its alert (tracking failed, or the stop was passed): it stays like the alert's card,
    /// so a rider who glances at the Lock Screen learns the alert isn't coming (design review v2).
    case ended
}

enum RideLiveActivityFreshness: Equatable {
    case skip, at(Date), now

    // When only the freshness date changes, send the latest fix just before the existing one goes stale.
    static func refresh(previous: Date, next: Date, now: Date) -> Self {
        guard previous != next else { return .skip }
        let deadline = previous.addingTimeInterval(-3)
        if next < previous || next.timeIntervalSince(previous) >= 5 || deadline <= now { return .now }
        return .at(deadline)
    }
}

struct RideLiveActivityContent: Codable, Hashable {
    let destination: String
    let phase: RideLiveActivityPhase
    let nextStop: String?
    let remainingStops: Int?
    let estimatedMinutes: Int?
    var validUntil: Date? = nil
    var locationOnly: Bool? = nil
    /// With `.alerted`: the alert said the stop may be near rather than "next stop".
    var qualified: Bool? = nil
    /// With `.ended`: the get-off stop was passed (otherwise tracking stopped).
    var missed: Bool? = nil
    /// Fresh progress only: a stop was passed on this ride, so the stop line starts with it.
    var passed: Bool? = nil
    /// Fresh progress only: where the bus is between the last stop passed and the next one, 0–1.
    var busFraction: Double? = nil
    /// One stop left, but so far off that the alert still waits (`alertComesLater` in src/core/journey.ts).
    var alertLater: Bool? = nil
    /// No stop count, but the alert works (`countless` in src/core/journey.ts): a fresh fix on a ride without a road shape.
    var countless: Bool? = nil

    func hasExpired(at date: Date) -> Bool { validUntil.map { $0 <= date } ?? false }

    func sameDisplay(as other: Self) -> Bool {
        var left = self, right = other
        left.validUntil = nil
        right.validUntil = nil
        return left == right
    }

    func withoutExpiredProgress(at date: Date) -> Self {
        guard hasExpired(at: date) else { return self }
        return Self(destination: destination, phase: .waiting, nextStop: nil, remainingStops: nil, estimatedMinutes: nil, locationOnly: locationOnly)
    }

    /// Where the bus is between the last stop passed and the next, from road distances along the route; 0 (at the last stop) when they
    /// are unknown. The same rule as `journeyBusFraction` in src/core/journey.ts.
    static func busFraction(lastPassed: Int?, next: Int?, destination: Int?, remainingDistance: Double?, distances: [Double?]) -> Double {
        guard let last = lastPassed, let next, let destination, let remaining = remainingDistance,
              distances.indices.contains(last), distances.indices.contains(next), distances.indices.contains(destination),
              let from = distances[last], let to = distances[next], let end = distances[destination], to > from else { return 0 }
        return min(1, max(0, (end - remaining - from) / (to - from)))
    }

    // The native status dictionary stores some discrete matcher outputs as Double for the web bridge.
    static func stopNumber(_ value: Any?) -> Int? {
        let number = (value as? Int) ?? (value as? Double).flatMap { Int(exactly: $0) }
        return number.flatMap { $0 >= 0 ? $0 : nil }
    }

    /// The card that stays after the alert. It shows no progress, since tracking has ended.
    static func alerted(destination: String, qualified: Bool, locationOnly: Bool) -> Self {
        Self(destination: destination, phase: .alerted, nextStop: nil, remainingStops: nil, estimatedMinutes: nil,
             locationOnly: locationOnly ? true : nil, qualified: qualified ? true : nil)
    }

    /// The card that stays after a ride ended without its alert.
    static func ended(destination: String, missed: Bool) -> Self {
        Self(destination: destination, phase: .ended, nextStop: nil, remainingStops: nil, estimatedMinutes: nil, missed: missed ? true : nil)
    }

    /// A final card (the alert's, or a ride that ended without it): no progress, never stale.
    var final: Bool { phase == .alerted || phase == .ended }

    static func make(
        destination: String, phase: RideLiveActivityPhase, nextStop: String?,
        remainingStops: Int?, estimatedSeconds: Double?, highConfidence: Bool,
        fix: Date?, expires: Date, now: Date, locationOnly: Bool? = nil, passed: Bool = false, busFraction: Double? = nil,
        remainingDistance: Double? = nil, countless: Bool = false
    ) -> (state: Self, staleDate: Date) {
        let stale = min(fix?.addingTimeInterval(15) ?? expires, expires)
        if phase == .tracking || phase == .approaching, highConfidence || locationOnly == true, let fix,
           fix <= now.addingTimeInterval(1), now.timeIntervalSince(fix) <= 15, now < stale {
            let minutes = estimatedSeconds.flatMap { seconds in
                seconds.isFinite && (0...10_800).contains(seconds) ? max(1, Int((seconds / 60).rounded())) : nil
            }
            let later = locationOnly != true && remainingStops == 1 && (remainingDistance ?? 0) > 2000 &&
                !(estimatedSeconds.map { $0 <= 180 } ?? false)
            return (
                Self(destination: destination, phase: phase, nextStop: locationOnly == true ? nil : nextStop,
                     remainingStops: locationOnly == true ? nil : remainingStops,
                     estimatedMinutes: locationOnly == true ? nil : minutes, validUntil: stale, locationOnly: locationOnly,
                     passed: locationOnly != true && passed ? true : nil, busFraction: locationOnly == true ? nil : busFraction,
                     alertLater: later ? true : nil),
                stale
            )
        }
        if countless, phase == .uncertain, let fix, fix <= now.addingTimeInterval(1), now < stale {
            return (Self(destination: destination, phase: phase, nextStop: nil, remainingStops: nil, estimatedMinutes: nil,
                         validUntil: stale, countless: true), stale)
        }
        return (
            Self(destination: destination, phase: phase == .acquiring ? .acquiring : .uncertain,
                 nextStop: nil, remainingStops: nil, estimatedMinutes: nil, locationOnly: locationOnly),
            expires
        )
    }
}

/// The Live Activity's stop line, the same drawing as the journey bar's (`JourneyLine` in src/core/journey.ts).
struct RideStopLine: Equatable {
    /// A dot for the last stop passed, left of the bus.
    let passed: Bool
    /// Dots right of the bus, the get-off stop last.
    let ahead: Int
    /// Stops left out before the get-off stop on a long ride (drawn as a dotted gap).
    let hidden: Int
    /// Where the bus sits between the last stop passed and the next one, 0–1; nil: no bus is drawn.
    let bus: Double?
    /// The get-off stop is ringed twice: the alert has fired.
    let alert: Bool

    /// Longest run of stops drawn one by one; a longer ride shows the next two, a gap and the get-off stop.
    static let maxDots = 4
}

struct RideLiveActivityCopy {
    let state: RideLiveActivityContent
    let isStale: Bool
    let chinese: Bool

    init(state: RideLiveActivityContent, isStale: Bool, chinese: Bool, now: Date = Date()) {
        self.state = state
        self.isStale = !state.final && (isStale || state.hasExpired(at: now) || state.phase == .waiting)
        self.chinese = chinese
    }

    var stops: Int? { isStale ? nil : state.remainingStops }

    var compactProgress: String? {
        stops.map { count in text("\(count) 站", "\(count) \(count == 1 ? "stop" : "stops")") }
    }

    var nextStop: String? {
        guard !isStale, let next = state.nextStop else { return nil }
        return text("下一站 \(next)", "Next stop: \(next)")
    }

    func text(_ chinese: String, _ english: String) -> String {
        self.chinese ? chinese : english
    }

    func remaining(_ stops: Int) -> String {
        text("剩 \(stops) 站", "\(stops) \(stops == 1 ? "stop" : "stops") left")
    }

    var detail: String {
        if state.phase == .alerted {
            if state.locationOnly == true { return text("已接近提醒地點", "Near the saved location") }
            if state.qualified == true { return text("可能快到了，請留意站名", "Nearly there? Check the stop name") }
            return text("下一站下車", "Get off next")
        }
        if state.phase == .ended {
            if state.missed == true { return text("已經過目的地", "Destination passed") }
            return text("已停止追蹤，請自行留意站名", "Tracking stopped. Check the stop names")
        }
        if isStale { return text("位置尚未更新", "Waiting for a location update") }
        if state.locationOnly == true { return text("GPS 地點提醒", "GPS location alert") }
        if let stops {
            let minutes = state.estimatedMinutes.map { text("約 \($0) 分鐘", "About \($0) min") }
            return [remaining(stops), minutes, alertNote].compactMap { $0 }.joined(separator: " · ")
        }
        if state.phase == .acquiring { return text("正在確認位置", "Finding your position") }
        if state.countless == true { return text("提醒已開啟，暫無站數", "Alert on · No stop count") }
        return text("位置尚不確定", "Position uncertain")
    }
}

extension RideLiveActivityCopy {
    /// The words or number at the right: the stops left while progress is fresh (the same big number as the compact island and the
    /// journey bar), otherwise what the activity knows.
    var headline: String {
        if let stops { return text("\(stops) 站", "\(stops) \(stops == 1 ? "stop" : "stops")") }
        return detail
    }

    /// The headline is a number, drawn large.
    var big: Bool { stops != nil }

    /// Fresh progress only: the rough minutes, small ("~6 min"). Distance at the bus's current speed, so never the big number.
    var eta: String? {
        guard stops != nil, let minutes = state.estimatedMinutes else { return nil }
        return text("約 \(minutes) 分", "~\(minutes) min")
    }

    /// Fresh progress on a long last leg: when the alert comes.
    var alertNote: String? { stops != nil && state.alertLater == true ? text("接近時通知您", "Alert when you’re close") : nil }

    /// The next stop's name, under the line (the get-off stop itself is never "next").
    var nextStopName: String? { isStale ? nil : state.nextStop }

    /// The stop line, or nil for a GPS location alert (there are no stops to draw).
    var line: RideStopLine? {
        if state.locationOnly == true || state.phase == .ended { return nil }
        if state.phase == .alerted { return RideStopLine(passed: true, ahead: 1, hidden: 0, bus: 0, alert: true) }
        guard let stops else { return RideStopLine(passed: false, ahead: 1, hidden: 0, bus: nil, alert: false) }
        let left = max(1, stops)
        let ahead = left <= RideStopLine.maxDots ? left : 3
        return RideStopLine(passed: state.passed == true, ahead: ahead, hidden: left - ahead, bus: state.busFraction ?? 0, alert: false)
    }

    /// Everything the drawing shows, in words, for VoiceOver.
    var label: String {
        let parts = [state.destination, detail, nextStop].compactMap { $0 }
        return parts.joined(separator: chinese ? "。" : ". ") + (chinese ? "。" : ".")
    }
}

enum RideLiveActivityLink {
    static let scheme = "tpbus-ride"

    static func url(for id: UUID) -> URL? {
        URL(string: "\(scheme)://activity/\(id.uuidString)")
    }

    static func session(from url: URL) -> UUID? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == scheme, parts.host == "activity",
              parts.user == nil, parts.password == nil, parts.port == nil,
              parts.query == nil, parts.fragment == nil else { return nil }
        let path = parts.percentEncodedPath
        guard path.count == 37, path.hasPrefix("/") else { return nil }
        return UUID(uuidString: String(path.dropFirst()))
    }
}

#if os(iOS)
struct RideLiveActivityAttributes: ActivityAttributes {
    typealias ContentState = RideLiveActivityContent

    let session: UUID
    let route: String
    let chinese: Bool
}
#endif
