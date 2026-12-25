import Capacitor
import CoreLocation
import UIKit
import UserNotifications

private let rideAlertCategory = "ride-alert"
private let rideReadyCategory = "ride-ready"
private let rideAlertSound = UNNotificationSound(named: UNNotificationSoundName(RideReminderPolicy.alertSound))
private func rideNow() -> Double { Date().timeIntervalSince1970 * 1000 }

private final class RideSession {
    var config: JSObject
    var status: JSObject
    var matcher: OpaquePointer?
    var checkingAlert = false
    var startedAt = 0.0
    var latestFix: (time: Double, result: RideMatchResult)?
    /// The fix that raised the alert: the alert goes out from it once the notification settings come back, whatever fixes came since.
    var alertFix: (time: Double, result: RideMatchResult)?
    /// The alert that goes out without another good fix (`armSilentAlert`): when, and when the system's own copy of it is due.
    var silentTimer: Timer?
    var systemAlertAt: Double?
    /// That copy is from the process before this one: it stands until tracking knows better (`armSilentAlert`).
    var systemAlertCarried = false
    /// The system is being asked whether that copy has gone out (`systemAlerted`).
    var checkingSystemAlert = false
    /// The rider answered the system's copy before the app found that it had gone out.
    var alertSeen = false
    /// The last fix's time, for the longest gap in `rideStats` (not kept across a relaunch: that first gap is not counted).
    var lastFixTime: Double?
    /// The ride's trace on the device, when the rider asked for one (`config.trace`, debug builds).
    var trace: RideTrace?
    var tracedSampling: RideReminderPolicy.Sampling?

    init(config: JSObject, status: JSObject, matcher: OpaquePointer? = nil) {
        self.config = config
        self.status = status
        self.matcher = matcher
    }

    deinit { releaseMatcher() }
    func releaseMatcher() {
        if let matcher { ride_matcher_destroy(matcher) }
        matcher = nil
    }

    var id: String { config["sessionId"] as? String ?? "" }
    var route: JSObject { config["route"] as? JSObject ?? [:] }
    var expiry: Double { config["expiresAtMs"] as? Double ?? 0 }
    var active: Bool { RideReminderPolicy.activeStates.contains(status["state"] as? String ?? "") }
    var submission: String? { status["notificationSubmission"] as? String }
    var request: RideReminderPolicy.Current { .init(id: id, active: active, submission: submission) }
    var zh: Bool { config["language"] as? String == "zh-Hant" }
    var revision: Int { status["destinationRevision"] as? Int ?? 0 }
    /// The alert's notification, then its repeats'.
    var notificationIds: [String] { RideReminderPolicy.notificationIds(session: id) }
    var notificationId: String { notificationIds[0] }
    /// Those of the second alert, that the stop is passed.
    var pastIds: [String] { RideReminderPolicy.pastIds(session: id) }
    /// Where the get-off stop is.
    var destination: CLLocation? {
        guard let points = route["coordinates"] as? [[Double]], let index = status["destinationOccurrence"] as? Int else { return nil }
        let at = route["mode"] as? String == "proximity" ? 0 : stops.indices.contains(index) ? stops[index]["vertex"] as? Int : nil
        guard let vertex = at, points.indices.contains(vertex), points[vertex].count == 2 else { return nil }
        return CLLocation(latitude: points[vertex][1], longitude: points[vertex][0])
    }
    var stops: [JSObject] { route["stops"] as? [JSObject] ?? [] }
    /// The stops around the get-off stop, as the page sent them (`way`), with its place among them; nil when it sent none.
    var way: (stops: [JSObject], destination: Int)? {
        guard let way = route["way"] as? [JSObject], let occurrence = status["destinationOccurrence"] as? Int,
              let index = way.firstIndex(where: { $0["occurrence"] as? Int == occurrence }) else { return nil }
        return (way, index)
    }
    /// Which stops the bus only drives past, as the page marked them (none from an older page).
    var passBy: [Bool] { stops.map { $0["passBy"] as? Bool == true } }

    static func parse(_ config: JSObject) -> RideSession? {
        let now = rideNow()
        guard let id = config["sessionId"] as? String, UUID(uuidString: id) != nil,
              let language = config["language"] as? String, ["en", "zh-Hant"].contains(language),
              let expiry = config["expiresAtMs"] as? Double, expiry > now, expiry <= now + 10_810_000,
              let route = config["route"] as? JSObject, route["version"] as? Int == 1,
              let routeId = route["routeId"] as? String, !routeId.isEmpty,
              let routeName = route["routeName"] as? String, !routeName.isEmpty,
              let directionName = route["directionName"] as? String, !directionName.isEmpty,
              let direction = route["direction"] as? Int, (0...1).contains(direction),
              let coords = route["coordinates"] as? [[Double]], (1...50_000).contains(coords.count),
              coords.allSatisfy({ $0.count == 2 }),
              let stops = route["stops"] as? [JSObject], (2...1000).contains(stops.count),
              let destination = config["destinationOccurrence"] as? Int, (1..<stops.count).contains(destination) else { return nil }
        let boarding = config["boardingOccurrence"] as? Int ?? -1
        guard boarding >= -1, boarding < destination else { return nil }
        let stopSequence = route["mode"] as? String == "stop-sequence"
        let roadGaps = route["mode"] as? String == "road-gaps"
        let proximity = route["mode"] as? String == "proximity"
        guard route["mode"] == nil || stopSequence || roadGaps || proximity else { return nil }
        guard let name = stops[destination]["name"] as? String, !name.isEmpty,
              let stopId = stops[destination]["stopId"] as? String, !stopId.isEmpty else { return nil }
        if proximity {
            guard coords.count <= 2, route["proximityOccurrence"] as? Int == destination, config["boardingOccurrence"] == nil,
                  stops[destination]["occurrence"] as? Int == destination else { return nil }
        }
        guard let matcher = makeMatcher(config) else { return nil }
        var status: JSObject = [
            "sessionId": id, "routeId": routeId, "routeName": routeName, "direction": direction,
            "destinationRevision": 0, "destinationOccurrence": destination, "expiresAtMs": expiry,
            "destinationName": name,
            "state": "acquiring", "confidence": "low", "notificationSubmission": "none"
        ]
        if stopSequence || roadGaps || proximity { status["mode"] = route["mode"] }
        return RideSession(config: config, status: status, matcher: matcher)
    }

    /// The matcher for a config `parse` accepted, at its current destination. `boarding` replaces the config's boarding stop (-1: none).
    static func makeMatcher(_ config: JSObject, boarding: Int? = nil) -> OpaquePointer? {
        guard let route = config["route"] as? JSObject, let coords = route["coordinates"] as? [[Double]], let first = coords.first,
              let stops = route["stops"] as? [JSObject], let destination = config["destinationOccurrence"] as? Int else { return nil }
        let matcher: OpaquePointer?
        if route["mode"] as? String == "proximity" {
            let from = coords.count == 2 ? coords[1] : [.nan, .nan]
            matcher = ride_matcher_create_proximity(first[0], first[1], from[0], from[1])
            if let matcher, let metres = route["alertWithinM"] as? Double { ride_matcher_warn_within(matcher, metres) }
            if let matcher, let metres = route["getReadyWithinM"] as? Double { ride_matcher_ready_within(matcher, metres) }
        } else {
            matcher = makeRouteMatcher(coords, stops, destination, boarding ?? config["boardingOccurrence"] as? Int ?? -1)
        }
        if let matcher, route["mode"] as? String == "stop-sequence" { ride_matcher_use_stop_sequence(matcher) }
        if let matcher, route["mode"] as? String == "road-gaps" { ride_matcher_use_road_gaps(matcher) }
        if let matcher, route["mode"] == nil { ride_matcher_use_legs(matcher) }
        return matcher
    }

