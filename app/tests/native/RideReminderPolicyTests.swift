import CoreLocation
import Foundation

// Run with swiftc ios/App/App/RideReminderPolicy.swift tests/native/RideReminderPolicyTests.swift -o /tmp/ride-reminder-policy-tests && /tmp/ride-reminder-policy-tests
@main
struct RideReminderPolicyTests {
  typealias P = RideReminderPolicy

  static func main() {
    requests()
    fixes()
    alerts()
    repeats()
    ending()
    telemetry()
    shared()
    print("RideReminderPolicyTests passed")
  }

  static func requests() {
    let riding = P.Current(id: "a", active: true, submission: "none")
    let alerting = P.Current(id: "a", active: true, submission: "pending")
    let ended = P.Current(id: "a", active: false, submission: "submitted")

    // Start: with nothing active it must replace nothing; with a ride active it must name it; never the same session twice.
    precondition(!P.startConflicts(nil, replaceSessionId: nil, sessionId: "b"))
    precondition(!P.startConflicts(ended, replaceSessionId: nil, sessionId: "b"))
    precondition(P.startConflicts(ended, replaceSessionId: nil, sessionId: "a"))
    precondition(P.startConflicts(riding, replaceSessionId: nil, sessionId: "b"))
    precondition(!P.startConflicts(riding, replaceSessionId: "a", sessionId: "b"))
    precondition(P.startConflicts(riding, replaceSessionId: "a", sessionId: "a"))
    precondition(P.startConflicts(nil, replaceSessionId: "a", sessionId: "b"))
    // An alert on its way to the system is never replaced.
    precondition(P.startConflicts(alerting, replaceSessionId: "a", sessionId: "b"))

    // Stop (cancel): only the active session it names.
    precondition(!P.stopConflicts(riding, sessionId: "a"))
    precondition(P.stopConflicts(riding, sessionId: "b"))
    precondition(P.stopConflicts(ended, sessionId: "a"))
    precondition(P.stopConflicts(nil, sessionId: "a"))

    // Destination change: same session and revision, before any alert, to a stop after the first.
    func change(_ current: P.Current?, id: String? = "a", revision: Int? = 2, occurrence: Int? = 3) -> String? {
      P.destinationChangeRejection(current, sessionId: id, revision: 2, requestedRevision: revision, occurrence: occurrence, stopCount: 10)
    }
    precondition(change(riding) == nil)
    precondition(change(riding, id: "b") == "session-conflict")
    precondition(change(riding, revision: 1) == "session-conflict")
    precondition(change(riding, revision: nil) == "session-conflict")
    precondition(change(alerting) == "session-conflict")
    precondition(change(ended) == "session-conflict")
    precondition(change(nil) == "session-conflict")
    precondition(change(riding, occurrence: 0) == "invalid-destination")
    precondition(change(riding, occurrence: 10) == "invalid-destination")
    precondition(change(riding, occurrence: 9) == nil)
    precondition(change(riding, occurrence: nil) == "invalid-destination")
    precondition(P.destinationChangeRejection(riding, sessionId: "a", revision: 0, requestedRevision: 0, occurrence: 1, stopCount: 0)
      == "invalid-destination")
  }

  static func telemetry() {
    // Each fix counts once, by its reason; the gap since the last fix raises the longest gap only.
    var stats = P.countFix([:], reason: 0, gapMs: nil)
    precondition(stats == ["fixes": 1, "stale": 0, "inaccurate": 0, "offRoute": 0, "ambiguous": 0, "implausible": 0, "maxGapMs": 0])
    stats = P.countFix(stats, reason: 3, gapMs: 30_000)
    stats = P.countFix(stats, reason: 1, gapMs: 2_000)
    stats = P.countFix(stats, reason: 5, gapMs: 1_000)
    precondition(stats == ["fixes": 4, "stale": 1, "inaccurate": 0, "offRoute": 1, "ambiguous": 0, "implausible": 1, "maxGapMs": 30_000])
    // The alert's distances: what its fix left to go; unknown (negative) is left out.
    precondition(P.alertValues(match(alert: 1, remaining: 1, distance: 320, seconds: 45))
      == ["alertStops": 1, "alertDistanceM": 320, "alertSeconds": 45])
    // Its stops are those the bus serves: freeway points at 7 and 8 do not count.
    precondition(P.alertValues(match(alert: 1, remaining: 3, distance: 1900, seconds: 170), destination: 9,
                               passBy: (0..<10).map { $0 == 7 || $0 == 8 })["alertStops"] == 1)
    precondition(P.alertValues(match(alert: 2, remaining: -1, distance: -1, seconds: -1)).isEmpty)
  }

