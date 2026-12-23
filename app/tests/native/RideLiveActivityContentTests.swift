import Foundation

// Run with swiftc ios/App/App/RideLiveActivityContent.swift tests/native/RideLiveActivityContentTests.swift -o /tmp/ride-activity-tests
@main
struct RideLiveActivityContentTests {
    static func main() throws {
        let now = Date(timeIntervalSince1970: 100)
        let expiry = now.addingTimeInterval(60)
        let status: [String: Any] = ["nextOccurrence": Double(1), "remainingStops": Double(3)]
        let stopNames = ["Current", "Next"]
        let nextStop = RideLiveActivityContent.stopNumber(status["nextOccurrence"]).map { stopNames[$0] }
        let remainingStops = RideLiveActivityContent.stopNumber(status["remainingStops"])
        precondition(RideLiveActivityContent.stopNumber(0) == 0)
        precondition(RideLiveActivityContent.stopNumber(-1.0) == nil)
        precondition(RideLiveActivityContent.stopNumber(3.5) == nil)
        precondition(RideLiveActivityContent.stopNumber(Double.infinity) == nil)

        func make(_ phase: RideLiveActivityPhase, _ fix: Date?, confidence: Bool = true, expires: Date? = nil)
            -> (state: RideLiveActivityContent, staleDate: Date) {
            RideLiveActivityContent.make(
                destination: "Destination", phase: phase, nextStop: nextStop,
                remainingStops: remainingStops, estimatedSeconds: 135, highConfidence: confidence,
                fix: fix, expires: expires ?? expiry, now: now
            )
        }
        let tracking = make(.tracking, now)
        precondition(tracking.state.remainingStops == 3 && tracking.state.nextStop == "Next")
        precondition(tracking.state.estimatedMinutes == 2)
        precondition(tracking.staleDate == now.addingTimeInterval(15))
        let secondFix = now.addingTimeInterval(10)
        let extended = secondFix.addingTimeInterval(15)
        let refresh = now.addingTimeInterval(12)
        precondition(RideLiveActivityFreshness.refresh(previous: tracking.staleDate, next: extended, now: secondFix) == .now)
        let smallExtension = tracking.staleDate.addingTimeInterval(2)
        precondition(RideLiveActivityFreshness.refresh(previous: tracking.staleDate, next: smallExtension, now: secondFix) == .at(refresh))
        precondition(RideLiveActivityFreshness.refresh(previous: tracking.staleDate, next: smallExtension, now: refresh) == .now)
        precondition(RideLiveActivityFreshness.refresh(previous: extended, next: extended, now: refresh) == .skip)
        precondition(RideLiveActivityFreshness.refresh(previous: extended, next: tracking.staleDate, now: secondFix) == .now)
        let english = RideLiveActivityCopy(state: tracking.state, isStale: false, chinese: false, now: now)
        precondition(english.compactProgress == "3 stops" && english.remaining(1) == "1 stop left")
        precondition(english.detail == "3 stops left · About 2 min" && english.nextStop == "Next stop: Next")
        let chinese = RideLiveActivityCopy(state: tracking.state, isStale: false, chinese: true, now: now)
        precondition(chinese.compactProgress == "3 站" && chinese.detail == "剩 3 站 · 約 2 分鐘")
        let waiting = tracking.state.withoutExpiredProgress(at: tracking.staleDate)
        precondition(waiting.phase == .waiting && waiting.destination == tracking.state.destination)
        precondition(waiting.validUntil == nil && waiting.remainingStops == nil && waiting.estimatedMinutes == nil && waiting.nextStop == nil)
        var freshened = tracking.state
        freshened.validUntil = extended
        precondition(tracking.state.sameDisplay(as: freshened))
        precondition(tracking.state.withoutExpiredProgress(at: now) == tracking.state)
        let overdue = RideLiveActivityCopy(state: tracking.state, isStale: false, chinese: false, now: tracking.staleDate)
        precondition(overdue.detail == "Waiting for a location update" && overdue.compactProgress == nil && overdue.nextStop == nil)
        for zh in [false, true] {
            let stale = RideLiveActivityCopy(state: tracking.state, isStale: true, chinese: zh)
            precondition(stale.stops == nil && stale.compactProgress == nil && stale.nextStop == nil)
            precondition(stale.detail == (zh ? "位置尚未更新" : "Waiting for a location update"))
        }
        let nearExpiry = now.addingTimeInterval(5)
        precondition(make(.approaching, now, expires: nearExpiry).staleDate == nearExpiry)

        let location = RideLiveActivityContent.make(
            destination: "Destination", phase: .tracking, nextStop: nextStop,
            remainingStops: remainingStops, estimatedSeconds: 135, highConfidence: false,
            fix: now, expires: expiry, now: now, locationOnly: true
        )
        let locationCopy = RideLiveActivityCopy(state: location.state, isStale: false, chinese: false, now: now)
        precondition(locationCopy.detail == "GPS alert is on")
        // On only while there is a position.
        for (phase, words) in [(RideLiveActivityPhase.acquiring, "Finding your position"), (.uncertain, "Position uncertain")] {
            let state = RideLiveActivityContent.make(
                destination: "Destination", phase: phase, nextStop: nil, remainingStops: nil, estimatedSeconds: nil, highConfidence: false,
                fix: now, expires: expiry, now: now, locationOnly: true
            ).state
            precondition(RideLiveActivityCopy(state: state, isStale: false, chinese: false, now: now).detail == words)
        }
        precondition(location.state.remainingStops == nil && location.state.nextStop == nil && location.state.estimatedMinutes == nil)
        precondition(location.staleDate == now.addingTimeInterval(15))

        for state in [
            make(.tracking, now.addingTimeInterval(-16)).state, make(.tracking, now.addingTimeInterval(2)).state,
            make(.tracking, now, confidence: false).state, make(.acquiring, now).state,
            make(.uncertain, now).state, make(.approaching, now, expires: now).state
        ] {
            precondition(state.remainingStops == nil && state.nextStop == nil && state.estimatedMinutes == nil)
        }
        let data = try JSONEncoder().encode(tracking.state)
        let decoded = try JSONDecoder().decode(RideLiveActivityContent.self, from: data)
        precondition(decoded == tracking.state)

        // A ride without a road shape has no stop count, but its alert works while fixes come.
        func countless(_ fix: Date, _ on: Bool = true) -> (state: RideLiveActivityContent, staleDate: Date) {
            RideLiveActivityContent.make(
                destination: "Destination", phase: .uncertain, nextStop: nil, remainingStops: nil, estimatedSeconds: nil,
                highConfidence: false, fix: fix, expires: expiry, now: now, countless: on
            )
        }
        func words(_ state: RideLiveActivityContent, _ zh: Bool = false, at date: Date? = nil) -> String {
            RideLiveActivityCopy(state: state, isStale: false, chinese: zh, now: date ?? now).detail
        }
        let on = countless(now)
        precondition(words(on.state) == "Alert on · No stop count" && words(on.state, true) == "提醒已開啟，暫無站數")
        precondition(on.staleDate == now.addingTimeInterval(15))
        precondition(words(on.state, at: on.staleDate) == "Waiting for a location update")
        precondition(words(countless(now.addingTimeInterval(-16)).state) == "Position uncertain")
        precondition(words(countless(now, false).state) == "Position uncertain")

        // The journey line: the bus between stops from road distances, the same rule as src/core/journey.ts.
        let distances: [Double?] = [0, 600, 1000, 1500]
        precondition(RideLiveActivityContent.busFraction(lastPassed: 1, next: 2, destination: 3, remainingDistance: 700, distances: distances) == 0.5)
        precondition(RideLiveActivityContent.busFraction(lastPassed: 1, next: 2, destination: 3, remainingDistance: 900, distances: distances) == 0)
        precondition(RideLiveActivityContent.busFraction(lastPassed: 1, next: 2, destination: 3, remainingDistance: 300, distances: distances) == 1)
        precondition(RideLiveActivityContent.busFraction(lastPassed: nil, next: 2, destination: 3, remainingDistance: 700, distances: distances) == 0)
        precondition(RideLiveActivityContent.busFraction(lastPassed: 1, next: 2, destination: 3, remainingDistance: 700, distances: [0, nil, 1000, 1500]) == 0)
        let moving = RideLiveActivityContent.make(
            destination: "Destination", phase: .tracking, nextStop: nextStop, remainingStops: 2, estimatedSeconds: 110,
            highConfidence: true, fix: now, expires: expiry, now: now, passed: true, busFraction: 0.5
        )
        let movingCopy = RideLiveActivityCopy(state: moving.state, isStale: false, chinese: false, now: now)
        // The stops left are the big number everywhere; the minutes stay small.
        precondition(movingCopy.headline == "2 stops" && movingCopy.big && movingCopy.nextStopName == "Next" && movingCopy.eta == "~2 min")
        precondition(movingCopy.compactProgress == "2 stops")
        precondition(movingCopy.line == RideStopLine(passed: true, ahead: 2, hidden: 0, bus: 0.5, alert: false))
        precondition(movingCopy.label == "Destination. 2 stops left · About 2 min. Next stop: Next.")
        let movingZh = RideLiveActivityCopy(state: moving.state, isStale: false, chinese: true, now: now)
        precondition(movingZh.headline == "2 站" && movingZh.eta == "約 2 分")
        // A long last leg: one stop left, and the alert comes near it.
        func last(_ seconds: Double?, _ distance: Double, stops: Int = 1) -> RideLiveActivityContent {
            RideLiveActivityContent.make(
                destination: "Destination", phase: .tracking, nextStop: nil, remainingStops: stops, estimatedSeconds: seconds,
                highConfidence: true, fix: now, expires: expiry, now: now, passed: true, busFraction: 0.1, remainingDistance: distance
            ).state
        }
        let far = RideLiveActivityCopy(state: last(840, 12_000), isStale: false, chinese: false, now: now)
        precondition(far.detail == "1 stop left · About 14 min · Alert when you’re close" && far.alertNote == "Alert when you’re close")
        precondition(RideLiveActivityCopy(state: last(nil, 12_000), isStale: false, chinese: true, now: now).detail == "剩 1 站 · 接近時通知您")
        precondition(last(nil, 1_900).alertLater == nil && last(840, 12_000, stops: 2).alertLater == nil)
        // Few minutes shown do not say that the alert is near: it goes by the bus's present speed.
        precondition(last(170, 4_000).alertLater == true)
        var noEta = moving.state
        noEta = RideLiveActivityContent(destination: noEta.destination, phase: .tracking, nextStop: nil, remainingStops: 9, estimatedMinutes: nil,
                                        validUntil: noEta.validUntil, passed: true, busFraction: 0)
        let longCopy = RideLiveActivityCopy(state: noEta, isStale: false, chinese: false, now: now)
        precondition(longCopy.eta == nil)
        precondition(longCopy.headline == "9 stops" && longCopy.line == RideStopLine(passed: true, ahead: 3, hidden: 6, bus: 0, alert: false))
        // Stale or uncertain: the get-off stop alone, no bus, no number.
        let staleCopy = RideLiveActivityCopy(state: moving.state, isStale: true, chinese: false, now: now)
        precondition(!staleCopy.big && staleCopy.headline == "Waiting for a location update" && staleCopy.nextStopName == nil && staleCopy.eta == nil)
        precondition(staleCopy.line == RideStopLine(passed: false, ahead: 1, hidden: 0, bus: nil, alert: false))
        let uncertain = make(.uncertain, now).state
        precondition(uncertain.busFraction == nil && uncertain.passed == nil)
        precondition(RideLiveActivityCopy(state: uncertain, isStale: false, chinese: false, now: now).headline == "Position uncertain")
        // The alert card: the get-off ring doubled, and the words of the journey bar.
        let alerted = RideLiveActivityCopy(state: .alerted(destination: "Destination", qualified: false, locationOnly: false), isStale: true, chinese: false)
        precondition(alerted.headline == "Get off next" && alerted.line?.alert == true)
        precondition(RideLiveActivityCopy(state: .alerted(destination: "D", qualified: true, locationOnly: false), isStale: false, chinese: true).headline
            == "可能快到了，請留意站名")
        // A ride that ended without its alert: a final card in words, never stale, no line (the route on the bus instead).
        let ended = RideLiveActivityCopy(state: .ended(destination: "Destination", missed: false), isStale: true, chinese: false)
        precondition(ended.headline == "Tracking stopped. Check the stop names" && ended.line == nil && !ended.big && ended.eta == nil)
        let missed = RideLiveActivityCopy(state: .ended(destination: "Destination", missed: true), isStale: false, chinese: true)
        precondition(missed.headline == "已經過目的地" && missed.state.final)
        let endedData = try JSONEncoder().encode(RideLiveActivityContent.ended(destination: "D", missed: true))
        let endedBack = try JSONDecoder().decode(RideLiveActivityContent.self, from: endedData)
        precondition(endedBack == .ended(destination: "D", missed: true))
        // A GPS location alert has no stops to draw.
        precondition(RideLiveActivityCopy(state: location.state, isStale: false, chinese: false, now: now).line == nil)
        precondition(location.state.busFraction == nil)

        let id = UUID()
        let link = RideLiveActivityLink.url(for: id)!
        precondition(RideLiveActivityLink.session(from: link) == id)
        for url in [
            "https://activity/\(id)", "tpbus-ride://unrelated/\(id)", "tpbus-ride://activity/\(id)/extra",
            "tpbus-ride://activity/\(id)?ignored=true", "tpbus-ride://user@activity/\(id)",
            "tpbus-ride://activity/not-a-session"
        ] {
            precondition(RideLiveActivityLink.session(from: URL(string: url)!) == nil)
        }
        print("Live Activity freshness, journey line, Codable and deep-link checks passed.")
    }
}
