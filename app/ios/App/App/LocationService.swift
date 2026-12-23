// Authoritative process-scoped iOS LocationService (Renderer Contract §5).
// Owns the single CLLocationManager for physical GPS fixes and compass heading across all consumers
// (RideReminderRuntime background tracking, foreground web UI via TPBusLocation plugin, and direct
// native-to-native delivery to NativeRendererController). Completely independent of renderer lifecycle. Its decisions are pure
// functions in LocationPolicy.swift, tested by tests/native/LocationPolicyTests.swift.
import Capacitor
import CoreLocation
import Foundation

final class LocationService: NSObject, CLLocationManagerDelegate {
  static let shared = LocationService()

  private let manager = CLLocationManager()
  private struct Client {
    var requirement: LocationClientRequirement
    var onFix: (([CLLocation]) -> Void)?
    var onHeading: ((Double) -> Void)?
    var onAuthorization: ((CLAuthorizationStatus, CLAccuracyAuthorization) -> Void)?
    var onError: ((Error) -> Void)?
  }

  private var clients: [String: Client] = [:]
  private var oneShotWaiters: [(id: UUID, highAccuracy: Bool, completion: (Result<CLLocation, Error>) -> Void)] = []
  private var authWaiters: [(CLAuthorizationStatus) -> Void] = []
  private var updatingLocation = false
  private var updatingHeading = false

  private(set) var latestLocation: CLLocation?
  /** `isApproximate` when it was last looked at. */
  private var wasApproximate = false
  private(set) var latestHeadingDeg: Double?

  var authorizationStatus: CLAuthorizationStatus { manager.authorizationStatus }
  var accuracyAuthorization: CLAccuracyAuthorization { manager.accuracyAuthorization }
  /** Precise Location is off for this app: fixes are an area, not a place. */
  var isApproximate: Bool { isAuthorized && manager.accuracyAuthorization == .reducedAccuracy }
  var isLocationServicesEnabled: Bool { CLLocationManager.locationServicesEnabled() }

  var isAuthorized: Bool { manager.authorizationStatus == .authorizedWhenInUse || manager.authorizationStatus == .authorizedAlways }

  /**
   Whether location is unavailable because Location Services is off for the whole phone (LocationPolicy.isOff). Asked only when this app is
   not authorized, and off the main queue: `locationServicesEnabled()` can block. `completion` runs on the main queue, at once when
   authorized.
   */
  func checkServicesOff(completion: @escaping (Bool) -> Void) {
    if isAuthorized { return completion(false) }
    DispatchQueue.global(qos: .userInitiated).async {
      let enabled = CLLocationManager.locationServicesEnabled()
      DispatchQueue.main.async { completion(LocationPolicy.isOff(authorized: self.isAuthorized, servicesEnabled: enabled)) }
    }
  }

  private override init() {
    super.init()
    manager.delegate = self
    manager.activityType = .automotiveNavigation
    manager.showsBackgroundLocationIndicator = true
    manager.pausesLocationUpdatesAutomatically = false
    manager.headingFilter = 2
  }

  // MARK: - Client Lease API (must be called on main queue)

  func registerClient(
    id: String,
    requirement: LocationClientRequirement,
    onFix: (([CLLocation]) -> Void)? = nil,
    onHeading: ((Double) -> Void)? = nil,
    onAuthorization: ((CLAuthorizationStatus, CLAccuracyAuthorization) -> Void)? = nil,
    onError: ((Error) -> Void)? = nil
  ) {
    clients[id] = Client(
      requirement: requirement,
      onFix: onFix,
      onHeading: onHeading,
      onAuthorization: onAuthorization,
      onError: onError
    )
    reconcile()
    if let loc = latestLocation, LocationPolicy.fresh(loc.timestamp, now: Date(), maxAge: LocationPolicy.replayMaxAge) {
      onFix?([loc])
    }
    if requirement.wantsHeading, let h = latestHeadingDeg {
      onHeading?(h)
    }
  }

  func updateClient(id: String, requirement: LocationClientRequirement) {
    guard clients[id] != nil else { return }
    clients[id]?.requirement = requirement
    reconcile()
  }

  func unregisterClient(id: String) {
    clients.removeValue(forKey: id)
    reconcile()
  }

  func requestWhenInUseAuthorization(completion: @escaping (CLAuthorizationStatus) -> Void) {
    let status = manager.authorizationStatus
    if status != .notDetermined {
      completion(status)
      return
    }
    authWaiters.append(completion)
    manager.requestWhenInUseAuthorization()
  }