  static func match(state: Int = 2, reason: Int = 0, alert: Int = 0, high: Bool = true, remaining: Int = 6, distance: Double = 3000,
                    seconds: Double = 400) -> P.Match {
    P.Match(state: state, reason: reason, alert: alert, highConfidence: high, lastPassed: 3, next: 4, remaining: remaining,
            distance: distance, estimatedSeconds: seconds)
  }

  static func fixes() {
    // Tracking with every progress value known.
    precondition(P.outcome(match()) == .progress(state: "tracking", reason: nil, confidence: "high", values: [
      "lastPassedOccurrence": 3, "nextOccurrence": 4, "remainingStops": 6, "remainingDistanceM": 3000, "estimatedSeconds": 400,
    ]))
    // Unknown values (negative) are left out, and confidence falls to medium, or low when the stops left are unknown.
    precondition(P.outcome(match(state: 1, reason: 3, high: false, distance: -1, seconds: -1))
      == .progress(state: "uncertain", reason: "off-route", confidence: "medium", values: [
        "lastPassedOccurrence": 3, "nextOccurrence": 4, "remainingStops": 6,
      ]))
    guard case let .progress(state, _, confidence, values) = P.outcome(match(state: 0, high: false, remaining: -1)) else { fatalError() }
    precondition(state == "acquiring" && confidence == "low" && values["remainingStops"] == nil)
    guard case let .progress(approaching, reason, _, _) = P.outcome(match(state: 3, reason: 5)) else { fatalError() }
    precondition(approaching == "approaching" && reason == "implausible-motion")
    // Past the destination before an alert; a result outside the matcher's range is ignored, not a crash.
    precondition(P.outcome(match(state: 4)) == .missed)
    precondition(P.outcome(match(state: 5)) == .ignored)
    precondition(P.outcome(match(reason: 6)) == .ignored)
    precondition(P.outcome(match(state: -1)) == .ignored)
    // A stale fix is set aside.
    precondition(match(reason: 1).setAside && !match(reason: 2).setAside)
    // One delivery of several fixes: an alert from an earlier fix is not lost to a later one that stopped moving or was stale; a later
    // pass of the stop wins.
    let alert = match(state: 3, alert: 1)
    precondition(P.decisive([]) == nil && P.decisive([match(reason: 1)]) == nil)
    precondition(P.decisive([match(), match(), match(reason: 1)]) == 1)
    precondition(P.decisive([alert, match()]) == 0)
    precondition(P.decisive([match(), alert, match(reason: 1)]) == 1)
    precondition(P.decisive([match(state: 3, alert: 2), alert, match()]) == 1)
    precondition(P.decisive([alert, match(state: 4)]) == 1)
    // A later fix off the route, ambiguous or uncertain takes the alert back.
    precondition(P.decisive([alert, match(state: 1, reason: 3)]) == 1)
    precondition(P.decisive([alert, match(state: 1, reason: 4)]) == 1)
    precondition(P.decisive([alert, match(state: 0)]) == 1) // acquiring: the track was lost and is starting again
    // Only an unbroken run of tracking fixes keeps it: an off-route fix in between took it back.
    precondition(P.decisive([alert, match(state: 1, reason: 3), match()]) == 2)
    precondition(P.decisive([alert, match(reason: 1), match(state: 3), match()]) == 0)

    // Sampling: every fix unless confidently tracking far out; every 15 m within 4 stops, 1.2 km or 90 s; else every 40 m.
    func sampling(_ state: String = "tracking", high: Bool = true, remaining: Int = 6, distance: Double = 3000, seconds: Double = 400)
      -> P.Sampling
    {
      P.sampling(state: state, highConfidence: high, remaining: remaining, distance: distance, estimatedSeconds: seconds)
    }
    precondition(sampling() == .far)
    precondition(sampling("approaching") == .finest)
    precondition(sampling(high: false) == .finest)
    precondition(sampling(distance: 399) == .finest)
    precondition(sampling(seconds: 45) == .finest)
    precondition(sampling(seconds: 0) == .finest)
    precondition(sampling(seconds: -1) == .far) // unknown time
    precondition(sampling(remaining: 4) == .near)
    precondition(sampling(distance: 1199) == .near)
    precondition(sampling(seconds: 90) == .near)
    precondition(sampling(remaining: 5, distance: 1200, seconds: 91) == .far)
    precondition(P.Sampling.far.accuracy == kCLLocationAccuracyNearestTenMeters && P.Sampling.far.distanceFilter == 40)

    // Saving: on a state change, else at most every 10 s.
    precondition(P.persistAfterFix(stateChanged: true, now: 1000, lastWrite: 999))
    precondition(!P.persistAfterFix(stateChanged: false, now: 10_999, lastWrite: 999))
    precondition(P.persistAfterFix(stateChanged: false, now: 11_000, lastWrite: 999))
  }