    private static func makeRouteMatcher(_ coords: [[Double]], _ stops: [JSObject], _ destination: Int, _ boarding: Int) -> OpaquePointer? {
        var vertices: [Int32] = []
        var distances: [Double] = []
        for (i, stop) in stops.enumerated() {
            guard stop["occurrence"] as? Int == i,
                  let id = stop["stopId"] as? String, !id.isEmpty,
                  let name = stop["name"] as? String, !name.isEmpty,
                  let vertex = stop["vertex"] as? Int, let intVertex = Int32(exactly: vertex),
                  let distance = stop["distanceM"] as? Double else { return nil }
            vertices.append(intVertex)
            distances.append(distance)
        }
        let matcher = ride_matcher_create(coords.flatMap { $0 }, Int32(coords.count), vertices, distances, Int32(stops.count),
                                          Int32(destination), Int32(boarding))
        if let matcher {
            for (i, stop) in stops.enumerated() where stop["passBy"] as? Bool == true { ride_matcher_mark_pass_by(matcher, Int32(i)) }
        }
        return matcher
    }
}

/// Process owner for one session. Access is serialized on the main queue and independent of the renderer and bridge.
/// Consumes physical fixes from the authoritative process-scoped LocationService.shared.
final class RideReminderRuntime: NSObject, NotificationHandlerProtocol {
    static let shared = RideReminderRuntime()
    private static let locationClientId = "ride-reminder"
    /// How long after the app would raise the alert itself the system does, in case the app is suspended or gone by then.
    private static let systemAlertDelayMs: Double = 20_000
    private let notifications = UNUserNotificationCenter.current()
    private let liveActivity = RideLiveActivity()
    private var ride: RideSession?
    private var file: URL?
    private var expiryTimer: Timer?
    private var lastWrite: Double = 0
    private var startPending = false
    /// A ride from a process that ended, waiting for the app to come to the front to track again (`resumeIfNeeded`).
    private var resumePending = false
    private var opened: String?
    /// The get-off alert while it may still come again, or the rider may be carried past the stop (`followRepeats`).
    private final class Repeats {
        let session: RideSession
        /// Given again until the last repeat, or the bus passed the stop.
        var sounding = true
        /// The watcher for a bus that goes on past the stop, and the stops it knows; nil once it has said so, or cannot.
        var past: OpaquePointer?
        var stops: [JSObject] = []
        /// The bus is past the stop, and the second alert on its way.
        var telling = false
        /// When the watch ends, and its timer, which each position moves on (`pastQuietMs`).
        var pastUntil = 0.0
        var pastTimer: Timer?
        let destination: CLLocation?
        /// How near the stop the bus has come, in metres.
        var nearest = Double.infinity
        var timers: [Timer] = []
        init(_ session: RideSession) {
            self.session = session
            destination = session.destination
        }

        func endPast() {
            if let past { ride_passed_destroy(past) }
            past = nil
            pastTimer?.invalidate()
            pastTimer = nil
        }

        deinit { endPast() }
    }
    private var repeats: Repeats?
    /// When the rider last touched or opened the app (system uptime).
    private var touchedAt: Double?
    private static let repeatsClientId = "ride-reminder-repeats"
    weak var plugin: RideReminderPlugin?