  func requestCurrentFix(highAccuracy: Bool, timeoutMs: Double, completion: @escaping (Result<CLLocation, Error>) -> Void) {
    guard isAuthorized else {
      completion(.failure(CLError(.denied)))
      return
    }
    let approximate = isApproximate
    if let maxAge = LocationPolicy.knownFixMaxAge(highAccuracy: highAccuracy, approximate: approximate), let loc = knownLocation(),
      LocationPolicy.fresh(loc.timestamp, now: Date(), maxAge: maxAge)
    {
      completion(.success(loc))
      return
    }
    let id = UUID()
    oneShotWaiters.append((id: id, highAccuracy: highAccuracy, completion: completion))
    reconcile()
    DispatchQueue.main.asyncAfter(deadline: .now() + LocationPolicy.timeoutSeconds(timeoutMs, approximate: approximate)) { [weak self] in
      guard let self, let idx = self.oneShotWaiters.firstIndex(where: { $0.id == id }) else { return }
      let waiter = self.oneShotWaiters.remove(at: idx)
      self.reconcile()
      if let fallback = self.knownLocation(),
        LocationPolicy.fresh(fallback.timestamp, now: Date(), maxAge: LocationPolicy.fallbackMaxAge(approximate: self.isApproximate))
      {
        waiter.completion(.success(fallback))
      } else {
        waiter.completion(.failure(CLError(.locationUnknown)))
      }
    }
  }

  /**
   The newest fix there is. When only an approximate one is allowed, Core Location's own last fix counts too: the next may be a quarter of
   an hour away.
   */
  private func knownLocation() -> CLLocation? {
    guard isApproximate, let last = manager.location else { return latestLocation }
    guard let latestLocation, latestLocation.timestamp > last.timestamp else { return last }
    return latestLocation
  }

  // MARK: - Requirement Reconciliation

  private func reconcile() {
    let plan = LocationPolicy.plan(
      clients: clients.values.map(\.requirement),
      oneShotHighAccuracy: oneShotWaiters.map(\.highAccuracy),
      headingAvailable: CLLocationManager.headingAvailable()
    )

    if manager.allowsBackgroundLocationUpdates != plan.background {
      manager.allowsBackgroundLocationUpdates = plan.background
    }

    if let updates = plan.updates {
      if manager.desiredAccuracy != updates.desiredAccuracy { manager.desiredAccuracy = updates.desiredAccuracy }
      if manager.distanceFilter != updates.distanceFilter { manager.distanceFilter = updates.distanceFilter }
      if !updatingLocation {
        updatingLocation = true
        manager.startUpdatingLocation()
      }
    } else if updatingLocation {
      updatingLocation = false
      manager.stopUpdatingLocation()
    }

    if plan.heading {
      if !updatingHeading {
        updatingHeading = true
        manager.startUpdatingHeading()
      }
    } else if updatingHeading {
      updatingHeading = false
      manager.stopUpdatingHeading()
    }
  }

  // MARK: - CLLocationManagerDelegate

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    let status = manager.authorizationStatus
    let accuracy = manager.accuracyAuthorization
    if isApproximate != wasApproximate {
      wasApproximate = isApproximate
      latestLocation = nil // a precise place must not outlive the permission, nor an area stand in for one
    }
    if status != .notDetermined && !authWaiters.isEmpty {
      let waiters = authWaiters
      authWaiters.removeAll()
      for w in waiters { w(status) }
    }
    for c in clients.values { c.onAuthorization?(status, accuracy) }
    reconcile()
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard let newest = locations.last else { return }
    latestLocation = newest
    if !oneShotWaiters.isEmpty {
      let accurate = LocationPolicy.answers(
        highAccuracy: true, horizontalAccuracy: newest.horizontalAccuracy, approximate: isApproximate)
      let remaining = oneShotWaiters.filter { $0.highAccuracy && !accurate }
      let resolved = oneShotWaiters.filter { !$0.highAccuracy || accurate }
      oneShotWaiters = remaining
      for w in resolved { w.completion(.success(newest)) }
      reconcile()
    }
    for c in clients.values { c.onFix?(locations) }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateHeading newHeading: CLHeading) {
    guard let deg = LocationPolicy.headingDegrees(trueHeading: newHeading.trueHeading, magneticHeading: newHeading.magneticHeading)
    else { return }
    latestHeadingDeg = deg
    for c in clients.values where c.requirement.wantsHeading { c.onHeading?(deg) }
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    if (error as? CLError)?.code == .denied, !oneShotWaiters.isEmpty {
      let waiters = oneShotWaiters
      oneShotWaiters.removeAll()
      for w in waiters { w.completion(.failure(error)) }
      reconcile()
    }
    for c in clients.values { c.onError?(error) }
  }
}