  static func alerts() {
    // When: an alert from a fix at most 15 s old; 1 is "next stop", any other positive value "may be approaching".
    precondition(P.alertKind(alert: 1, fixAtMs: 0, now: 15_000) == .next)
    precondition(P.alertKind(alert: 2, fixAtMs: 0, now: 1_000) == .qualified)
    precondition(P.alertKind(alert: 1, fixAtMs: 0, now: 15_001) == nil)
    precondition(P.alertKind(alert: 0, fixAtMs: 0, now: 0) == nil)

    // Deduplication: one check at a time, and none once an alert was handed over (pending, submitted, failed, unknown).
    precondition(P.mayCheckAlert(checking: false, submission: "none"))
    precondition(!P.mayCheckAlert(checking: true, submission: "none"))
    for handed in ["pending", "submitted", "failed", "unknown"] { precondition(!P.mayCheckAlert(checking: false, submission: handed)) }
    precondition(!P.mayCheckAlert(checking: false, submission: nil))

    // How: the Live Activity in the background unless the session asks for a notification; a notification in the foreground.
    precondition(P.alertViaLiveActivity(alertVia: nil, appActive: false))
    precondition(!P.alertViaLiveActivity(alertVia: nil, appActive: true))
    precondition(!P.alertViaLiveActivity(alertVia: "notification", appActive: false))

    // Text, in both languages; a location-only ride never says it is the next stop.
    precondition(P.alertText(.next, proximity: false, chinese: false, destination: "Taipei 101")
      == .init(title: "Get off at the next stop!", body: "Taipei 101 — Get ready to alight and press the stop button."))
    precondition(P.alertText(.next, proximity: false, chinese: true, destination: "台北101")
      == .init(title: "下一站下車！", body: "台北101 — 請準備下車，並按下下車鈴。"))
    precondition(P.alertText(.qualified, proximity: false, chinese: false, destination: "Taipei 101")
      == .init(title: "Your stop may be approaching. Check the stop name.", body: "Taipei 101 — If this is the next stop, press the stop button."))
    precondition(P.alertText(.qualified, proximity: true, chinese: true, destination: "家").title == "目的地可能快到了，請留意站名")
    precondition(P.alertText(.next, proximity: true, chinese: false, destination: "Home").title == "Your stop may be approaching. Check the stop name.")
  }

  static func repeats() {
    // One notification for the alert and one for each repeat, all of them the session's.
    let ids = P.notificationIds(session: "0b7c-1")
    precondition(ids == ["tpbus.ride.0b7c-1", "tpbus.ride.0b7c-1.2", "tpbus.ride.0b7c-1.3"])
    precondition(ids.count == P.alertRepeatsMs.count + 1)
    for id in ids { precondition(P.session(ofNotification: id) == "0b7c-1") }
    let past = P.pastIds(session: "0b7c-1")
    precondition(past.count == 3 && past.allSatisfy { P.session(ofNotification: $0) == "0b7c-1" && !ids.contains($0) })
    precondition(P.session(ofNotification: P.readyId(session: "0b7c-1")) == "0b7c-1" && !ids.contains(P.readyId(session: "0b7c-1")))
    precondition(P.session(ofNotification: "someone.else") == nil)
  }