    override private init() {
        super.init()
        // Unlocking a phone with a passcode: the rider is awake.
        NotificationCenter.default.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) {
            [weak self] _ in self?.endRepeats()
        }
        do {
            let fm = FileManager.default
            var dir = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                .appendingPathComponent("RideReminder", isDirectory: true)
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            var resources = URLResourceValues()
            resources.isExcludedFromBackup = true
            try dir.setResourceValues(resources)
            let url = dir.appendingPathComponent("session-v1.json")
            file = url
            if let data = try? Data(contentsOf: url),
               let saved = try? JSONSerialization.jsonObject(with: data) as? NSDictionary,
               let values = JSTypes.coerceDictionaryToJSObject(saved),
               let config = values["config"] as? JSObject, let status = values["status"] as? JSObject {
                let previous = RideSession(config: config, status: status)
                ride = previous
                // A session from a process that ended (this runs at every launch). A recent ride comes back once the app is in front,
                // where location can start again; the others end with a card that says so, but no notification.
                if previous.active {
                    let fate = RideResume.decide(submission: status["notificationSubmission"] as? String, expiresAtMs: previous.expiry,
                                                 savedAtMs: values["savedAtMs"] as? Double, now: rideNow())
                    // The copy of the alert the ended process left with the system (`armSilentAlert`): it has gone out, or it stands on
                    // until this one tracks again.
                    if status["notificationSubmission"] as? String == "none" { previous.systemAlertAt = values["systemAlertAtMs"] as? Double }
                    previous.systemAlertCarried = previous.systemAlertAt != nil
                    switch fate {
                    case _ where systemAlerted(previous): break // that copy was the ride's one alert
                    case .resume:
                        // Nothing is written until it resumes: the saved time still says when it was last tracked.
                        previous.status["state"] = "acquiring"
                        previous.status["confidence"] = "low"
                        previous.status.removeValue(forKey: "reason")
                        clearProgress(previous)
                        resumePending = true
                    case .submissionUnknown: terminal(previous, "failed", "submission-unknown", "unknown", announce: false)
                    case .expired: terminal(previous, "expired")
                    case .interrupted: terminal(previous, "failed", "session-interrupted", announce: false)
                    }
                }
            }
        } catch {
            file = nil
        }
    }

    private func persist(_ session: RideSession) -> Bool {
        guard let file else { return false }
        do {
            // `savedAtMs`: when the ride was last tracked, for deciding whether it can resume after the process ends (RideResume).
            var values: [String: Any] = ["config": session.config, "status": session.status, "savedAtMs": rideNow()]
            if let at = session.systemAlertAt { values["systemAlertAtMs"] = at }
            let data = try JSONSerialization.data(withJSONObject: values)
            try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            lastWrite = rideNow()
            return true
        } catch { return false }
    }

    private func clearProgress(_ session: RideSession) {
        for key in ["lastPassedOccurrence", "nextOccurrence", "remainingStops", "remainingDistanceM", "estimatedSeconds"] {
            session.status.removeValue(forKey: key)
        }
    }

    /// Ends the session. A ride that fails or passes its stop never ends silently (design review v2): its Live Activity stays as a final
    /// card that says so, and, with `announce`, a notification says it too unless the app is open (the journey bar shows it) or
    /// notifications are what failed.
    private func terminal(_ session: RideSession, _ state: String, _ reason: String? = nil, _ submission: String? = nil,
                          final: RideLiveActivityContent? = nil, announce: Bool = true) {
        guard ride === session else { return }
        resumePending = false
        // An alert that went out may come again: its later copies stand.
        if state != "alerted" {
            endRepeats()
            disarmSilentAlert(session)
        }
        let ended = state == "failed" || state == "missed"
        let destination = session.status["destinationName"] as? String ?? ""
        let final = final ?? (ended ? RideLiveActivityContent.ended(destination: destination, missed: state == "missed") : nil)
        session.status["state"] = state
        session.status["reason"] = reason
        session.status["confidence"] = "low"
        session.status["endedAtMs"] = rideNow()
        session.status["notificationSubmission"] = RideReminderPolicy.submissionAtEnd(given: submission, current: session.submission)
        clearProgress(session)
        clearReady(session)
        session.releaseMatcher()
        session.trace?.write(["k": "end", "at": rideNow(), "state": state, "reason": (reason as Any?) ?? NSNull(),
                              "submission": (session.submission as Any?) ?? NSNull()])
        session.trace = nil
        LocationService.shared.unregisterClient(id: Self.locationClientId)
        expiryTimer?.invalidate()
        expiryTimer = nil
        _ = persist(session)
        // After the alert (or a ride that ended without it) the card stays for ten minutes, or until swiped away.
        liveActivity.end(final: final.flatMap { state in
            UUID(uuidString: session.id).map { ($0, state, Date().addingTimeInterval(10 * 60)) }
        })
        plugin?.publish(session.status)
        if RideReminderPolicy.announcesEnd(state: state, reason: reason, announce: announce,
                                           appActive: UIApplication.shared.applicationState == .active) {
            announceEnd(session, missed: state == "missed", destination: destination)
        }
    }

    /// The notification for a ride that ended without its alert, under the alert's identifier (a tap opens the journey as the alert does).
    private func announceEnd(_ session: RideSession, missed: Bool, destination: String) {
        notificationSettings { settings in
            guard self.notificationsAllowed(settings) else { return }
            let text = RideReminderPolicy.endText(missed: missed, chinese: session.zh, destination: destination)
            let content = UNMutableNotificationContent()
            content.title = text.title
            content.body = text.body
            content.subtitle = session.status["routeName"] as? String ?? ""
            content.sound = rideAlertSound
            if settings.timeSensitiveSetting == .enabled { content.interruptionLevel = .timeSensitive }
            self.notifications.add(UNNotificationRequest(identifier: session.notificationId, content: content, trigger: nil))
        }
    }

    private func showLiveActivity(_ session: RideSession, starting: Bool = false) {
        guard let id = UUID(uuidString: session.id),
              let route = session.status["routeName"] as? String,
              let destination = session.status["destinationName"] as? String,
              let raw = session.status["state"] as? String,
              let phase = RideLiveActivityPhase(rawValue: raw) else { return }
        let attributes = RideLiveActivityAttributes(session: id, route: route, chinese: session.zh)
        let stops = session.stops
        let destinationIndex = RideLiveActivityContent.stopNumber(session.status["destinationOccurrence"])
        // Stops the bus serves only: the matcher's rows include points on freeways it just drives past.
        let served = RideReminderPolicy.served(
            lastPassed: RideLiveActivityContent.stopNumber(session.status["lastPassedOccurrence"]),
            next: RideLiveActivityContent.stopNumber(session.status["nextOccurrence"]),
            remaining: RideLiveActivityContent.stopNumber(session.status["remainingStops"]),
            destination: destinationIndex, passBy: session.passBy)
        let nextStop = served.next.flatMap { next in
            stops.indices.contains(next) && next != destinationIndex ? stops[next]["name"] as? String : nil
        }
        // The bus between stops, in tenths: a finer position would update the activity on every fix for no visible change.
        let fraction = RideLiveActivityContent.busFraction(
            lastPassed: served.lastPassed, next: served.next, destination: destinationIndex,
            remainingDistance: session.status["remainingDistanceM"] as? Double,
            distances: stops.map { $0["distanceM"] as? Double })
        let progress = RideLiveActivityContent.make(
            destination: destination, phase: phase, nextStop: nextStop,
            remainingStops: served.remaining,
            estimatedSeconds: session.status["estimatedSeconds"] as? Double,
            highConfidence: session.status["confidence"] as? String == "high",
            fix: (session.status["lastFixAtMs"] as? Double).map { Date(timeIntervalSince1970: $0 / 1000) },
            expires: Date(timeIntervalSince1970: session.expiry / 1000), now: Date(),
            locationOnly: session.status["mode"] as? String == "proximity" ? true : nil,
            passed: served.lastPassed != nil, busFraction: (fraction * 10).rounded() / 10,
            remainingDistance: session.status["remainingDistanceM"] as? Double,
            countless: ["stop-sequence", "road-gaps"].contains(session.status["mode"] as? String ?? "") && session.status["reason"] as? String == "off-route"
        )
        if starting { liveActivity.start(attributes: attributes, state: progress.state, staleDate: progress.staleDate) }
        else { liveActivity.update(attributes: attributes, state: progress.state, staleDate: progress.staleDate) }
    }

    func checkExpiry() {
        if let ride, RideReminderPolicy.expired(state: ride.status["state"] as? String, expiresAtMs: ride.expiry, now: rideNow()) {
            terminal(ride, "expired")
        }
    }

    func didBecomeActive() {
        touchedAt = ProcessInfo.processInfo.systemUptime
        checkExpiry()
        endRepeats()
        // Before the reconcile below: a resuming ride claims its activity first, or the reconcile ends it as left over.
        resumeIfNeeded()
        liveActivity.reconcile()
        // Status changes in the background are not published, and the web view sees no visibility change when the phone is unlocked:
        // hand it the current status, so a ride that ended while the phone was locked never still reads as running in the journey bar.
        if let ride { plugin?.publish(ride.status) }
        guard let session = ride, session.active else { return }
        notificationSettings { status in
            guard self.ride === session, session.active else { return }
            if !self.notificationsAllowed(status) { self.terminal(session, "failed", "permission-notification") }
        }
    }

    func didEnterBackground() {
        liveActivity.reconcile()
    }

    func status() -> JSObject? {
        checkExpiry()
        resumeIfNeeded()
        return ride?.status
    }

    /**
     * Tracks a ride from a process that ended again, once the app is in front (When In Use location can only start there). It starts over
     * from "Finding your position" without the boarding stop, which only narrows the first match to around that stop: the bus may be well
     * past it by now. The rest of the session (destination, revision, expiry, Live Activity) carries on.
     */
    private func resumeIfNeeded() {
        guard resumePending, let session = ride, session.active, UIApplication.shared.applicationState == .active else { return }
        resumePending = false
        let why = LocationService.shared.isLocationServicesEnabled ? locationReason() : "location-disabled"
        if let why { terminal(session, "failed", why); return }
        guard let matcher = RideSession.makeMatcher(session.config, boarding: -1) else {
            terminal(session, "failed", "session-interrupted", announce: false); return
        }
        session.matcher = matcher
        session.startedAt = rideNow()
        guard !systemAlerted(session) else { return }
        guard persist(session) else { terminal(session, "failed", "start-failed"); return }
        track(session)
        armSilentAlert(session)
        showLiveActivity(session, starting: true)
        plugin?.publish(session.status)
    }

    func route(for id: String?) -> JSObject? { ride?.id == id ? ride?.route : nil }

    func consumeOpened() -> JSObject? {
        defer { opened = nil }
        return opened.map { ["sessionId": $0] }
    }

    private func conflicts(_ call: CAPPluginCall) -> Bool {
        RideReminderPolicy.startConflicts(ride?.request, replaceSessionId: call.getString("replaceSessionId"),
                                          sessionId: call.getString("sessionId"))
    }

    func start(_ call: CAPPluginCall) {
        checkExpiry()
        guard !startPending, !conflicts(call) else { call.resolve(["reason": "session-conflict"]); return }
        guard UIApplication.shared.applicationState == .active else { call.resolve(["reason": "start-failed"]); return }
        guard let config = JSTypes.coerceDictionaryToJSObject(call.options as NSDictionary), let candidate = RideSession.parse(config) else {
            call.resolve(["reason": "unsupported-snapshot"]); return
        }
        startPending = true
        guard LocationService.shared.isLocationServicesEnabled else { finishStart(call, "location-disabled"); return }
        if LocationService.shared.authorizationStatus == .notDetermined {
            LocationService.shared.requestWhenInUseAuthorization { [weak self] _ in
                self?.preflightNotifications(call, candidate)
            }
        } else {
            preflightNotifications(call, candidate)
        }
    }

    private func locationReason() -> String? {
        guard [.authorizedWhenInUse, .authorizedAlways].contains(LocationService.shared.authorizationStatus) else { return "permission-location" }
        guard LocationService.shared.accuracyAuthorization == .fullAccuracy else { return "permission-precise" }
        return nil
    }

    private func notificationSettings(_ completion: @escaping (UNNotificationSettings) -> Void) {
        notifications.getNotificationSettings { settings in DispatchQueue.main.async { completion(settings) } }
    }

    private func notificationsAllowed(_ settings: UNNotificationSettings) -> Bool {
        settings.authorizationStatus == .authorized && settings.alertSetting == .enabled
    }

    private func preflightNotifications(_ call: CAPPluginCall, _ candidate: RideSession) {
        if let why = locationReason() { finishStart(call, why); return }
        notificationSettings { settings in
            if settings.authorizationStatus == .notDetermined {
                self.notifications.requestAuthorization(options: [.alert, .sound]) { _, _ in
                    self.notificationSettings { self.beginIfReady(call, candidate, settings: $0) }
                }
            } else {
                self.beginIfReady(call, candidate, settings: settings)
            }
        }
    }

    private func beginIfReady(_ call: CAPPluginCall, _ candidate: RideSession, settings: UNNotificationSettings, retries: Int = 12) {
        checkExpiry()
        if conflicts(call) { finishStart(call, "session-conflict"); return }
        if let why = locationReason() { finishStart(call, why); return }
        guard notificationsAllowed(settings) else { finishStart(call, "permission-notification"); return }
        if UIApplication.shared.applicationState == .inactive && retries > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                self.beginIfReady(call, candidate, settings: settings, retries: retries - 1)
            }
            return
        }
        guard UIApplication.shared.applicationState == .active, candidate.expiry > rideNow(), persist(candidate) else {
            finishStart(call, "start-failed"); return
        }
        endRepeats()
        if let previous = ride { disarmSilentAlert(previous) }
        ride?.releaseMatcher()
        // A new ride makes the last one's notification (its alert, or that it ended without one) out of date.
        if let previous = ride {
            notifications.removeDeliveredNotifications(withIdentifiers: previous.notificationIds + previous.pastIds)
            clearReady(previous)
        }
        ride = candidate
        resumePending = false
        candidate.startedAt = rideNow()
        track(candidate)
        showLiveActivity(candidate, starting: true)
        startPending = false
        call.resolve(["status": candidate.status])
        plugin?.publish(candidate.status)
    }

    /// Location and the expiry timer for the current ride (a new one, or one resumed after its process ended).
    private func track(_ session: RideSession) {
        if session.config["trace"] as? Bool == true, session.trace == nil {
            session.trace = RideTrace(session: session.id)
            session.trace?.write(["k": "start", "v": 1, "at": rideNow(), "platform": "ios", "session": session.id,
                                  "destination": session.config["destinationOccurrence"] as? Int ?? -1,
                                  "boarding": session.config["boardingOccurrence"] as? Int ?? -1,
                                  "expiresAtMs": session.expiry, "route": session.route])
        }
        // The alert's button, in the ride's language. Swiping the alert away counts too.
        notifications.setNotificationCategories([UNNotificationCategory(
            identifier: rideAlertCategory,
            actions: [UNNotificationAction(identifier: "got-it", title: session.zh ? "知道了" : "Got it", options: [])],
            intentIdentifiers: [], options: [.customDismissAction, .hiddenPreviewsShowTitle]),
            UNNotificationCategory(identifier: rideReadyCategory, actions: [], intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])])
        expiryTimer?.invalidate()
        expiryTimer = Timer.scheduledTimer(withTimeInterval: max(0, session.expiry - rideNow()) / 1000, repeats: false) { [weak self] _ in
            self?.checkExpiry()
        }
        LocationService.shared.registerClient(
            id: Self.locationClientId,
            requirement: LocationClientRequirement(
                desiredAccuracy: kCLLocationAccuracyBest,
                distanceFilter: kCLDistanceFilterNone,
                allowsBackground: true,
                wantsHeading: false
            ),
            onFix: { [weak self] fixes in self?.handleLocations(fixes) },
            onAuthorization: { [weak self] _, _ in
                guard let self, let ride = self.ride, ride.active, let why = self.locationReason() else { return }
                self.terminal(ride, "failed", why)
            },
            onError: { [weak self] error in
                guard let self, let ride = self.ride, ride.active, (error as? CLError)?.code == .denied else { return }
                self.terminal(ride, "failed", self.locationReason() ?? "location-disabled")
            }
        )
    }

    private func finishStart(_ call: CAPPluginCall, _ reason: String) {
        startPending = false
        call.resolve(["reason": reason])
    }

    func stop(_ call: CAPPluginCall) {
        checkExpiry()
        guard let ride, !RideReminderPolicy.stopConflicts(ride.request, sessionId: call.getString("sessionId")) else {
            call.resolve(["reason": "session-conflict"]); return
        }
        clearNotifications(ride)
        terminal(ride, "cancelled")
        call.resolve(["status": ride.status])
    }

    /// The page closed an ended ride's card: its notification and the Lock Screen's final card go too.
    func clearEnded(_ call: CAPPluginCall) {
        // Not while the rider may still be carried past the stop: a page off the screen does not know whether they are awake.
        let asleep = (repeats != nil || ride?.status["carriedPastAtMs"] != nil) && UIApplication.shared.applicationState != .active
        if let ride, !ride.active, !asleep, ride.id == call.getString("sessionId") {
            seen(ride)
            if let id = UUID(uuidString: ride.id) { liveActivity.clear(session: id) }
        }
        call.resolve()
    }

    func change(_ call: CAPPluginCall) {
        checkExpiry()
        guard let ride, let matcher = ride.matcher else { call.resolve(["reason": "session-conflict"]); return }
        let destination = call.getInt("occurrence")
        if let why = RideReminderPolicy.destinationChangeRejection(
            ride.request, sessionId: call.getString("sessionId"), revision: ride.revision,
            requestedRevision: call.getInt("destinationRevision"), occurrence: destination, stopCount: ride.stops.count
        ) {
            call.resolve(["reason": why]); return
        }
        guard let destination else { call.resolve(["reason": "invalid-destination"]); return }
        let changed = ride_matcher_change(matcher, Int32(destination), rideNow())
        ride.trace?.write(["k": "destination", "at": rideNow(), "occurrence": destination, "ok": changed])
        guard changed else { call.resolve(["reason": "destination-passed"]); return }
        ride.config["destinationOccurrence"] = destination
        ride.status["destinationOccurrence"] = destination
        ride.status["destinationName"] = ride.stops[destination]["name"] as? String
        ride.status["destinationRevision"] = ride.revision + 1
        ride.status["state"] = "acquiring"
        ride.status["confidence"] = "low"
        ride.status.removeValue(forKey: "reason")
        ride.checkingAlert = false
        ride.latestFix = nil
        ride.alertFix = nil
        clearProgress(ride)
        disarmSilentAlert(ride) // it names the old stop
        if persist(ride) {
            showLiveActivity(ride)
            plugin?.publish(ride.status)
        } else { terminal(ride, "failed", "start-failed") }
        call.resolve(["status": ride.status])
    }

    private func handleLocations(_ fixes: [CLLocation]) {
        checkExpiry()
        // After the alert is submitted, nothing more is tracked (the activity is showing the alert until the session ends).
        guard let ride, ride.active, let matcher = ride.matcher, ride.submission == "none", !systemAlerted(ride) else { return }
        var matched: [(time: Double, result: RideMatchResult)] = []
        for fix in fixes {
            let time = fix.timestamp.timeIntervalSince1970 * 1000
            if time < ride.startedAt { continue }
            let speed = fix.speedAccuracy >= 0 && fix.speedAccuracy <= 3 ? fix.speed : .nan
            let course = fix.courseAccuracy >= 0 && fix.courseAccuracy <= 45 ? fix.course : .nan
            let now = rideNow()
            let result = ride_matcher_fix(matcher, fix.coordinate.longitude, fix.coordinate.latitude, fix.horizontalAccuracy,
                                          time, now, speed, course)
            matched.append((time, result))
            let stats = (ride.status["rideStats"] as? JSObject)?.compactMapValues { ($0 as? NSNumber)?.doubleValue } ?? [:]
            ride.status["rideStats"] = RideReminderPolicy.countFix(stats, reason: Int(result.reason),
                                                                   gapMs: ride.lastFixTime.map { max(0, time - $0) }) as JSObject
            ride.lastFixTime = time
            ride.trace?.fix(time: time, now: now, fix: fix, speed: speed, course: course, result: result,
                            background: UIApplication.shared.applicationState != .active)
        }
        // Several fixes can come at once; an alert raised by an earlier one is not lost to a later one that only stopped moving. The
        // status always shows the newest fix.
        let matches = matched.map { RideReminderPolicy.Match($0.result) }
        guard let pick = RideReminderPolicy.decisive(matches),
              let newest = matches.indices.last(where: { !matches[$0].setAside }) else { return }
        let latest = matched[newest]
        let alerting = matches[pick].alert > 0 ? matched[pick] : nil
        let result = matches[newest]
        let state: String
        switch RideReminderPolicy.outcome(result) {
        case .missed: terminal(ride, "missed", "destination-passed"); return
        case .ignored: return
        case let .progress(next, reason, confidence, values):
            // Only a fix the policy accepts can raise the alert (`alert` reads it after the notification settings come back).
            ride.latestFix = latest
            // A pending alert check sends the fix that raised it, unless a fix since (in this delivery too) took it back.
            if let alerting { ride.alertFix = alerting } else if matches.contains(where: { !$0.setAside && !RideReminderPolicy.keepsAlert($0) }) {
                ride.alertFix = nil
            }
            state = next
            ride.status["reason"] = reason
            ride.status["confidence"] = confidence
            clearProgress(ride)
            for (key, value) in values { ride.status[key] = value }
            // The rider reads the steady estimate; the one at the bus's present speed only sets the sampling below.
            let left = ride_matcher_seconds_left(matcher)
            ride.status["estimatedSeconds"] = left >= 0 ? left : nil
        }
        let changed = ride.status["state"] as? String != state
        ride.status["state"] = state
        ride.status["lastFixAtMs"] = latest.time
        let sampling = RideReminderPolicy.sampling(state: state, highConfidence: result.highConfidence, remaining: result.remaining,
                                                   distance: result.distance, estimatedSeconds: result.estimatedSeconds)
        // While silence would raise the alert, a bus standing in traffic must not be silent: fixes come however little it moves.
        setSampling(sampling.accuracy, ride_matcher_alert_by(matcher) > 0 ? kCLDistanceFilterNone : sampling.distanceFilter)
        if let trace = ride.trace, ride.tracedSampling != sampling {
            ride.tracedSampling = sampling
            trace.write(["k": "sampling", "at": rideNow(), "accuracy": sampling.accuracy, "distanceFilter": sampling.distanceFilter])
        }
        if RideReminderPolicy.persistAfterFix(stateChanged: changed, now: rideNow(), lastWrite: lastWrite) { _ = persist(ride) }
        showLiveActivity(ride)
        plugin?.publish(ride.status)
        if alerting != nil { alert(ride); return }
        armSilentAlert(ride)
        if ride_matcher_ready(matcher), ride.status["getReady"] as? Bool != true { getReady(ride) }
    }

    /// The early step of a GPS alert, about a minute out: once, and gone when the alert comes or the ride ends.
    private func getReady(_ session: RideSession) {
        session.status["getReady"] = true
        _ = persist(session) // a ride that resumes does not give it again
        plugin?.publish(session.status)
        notificationSettings { settings in
            guard self.ride === session, session.active, session.submission == "none", self.notificationsAllowed(settings) else { return }
            let text = RideReminderPolicy.readyText(chinese: session.zh, destination: session.status["destinationName"] as? String ?? "")
            let content = self.alertContent(session, text, settings)
            content.categoryIdentifier = rideReadyCategory
            content.sound = .default // short, so that it is told from the alert's
            self.notifications.add(UNNotificationRequest(identifier: RideReminderPolicy.readyId(session: session.id), content: content, trigger: nil))
            session.trace?.write(["k": "ready", "at": rideNow()])
        }
    }

    private func clearReady(_ session: RideSession) {
        notifications.removeDeliveredNotifications(withIdentifiers: [RideReminderPolicy.readyId(session: session.id)])
    }

    /**
     On a long last leg the alert waits until the stop is near, and GPS can be lost until past it. The matcher sets a time by which the
     alert goes out without another good fix; each good fix moves it. A fix that is no good raises it by itself, the timer when none comes
     at all. The system also holds a copy of the notification for a little later, in case the app is suspended or ended by then.
     */
    private func armSilentAlert(_ session: RideSession) {
        session.silentTimer?.invalidate()
        session.silentTimer = nil
        let by = session.matcher.map { ride_matcher_alert_by($0) } ?? 0
        // Tracking has only begun again: the copy left by the process before stands until it is sure the bus is not on the last leg.
        if by <= 0, session.systemAlertCarried, !beforeLastLeg(session), let at = session.systemAlertAt {
            silentTimer(session, at: at)
            return
        }
        session.systemAlertCarried = false
        guard by > 0 else {
            if session.systemAlertAt != nil {
                disarmSilentAlert(session)
                _ = persist(session)
            }
            return
        }
        silentTimer(session, at: by)
        let due = max(by, rideNow()) + Self.systemAlertDelayMs
        // Moved in steps, not at every fix; never left to come earlier than the timer.
        if let at = session.systemAlertAt, at >= due - Self.systemAlertDelayMs / 2, at <= due + Self.systemAlertDelayMs { return }
        session.systemAlertAt = due
        _ = persist(session) // a process that ends must leave word of the copy it left
        let revision = session.revision
        notificationSettings { settings in
            guard self.ride === session, session.active, session.systemAlertAt == due else { return }
            guard session.revision == revision, session.submission == "none", self.notificationsAllowed(settings), due > rideNow() else {
                self.disarmSystemAlert(session) // there is no such copy
                return
            }
            let text = RideReminderPolicy.alertText(.qualified, proximity: false, chinese: session.zh,
                                                    destination: session.status["destinationName"] as? String ?? "")
            let content = self.alertContent(session, text, settings)
            for (id, after) in zip(session.notificationIds, [0] + RideReminderPolicy.alertRepeatsMs) {
                self.notifications.add(UNNotificationRequest(
                    identifier: id, content: content,
                    trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(1, (due + after - rideNow()) / 1000), repeats: false)))
            }
        }
    }

    private func beforeLastLeg(_ session: RideSession) -> Bool {
        guard session.status["confidence"] as? String == "high" else { return false }
        let served = RideReminderPolicy.served(
            lastPassed: RideLiveActivityContent.stopNumber(session.status["lastPassedOccurrence"]),
            next: RideLiveActivityContent.stopNumber(session.status["nextOccurrence"]),
            remaining: RideLiveActivityContent.stopNumber(session.status["remainingStops"]),
            destination: RideLiveActivityContent.stopNumber(session.status["destinationOccurrence"]), passBy: session.passBy)
        return served.remaining.map { $0 > 1 } ?? false
    }

    private func silentTimer(_ session: RideSession, at: Double) {
        session.silentTimer = Timer.scheduledTimer(withTimeInterval: max(0, at - rideNow()) / 1000 + 0.25, repeats: false) { [weak self] _ in
            self?.alertInSilence(session)
        }
    }

    private func disarmSilentAlert(_ session: RideSession) {
        session.silentTimer?.invalidate()
        session.silentTimer = nil
        disarmSystemAlert(session)
    }

    private func disarmSystemAlert(_ session: RideSession) {
        session.systemAlertAt = nil
        session.systemAlertCarried = false
        notifications.removePendingNotificationRequests(withIdentifiers: session.notificationIds)
    }

    private func alertInSilence(_ session: RideSession) {
        checkExpiry()
        guard ride === session, session.active, let matcher = session.matcher, session.submission == "none", !systemAlerted(session) else { return }
        let now = rideNow()
        let result = ride_matcher_silent(matcher, now)
        guard result.alert > 0 else { armSilentAlert(session); return }
        session.alertFix = (now, result)
        alert(session)
    }

    /**
     Whether the time of the system's copy has passed (the app slept, or was ended). Then the ride's one alert has gone out and the ride
     ends, unless the system still holds the copy (it is late, or the clock was moved): then the app sends the alert itself. Nothing else
     may alert or resume meanwhile.
     */
    private func systemAlerted(_ session: RideSession) -> Bool {
        if session.checkingSystemAlert { return true }
        guard let at = session.systemAlertAt, at <= rideNow() else { return false }
        session.checkingSystemAlert = true
        let id = session.notificationId
        notifications.getPendingNotificationRequests { requests in
            let held = requests.contains { $0.identifier == id }
            DispatchQueue.main.async {
                session.checkingSystemAlert = false
                guard self.ride === session, session.active, session.systemAlertAt == at else { return }
                if held { // `alert` takes it back once it sends its own
                    session.alertFix = (rideNow(), RideMatchResult(
                        state: Int32(RIDE_APPROACHING.rawValue), reason: Int32(RIDE_VALID.rawValue), alert: Int32(RIDE_QUALIFIED.rawValue),
                        last_passed: -1, next: -1, remaining: -1, high_confidence: false, distance: -1, estimated_seconds: -1))
                    self.alert(session)
                    return
                }
                session.status["alert"] = "qualified"
                session.silentTimer?.invalidate()
                session.silentTimer = nil
                session.systemAlertAt = nil
                // Its repeats are the system's too.
                let seen = session.alertSeen || !self.mayRepeat
                if !seen { self.followRepeats(session, from: at) }
                self.terminal(session, "alerted", nil, "submitted", final: RideLiveActivityContent.alerted(
                    destination: session.status["destinationName"] as? String ?? "", qualified: true, locationOnly: false))
                if seen { self.endRepeats() }
            }
        }
        return true
    }

    private func alertContent(_ session: RideSession, _ text: RideReminderPolicy.Text, _ settings: UNNotificationSettings) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = text.title
        content.body = text.body
        content.subtitle = session.status["routeName"] as? String ?? ""
        content.sound = rideAlertSound
        content.categoryIdentifier = rideAlertCategory
        content.threadIdentifier = session.notificationId
        if settings.timeSensitiveSetting == .enabled { content.interruptionLevel = .timeSensitive }
        return content
    }

    /// Gives the system the alert's repeats, which come even if the app is suspended by then, and follows them.
    private func startRepeats(_ session: RideSession, _ text: RideReminderPolicy.Text, _ settings: UNNotificationSettings) {
        let content = alertContent(session, text, settings)
        for (id, after) in zip(session.notificationIds.dropFirst(), RideReminderPolicy.alertRepeatsMs) {
            notifications.add(UNNotificationRequest(identifier: id, content: content, trigger:
                UNTimeIntervalNotificationTrigger(timeInterval: after / 1000, repeats: false)))
        }
        followRepeats(session, from: rideNow())
    }

    /**
     While the alert (first given at `from`) may come again, the app goes on following the location, which also keeps it running: the repeats
     are taken back once the rider has seen the alert (a touch on it or in the app, the phone unlocked, the app opened) or the bus has
     passed the stop. Each repeat takes the place of the one before in Notification Center.
     */
    private func followRepeats(_ session: RideSession, from: Double, past: Bool = false) {
        repeats?.timers.forEach { $0.invalidate() }
        let follow = Repeats(session)
        repeats = follow
        let ids = past ? session.pastIds : session.notificationIds
        if !past { watchPast(follow, from: from) }
        for (index, after) in RideReminderPolicy.alertRepeatsMs.enumerated() {
            // A moment later, so that the system has shown it.
            let wait = max(0, from + after - rideNow()) / 1000 + 1
            follow.timers.append(Timer.scheduledTimer(withTimeInterval: wait, repeats: false) { [weak self] _ in
                // Not once it has ended: the one alert shown stays, as no other takes its place.
                guard let self, self.repeats === follow, follow.sounding else { return }
                self.notifications.removeDeliveredNotifications(withIdentifiers: Array(ids[...index]))
                if index == RideReminderPolicy.alertRepeatsMs.count - 1 { self.endSounds(follow) }
            })
        }
        LocationService.shared.registerClient(
            id: Self.repeatsClientId,
            requirement: LocationClientRequirement(
                desiredAccuracy: kCLLocationAccuracyBest,
                distanceFilter: kCLDistanceFilterNone,
                allowsBackground: true,
                wantsHeading: false
            ),
            onFix: { [weak self] fixes in
                guard let self else { return }
                for fix in fixes where self.repeats === follow { self.follow(follow, fix, past: past) }
            }
        )
    }

    private func follow(_ follow: Repeats, _ fix: CLLocation, past: Bool) {
        if !past, follow.sounding, let stop = follow.destination, fix.horizontalAccuracy >= 0,
           fix.horizontalAccuracy <= RideReminderPolicy.passedAccuracyM {
            let away = fix.distance(from: stop)
            if RideReminderPolicy.passedStop(nearestM: follow.nearest, awayM: away) { endSounds(follow) }
            follow.nearest = min(follow.nearest, away)
        }
        guard repeats === follow, let watcher = follow.past else { return }
        let left = follow.pastUntil - rideNow()
        guard left > 0 else { endWatch(follow); return }
        // No position any more (indoors, underground): off the bus, as far as can be told.
        follow.pastTimer?.fireDate = Date(timeIntervalSinceNow: min(left, RideReminderPolicy.pastQuietMs) / 1000)
        let speed = fix.speedAccuracy >= 0 && fix.speedAccuracy <= 3 ? fix.speed : .nan
        let next = Int(ride_passed_fix(watcher, fix.coordinate.longitude, fix.coordinate.latitude, fix.horizontalAccuracy,
                                       fix.timestamp.timeIntervalSince1970 * 1000, speed))
        if next == Int(RIDE_OFF) { endWatch(follow) }
        if next >= 0 { carriedPast(follow, next: next, at: fix) }
    }

    /**
     A rider who does not answer the alert may sleep on past the stop. Until they answer it, get off (as far as positions tell) or
     `pastWatchMs` is over, the app follows the bus; once it is past the stop for sure, a second alert says so.
     */
    private func watchPast(_ follow: Repeats, from: Double) {
        guard let (stops, destination) = follow.session.way else { return }
        let points = stops.flatMap { stop in ["lon", "lat"].map { (stop[$0] as? NSNumber)?.doubleValue ?? .nan } }
        follow.past = ride_passed_create(points, Int32(stops.count), Int32(destination))
        follow.stops = stops
        follow.pastUntil = from + RideReminderPolicy.pastWatchMs
        let wait = max(0, follow.pastUntil - rideNow()) / 1000
        follow.pastTimer = Timer.scheduledTimer(withTimeInterval: wait, repeats: false) { [weak self, weak follow] _ in
            if let follow { self?.endWatch(follow) }
        }
    }

    private func carriedPast(_ follow: Repeats, next: Int, at fix: CLLocation) {
        let session = follow.session
        let stop = follow.stops.dropFirst(next).first { $0["name"] is String }
        let left = stop != nil
        var name: String?
        if let stop, let lat = (stop["lat"] as? NSNumber)?.doubleValue, let lon = (stop["lon"] as? NSNumber)?.doubleValue,
           RideReminderPolicy.namesNext(aheadM: fix.distance(from: CLLocation(latitude: lat, longitude: lon))) {
            name = stop["name"] as? String
        }
        follow.endPast()
        follow.telling = true
        notificationSettings { settings in
            // The rider may have answered meanwhile.
            guard self.repeats === follow, self.ride === session else { return }
            guard self.notificationsAllowed(settings) else { self.endRepeats(); return }
            let text = RideReminderPolicy.pastText(chinese: session.zh, destination: session.status["destinationName"] as? String ?? "",
                                                   next: name, left: left)
            // What said to get off next goes: the alert, its repeats and the final card.
            self.notifications.removePendingNotificationRequests(withIdentifiers: session.notificationIds)
            self.notifications.removeDeliveredNotifications(withIdentifiers: session.notificationIds)
            if let id = UUID(uuidString: session.id) { self.liveActivity.clear(session: id) }
            let content = self.alertContent(session, text, settings)
            for (id, after) in zip(session.pastIds, [0] + RideReminderPolicy.alertRepeatsMs) {
                self.notifications.add(UNNotificationRequest(identifier: id, content: content, trigger: after == 0 ? nil
                    : UNTimeIntervalNotificationTrigger(timeInterval: after / 1000, repeats: false)))
            }
            session.status["carriedPastAtMs"] = rideNow()
            session.status["carriedPastLast"] = !left
            _ = self.persist(session)
            self.plugin?.publish(session.status)
            self.followRepeats(session, from: rideNow(), past: true)
        }
    }

    /// The alert has come for the last time.
    private func endSounds(_ follow: Repeats) {
        guard repeats === follow else { return }
        follow.sounding = false
        notifications.removePendingNotificationRequests(withIdentifiers: Array(follow.session.notificationIds.dropFirst()))
        if follow.past == nil, !follow.telling { endRepeats() }
    }

    private func endWatch(_ follow: Repeats) {
        follow.endPast()
        if repeats === follow, !follow.sounding { endRepeats() }
    }

    private var mayRepeat: Bool {
        RideReminderPolicy.repeats(appOnScreen: UIApplication.shared.applicationState == .active,
                                   sinceTouchMs: touchedAt.map { (ProcessInfo.processInfo.systemUptime - $0) * 1000 })
    }

    /// The alert does not come again. What was shown stays.
    private func endRepeats() {
        repeats?.endPast()
        // The copies may be left from a process that ended; those of a ride still tracked are `armSilentAlert`'s.
        if let session = repeats?.session ?? (ride?.active == false ? ride : nil) {
            notifications.removePendingNotificationRequests(withIdentifiers: Array(session.notificationIds.dropFirst()) + session.pastIds)
        }
        guard let follow = repeats else { return }
        repeats = nil
        follow.timers.forEach { $0.invalidate() }
        LocationService.shared.unregisterClient(id: Self.repeatsClientId)
    }

    private func clearNotifications(_ session: RideSession) {
        let ids = session.notificationIds + session.pastIds
        notifications.removePendingNotificationRequests(withIdentifiers: ids)
        notifications.removeDeliveredNotifications(withIdentifiers: ids)
    }

    /// The rider has seen the alert: it goes, and does not come again.
    private func seen(_ session: RideSession) {
        session.alertSeen = true
        endRepeats()
        // The system's copy may have gone out without the app: its ride still reads as tracked, and its repeats still wait.
        notifications.removePendingNotificationRequests(withIdentifiers: Array(session.notificationIds.dropFirst()) + session.pastIds)
        notifications.removeDeliveredNotifications(withIdentifiers: session.notificationIds + session.pastIds)
    }

    /// The rider touched the app.
    func noteTouch() {
        touchedAt = ProcessInfo.processInfo.systemUptime
        if repeats != nil { endRepeats() }
    }

    private func setSampling(_ accuracy: CLLocationAccuracy, _ distance: CLLocationDistance) {
        LocationService.shared.updateClient(
            id: Self.locationClientId,
            requirement: LocationClientRequirement(
                desiredAccuracy: accuracy,
                distanceFilter: distance,
                allowsBackground: true,
                wantsHeading: false
            )
        )
    }

    private func alert(_ session: RideSession) {
        guard RideReminderPolicy.mayCheckAlert(checking: session.checkingAlert, submission: session.submission) else { return }
        session.checkingAlert = true
        let revision = session.revision
        notificationSettings { settings in
            self.checkExpiry()
            guard self.ride === session, session.active, session.revision == revision else { return }
            session.checkingAlert = false
            guard let latest = session.alertFix,
                  let kind = RideReminderPolicy.alertKind(alert: Int(latest.result.alert), fixAtMs: latest.time, now: rideNow()) else {
                self.armSilentAlert(session)
                return
            }
            let next = kind == .next
            guard self.notificationsAllowed(settings) else { self.terminal(session, "failed", "permission-notification"); return }
            self.disarmSilentAlert(session)
            self.clearReady(session)
            session.status["notificationSubmission"] = "pending"
            guard self.persist(session) else { self.terminal(session, "failed", "notification-failed", "failed"); return }
            let destination = session.status["destinationName"] as? String ?? ""
            let proximity = session.status["mode"] as? String == "proximity"
            let text = RideReminderPolicy.alertText(kind, proximity: proximity, chinese: session.zh, destination: destination)
            let (title, body) = (text.title, text.body)
            let final = RideLiveActivityContent.alerted(destination: destination, qualified: !next, locationOnly: proximity)
            session.status["alert"] = next ? "next" : "qualified"
            let values = RideReminderPolicy.alertValues(
                RideReminderPolicy.Match(latest.result),
                destination: RideLiveActivityContent.stopNumber(session.status["destinationOccurrence"]), passBy: session.passBy)
            for (key, value) in values { session.status[key] = value }
            // One alert: the Live Activity alerts when it can (the app is in the background and the rider kept the activity);
            // otherwise, or when the debug variant asks for it, a Time Sensitive notification does.
            let viaActivity = RideReminderPolicy.alertViaLiveActivity(alertVia: session.config["alertVia"] as? String,
                                                                      appActive: UIApplication.shared.applicationState == .active)
            if self.mayRepeat { self.startRepeats(session, text, settings) }
            session.trace?.write(["k": "alert", "at": rideNow(), "fixAt": latest.time, "kind": next ? "next" : "qualified",
                                  "via": viaActivity ? "activity" : "notification",
                                  "timeSensitive": settings.timeSensitiveSetting == .enabled])
            guard viaActivity, let id = UUID(uuidString: session.id) else {
                self.notify(session, revision: revision, title: title, body: body, settings: settings, final: final)
                return
            }
            self.liveActivity.alert(session: id, state: final, title: title, body: body) { delivered in
                guard self.ride === session, session.active, session.revision == revision else { return }
                guard delivered else {
                    session.trace?.write(["k": "alert", "at": rideNow(), "via": "notification", "activityFailed": true])
                    self.notify(session, revision: revision, title: title, body: body, settings: settings, final: final)
                    return
                }
                // The system presents the alert; tracking keeps the app running a few seconds longer so it isn't ended under the alert.
                DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
                    guard self.ride === session, session.active, session.revision == revision else { return }
                    self.terminal(session, "alerted", nil, "submitted", final: final)
                }
            }
        }
    }

    /// The alert as a notification: the fallback when the Live Activity can't alert, and the only alert in the foreground.
    private func notify(_ session: RideSession, revision: Int, title: String, body: String, settings: UNNotificationSettings,
                        final: RideLiveActivityContent) {
        LocationService.shared.unregisterClient(id: Self.locationClientId)
        let content = alertContent(session, .init(title: title, body: body), settings)
        let request = UNNotificationRequest(identifier: session.notificationId, content: content, trigger: nil)
        notifications.add(request) { error in
            DispatchQueue.main.async {
                guard self.ride === session, session.active, session.revision == revision else {
                    self.clearNotifications(session)
                    return
                }
                if error == nil { self.terminal(session, "alerted", nil, "submitted", final: final) }
                else { self.terminal(session, "failed", "notification-failed", "failed") }
            }
        }
    }

    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions {
        RideReminderPolicy.session(ofNotification: notification.request.identifier) != nil ? [.banner, .list, .sound] : []
    }

    func didReceive(response: UNNotificationResponse) {
        let notification = response.notification.request.identifier
        if notification == LeaveNotice.id {
            DispatchQueue.main.async { self.plugin?.notifyListeners("leaveOpened", data: [:]) }
            return
        }
        guard let id = RideReminderPolicy.session(ofNotification: notification) else { return }
        let tapped = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        DispatchQueue.main.async {
            // "Get ready" is not the alert, which is still to come.
            if let ride = self.ride, ride.id == id, notification != RideReminderPolicy.readyId(session: id) { self.seen(ride) }
            if tapped { self.openReminder(id) }
        }
    }

    func openLiveActivityURL(_ url: URL) -> Bool {
        guard url.scheme == RideLiveActivityLink.scheme else { return false }
        if let session = RideLiveActivityLink.session(from: url) { openReminder(session.uuidString) }
        return true
    }

    private func openReminder(_ id: String) {
        guard let current = ride?.id, let requested = UUID(uuidString: id),
              UUID(uuidString: current) == requested else { return }
        endRepeats()
        opened = current
        plugin?.notifyListeners("sessionOpened", data: ["sessionId": current])
    }
}