// MARK: - Capacitor Bridge Plugin for Foreground App Consumers

@objc(LocationServicePlugin)
public final class LocationServicePlugin: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "LocationServicePlugin"
  public let jsName = "TPBusLocation"
  public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "checkPermissions", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "requestPermissions", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getCurrentPosition", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "startWatch", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "stopWatch", returnType: CAPPluginReturnPromise),
  ]

  private static let foregroundClientId = "foreground-web"

  private func permissionString(_ status: CLAuthorizationStatus) -> String {
    switch status {
    case .authorizedAlways, .authorizedWhenInUse: return "granted"
    case .denied, .restricted: return "denied"
    case .notDetermined: return "prompt"
    @unknown default: return "prompt"
    }
  }

  private func serializeFix(_ loc: CLLocation) -> [String: Any] {
    var obj: [String: Any] = [
      "lat": loc.coordinate.latitude,
      "lon": loc.coordinate.longitude,
      "accuracy": loc.horizontalAccuracy >= 0 ? loc.horizontalAccuracy : NSNull(),
      "takenAt": loc.timestamp.timeIntervalSince1970 * 1000,
    ]
    if loc.speed >= 0 { obj["speed"] = loc.speed }
    if loc.course >= 0 { obj["course"] = loc.course }
    if LocationService.shared.isApproximate { obj["approximate"] = true }
    return obj
  }

  /** `location` as ever, plus `off` when it is the whole phone's switch: a page that does not know `off` still reads a refusal. */
  private func resolvePermission(_ call: CAPPluginCall) {
    LocationService.shared.checkServicesOff { off in
      var answer: [String: Any] = ["location": self.permissionString(LocationService.shared.authorizationStatus)]
      if off { answer["off"] = true }
      call.resolve(answer)
    }
  }

  @objc public override func checkPermissions(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      self.resolvePermission(call)
    }
  }

  @objc public override func requestPermissions(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      LocationService.shared.checkServicesOff { off in
        // With Location Services off nobody answers the request: the status stays undecided, and the call would never return.
        if off { return self.resolvePermission(call) }
        LocationService.shared.requestWhenInUseAuthorization { _ in self.resolvePermission(call) }
      }
    }
  }

  @objc func getCurrentPosition(_ call: CAPPluginCall) {
    let high = call.getBool("enableHighAccuracy") ?? true
    let timeout = call.getDouble("timeout") ?? 10_000
    DispatchQueue.main.async {
      LocationService.shared.requestCurrentFix(highAccuracy: high, timeoutMs: timeout) { result in
        switch result {
        case let .success(loc): call.resolve(self.serializeFix(loc))
        case let .failure(err):
          guard (err as? CLError)?.code == .denied else {
            if LocationService.shared.isApproximate {
              return call.reject(LocationPolicy.approximateMessage, LocationPolicy.approximateCode)
            }
            return call.reject(err.localizedDescription, "3")
          }
          LocationService.shared.checkServicesOff { off in
            if off {
              call.reject(LocationPolicy.offMessage, LocationPolicy.offCode)
            } else {
              call.reject(err.localizedDescription, "1")
            }
          }
        }
      }
    }
  }

  @objc func startWatch(_ call: CAPPluginCall) {
    let wantsHeading = call.getBool("heading") ?? true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      var req = LocationClientRequirement.foreground
      req.wantsHeading = wantsHeading
      LocationService.shared.registerClient(
        id: Self.foregroundClientId,
        requirement: req,
        onFix: { [weak self] fixes in
          guard let self, let loc = fixes.last else { return }
          self.notifyListeners("fix", data: self.serializeFix(loc))
        },
        onHeading: { [weak self] deg in
          self?.notifyListeners("heading", data: ["deg": deg])
        },
        onAuthorization: { [weak self] status, _ in
          guard let self else { return }
          self.notifyListeners("permission", data: ["location": self.permissionString(status)])
        },
        onError: { [weak self] err in
          guard (err as? CLError)?.code == .denied else {
            self?.notifyListeners("error", data: ["code": 2, "message": err.localizedDescription])
            return
          }
          LocationService.shared.checkServicesOff { off in
            var data: [String: Any] = ["code": 1, "message": off ? LocationPolicy.offMessage : err.localizedDescription]
            if off { data["off"] = true }
            self?.notifyListeners("error", data: data)
          }
        }
      )
      call.resolve()
    }
  }

  @objc func stopWatch(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      LocationService.shared.unregisterClient(id: Self.foregroundClientId)
      call.resolve()
    }
  }

  deinit {
    DispatchQueue.main.async {
      LocationService.shared.unregisterClient(id: Self.foregroundClientId)
    }
  }
}