  static func ending() {
    // What an ending records: the given submission, else an alert in flight becomes unknown (never sent twice after a relaunch).
    precondition(P.submissionAtEnd(given: "submitted", current: "pending") == "submitted")
    precondition(P.submissionAtEnd(given: nil, current: "pending") == "unknown")
    precondition(P.submissionAtEnd(given: nil, current: "none") == "none")
    precondition(P.submissionAtEnd(given: nil, current: nil) == nil)

    // A failed or missed ride also says so in a notification, in the background, unless notifications are what failed.
    precondition(P.announcesEnd(state: "failed", reason: "off-route", announce: true, appActive: false))
    precondition(P.announcesEnd(state: "missed", reason: "destination-passed", announce: true, appActive: false))
    precondition(!P.announcesEnd(state: "missed", reason: "destination-passed", announce: true, appActive: true))
    precondition(!P.announcesEnd(state: "failed", reason: "session-interrupted", announce: false, appActive: false))
    for state in ["cancelled", "alerted", "expired"] {
      precondition(!P.announcesEnd(state: state, reason: nil, announce: true, appActive: false))
    }
    for reason in ["permission-notification", "notification-failed", "submission-unknown"] {
      precondition(!P.announcesEnd(state: "failed", reason: reason, announce: true, appActive: false))
    }
    precondition(P.endText(missed: true, chinese: false, destination: "Taipei 101") == .init(title: "Destination passed", body: "Taipei 101"))
    precondition(P.endText(missed: false, chinese: true, destination: "台北101")
      == .init(title: "已停止追蹤", body: "不會再提醒「台北101」，請自行留意站名。"))

    // Expiry: an active ride at or past its time limit; an ended one stays as it ended.
    precondition(P.expired(state: "tracking", expiresAtMs: 1000, now: 1000))
    precondition(!P.expired(state: "tracking", expiresAtMs: 1001, now: 1000))
    precondition(P.expired(state: "acquiring", expiresAtMs: 0, now: 1000))
    precondition(!P.expired(state: "alerted", expiresAtMs: 0, now: 1000))
    precondition(!P.expired(state: nil, expiresAtMs: 0, now: 1000))
  }