extension RideReminderPolicy.Match {
    init(_ r: RideMatchResult) {
        self.init(state: Int(r.state), reason: Int(r.reason), alert: Int(r.alert), highConfidence: r.high_confidence,
                  lastPassed: Int(r.last_passed), next: Int(r.next), remaining: Int(r.remaining), distance: r.distance,
                  estimatedSeconds: r.estimated_seconds)
    }
}

// Registered by the app's bridge view controller (NativeMap/MainViewController.swift).
@objc(RideReminderPlugin)
public final class RideReminderPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RideReminderPlugin"
    public let jsName = "RideReminder"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getCapabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getRouteSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getOpenedSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateDestination", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearEnded", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLeaveNotice", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearLeaveNotice", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareTraces", returnType: CAPPluginReturnPromise)
    ]

    public override func load() {
        RideReminderRuntime.shared.plugin = self
        run { LeaveNotice.clear() } // a new page has no trip
    }
    func publish(_ status: JSObject) {
        if UIApplication.shared.applicationState == .active { notifyListeners("statusChanged", data: status) }
    }

    @objc func getCapabilities(_ call: CAPPluginCall) {
        call.resolve(["version": 1, "backgroundTracking": true, "stopSequence": true, "roadGaps": true, "proximity": true,
                      "repeatedAlert": true, "getReady": true, "carriedPast": true])
    }
    @objc func getStatus(_ call: CAPPluginCall) { run { call.resolve(RideReminderRuntime.shared.status() ?? [:]) } }
    @objc func getRouteSnapshot(_ call: CAPPluginCall) { run { call.resolve(RideReminderRuntime.shared.route(for: call.getString("sessionId")) ?? [:]) } }
    @objc func getOpenedSession(_ call: CAPPluginCall) { run { call.resolve(RideReminderRuntime.shared.consumeOpened() ?? [:]) } }
    @objc func start(_ call: CAPPluginCall) { run { RideReminderRuntime.shared.start(call) } }
    @objc func stop(_ call: CAPPluginCall) { run { RideReminderRuntime.shared.stop(call) } }
    @objc func clearEnded(_ call: CAPPluginCall) { run { RideReminderRuntime.shared.clearEnded(call) } }
    @objc func setLeaveNotice(_ call: CAPPluginCall) { run { LeaveNotice.set(call) } }
    @objc func clearLeaveNotice(_ call: CAPPluginCall) { run { LeaveNotice.clear(); call.resolve() } }
    @objc func updateDestination(_ call: CAPPluginCall) { run { RideReminderRuntime.shared.change(call) } }

    @objc func openSettings(_ call: CAPPluginCall) {
        run {
            let uri: String
            if #available(iOS 16.0, *), call.getString("reason") == "permission-notification" {
                uri = UIApplication.openNotificationSettingsURLString
            } else { uri = UIApplication.openSettingsURLString }
            guard let url = URL(string: uri) else { call.reject("settings-unavailable"); return }
            UIApplication.shared.open(url) { opened in
                if opened { call.resolve() } else { call.reject("settings-unavailable") }
            }
        }
    }

    /// The kept ride traces, newest first, in the system share sheet (AirDrop them to a Mac for `scripts/ride-trace.mjs`).
    @objc func shareTraces(_ call: CAPPluginCall) {
        run {
            let files = RideTrace.files()
            guard !files.isEmpty else { call.resolve(["count": 0]); return }
            guard let presenter = self.bridge?.viewController else { call.reject("share-unavailable"); return }
            let sheet = UIActivityViewController(activityItems: files, applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY,
                                                                     width: 0, height: 0)
            presenter.present(sheet, animated: true)
            call.resolve(["count": files.count])
        }
    }

    private func run(_ action: @escaping () -> Void) { DispatchQueue.main.async(execute: action) }
}