  /// The decisions shared with Android and the TypeScript simulator (tests/fixtures/ride-reminder/decisions.json; run from app/).
  static func shared() {
    let data = FileManager.default.contents(atPath: "tests/fixtures/ride-reminder/decisions.json")!
    let fixture = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
    func cases(_ section: String) -> [[String: Any]] { fixture[section] as! [[String: Any]] }
    func match(_ any: Any?) -> P.Match {
      let r = (any as! [NSNumber]).map(\.doubleValue)
      return P.Match(state: Int(r[0]), reason: Int(r[1]), alert: Int(r[2]), highConfidence: r[6] == 1, lastPassed: Int(r[3]),
                     next: Int(r[4]), remaining: Int(r[5]), distance: r[7], estimatedSeconds: r[8])
    }
    func str(_ v: Any?) -> String? { v as? String }
    func current(_ c: [String: Any]) -> P.Current? {
      (c["current"] as? [String: Any]).map { P.Current(id: $0["id"] as! String, active: $0["active"] as! Bool, submission: "none") }
    }
    func check(_ ok: Bool, _ c: [String: Any]) { precondition(ok, "shared decision differs: \(c)") }

    for c in cases("outcome") {
      let want = c["expect"] as! [String: Any]
      let got = P.outcome(match(c["result"]))
      if want["missed"] != nil { check(got == .missed, c); continue }
      let w = want["progress"] as! [String: Any]
      let values = (w["values"] as! [String: NSNumber]).mapValues(\.doubleValue)
      check(got == .progress(state: w["state"] as! String, reason: str(w["reason"]), confidence: w["confidence"] as! String, values: values), c)
    }
    for c in cases("alert") {
      let m = match(c["result"])
      let kind = P.alertKind(alert: m.alert, fixAtMs: 0, now: 0)
      check((kind == .next ? "next" : kind == .qualified ? "qualified" : nil) == str(c["expect"]), c)
    }
    precondition((fixture["alertRepeatsMs"] as! [NSNumber]).map(\.doubleValue) == P.alertRepeatsMs)
    for c in cases("repeats") {
      let since = (c["sinceTouchMs"] as? NSNumber)?.doubleValue
      check(P.repeats(appOnScreen: c["appOnScreen"] as! Bool, sinceTouchMs: since) == c["expect"] as! Bool, c)
    }
    for c in cases("passedStop") {
      let nearest = (c["nearest"] as? NSNumber)?.doubleValue ?? .infinity
      check(P.passedStop(nearestM: nearest, awayM: (c["away"] as! NSNumber).doubleValue) == c["expect"] as! Bool, c)
    }
    for c in cases("setAside") { check(match(c["result"]).setAside == c["expect"] as! Bool, c) }
    for c in cases("keepsAlert") { check(P.keepsAlert(match(c["result"])) == c["expect"] as! Bool, c) }
    for c in cases("decisive") { check(P.decisive((c["results"] as! [Any]).map(match)) == c["expect"] as? Int, c) }
    for c in cases("served") {
      let want = c["expect"] as! [String: Any]
      let got = P.served(lastPassed: c["lastPassed"] as? Int, next: c["next"] as? Int, remaining: c["remaining"] as? Int,
                         destination: c["destination"] as? Int, passBy: (c["passBy"] as! [Int]).map { $0 == 1 })
      check(got == P.Served(lastPassed: want["lastPassed"] as? Int, next: want["next"] as? Int, remaining: want["remaining"] as? Int), c)
    }
    for c in cases("stopConflicts") { check(P.stopConflicts(current(c), sessionId: c["sessionId"] as? String) == c["expect"] as! Bool, c) }
    for c in cases("startConflicts") {
      check(P.startConflicts(current(c), replaceSessionId: str(c["replaceSessionId"]), sessionId: c["sessionId"] as? String) == c["expect"] as! Bool, c)
    }
    for c in cases("expired") {
      check(P.expired(state: str(c["state"]), expiresAtMs: (c["expiresAtMs"] as! NSNumber).doubleValue, now: (c["now"] as! NSNumber).doubleValue)
        == c["expect"] as! Bool, c)
    }
    for c in cases("announcesEnd") {
      check(P.announcesEnd(state: c["state"] as! String, reason: str(c["reason"]), announce: c["announce"] as! Bool, appActive: c["foreground"] as! Bool)
        == c["expect"] as! Bool, c)
    }
    func text(_ any: Any?) -> P.Text { let o = any as! [String: String]; return P.Text(title: o["title"]!, body: o["body"]!) }
    for c in cases("alertText") {
      let kind: P.AlertKind = c["kind"] as! String == "next" ? .next : .qualified
      check(P.alertText(kind, proximity: c["proximity"] as! Bool, chinese: c["zh"] as! Bool, destination: c["destination"] as! String) == text(c["expect"]), c)
    }
    for c in cases("readyText") {
      check(P.readyText(chinese: c["zh"] as! Bool, destination: c["destination"] as! String) == text(c["expect"]), c)
    }
    for c in cases("pastText") {
      let got = P.pastText(chinese: c["zh"] as! Bool, destination: c["destination"] as! String, next: c["next"] as? String, left: c["left"] as! Bool)
      check(got == text(c["expect"]), c)
    }
    for c in cases("namesNext") {
      check(P.namesNext(aheadM: (c["aheadM"] as! NSNumber).doubleValue) == (c["expect"] as! Bool), c)
    }
    for c in cases("endText") {
      check(P.endText(missed: c["missed"] as! Bool, chinese: c["zh"] as! Bool, destination: c["destination"] as! String) == text(c["expect"]), c)
    }
  }
}