/**
 A ride's trace for field tests, kept on the device only when the rider turned it on (Developer options, debug builds): one JSON object per
 line, `start` (the route snapshot, destination, boarding), every `fix` with what the matcher made of it, `sampling` changes,
 `destination` changes, the `alert` decision and the `end`. The last `keep` rides are kept. No raw position is kept otherwise.
 */
final class RideTrace {
    static let keep = 10
    private let handle: FileHandle

    private static var folder: URL? {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("RideTraces", isDirectory: true)
    }

    /// The trace for a session: a resumed ride appends to the file it began.
    init?(session id: String) {
        guard let folder = Self.folder else { return nil }
        let fm = FileManager.default
        let url = folder.appendingPathComponent("ride-\(id).jsonl")
        do {
            try fm.createDirectory(at: folder, withIntermediateDirectories: true)
            if !fm.fileExists(atPath: url.path) { fm.createFile(atPath: url.path, contents: nil) }
            handle = try FileHandle(forWritingTo: url)
            try handle.seekToEnd()
        } catch { return nil }
        for old in Self.files().dropFirst(Self.keep) { try? fm.removeItem(at: old) }
    }

    deinit { try? handle.close() }

    func write(_ line: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(line), var data = try? JSONSerialization.data(withJSONObject: line) else { return }
        data.append(0x0A)
        try? handle.write(contentsOf: data) // a failed write (a full disk) loses the line, never the ride
    }

    func fix(time: Double, now: Double, fix: CLLocation, speed: Double, course: Double, result r: RideMatchResult, background: Bool) {
        write([
            "k": "fix", "t": time, "now": now, "lon": fix.coordinate.longitude, "lat": fix.coordinate.latitude,
            "acc": fix.horizontalAccuracy, "spd": speed.isFinite ? speed as Any : NSNull(), "crs": course.isFinite ? course as Any : NSNull(),
            "bg": background,
            "r": [Int(r.state), Int(r.reason), Int(r.alert), Int(r.last_passed), Int(r.next), Int(r.remaining),
                  r.high_confidence ? 1 : 0, r.distance, r.estimated_seconds] as [Any],
        ])
    }

    /// The kept traces, newest first.
    static func files() -> [URL] {
        guard let folder,
              let urls = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])
        else { return [] }
        func modified(_ url: URL) -> Date {
            (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        }
        return urls.filter { $0.pathExtension == "jsonl" }.sorted { modified($0) > modified($1) }
    }
}
