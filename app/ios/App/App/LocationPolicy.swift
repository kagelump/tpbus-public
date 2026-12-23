// The decisions LocationService makes, as pure functions: what the shared CLLocationManager is asked for given every
// client's requirement, which cached fix is fresh enough to hand out, which fix answers a one-shot request, and how a CLHeading
// becomes degrees. LocationService applies them; tests/native/LocationPolicyTests.swift tests them without a device.
//
// iOS has no counterpart to Android's GPS-versus-network choice (LocationService.supersededByGps in LocationService.kt): Core
// Location delivers one fused stream, so there is nothing to choose between.
import CoreLocation
import Foundation

struct LocationClientRequirement: Equatable {
  var desiredAccuracy: CLLocationAccuracy
  var distanceFilter: CLLocationDistance
  var allowsBackground: Bool
  var wantsHeading: Bool

  static let foreground = LocationClientRequirement(
    desiredAccuracy: kCLLocationAccuracyBest,
    distanceFilter: kCLDistanceFilterNone,
    allowsBackground: false,
    wantsHeading: false
  )

  static let rendererDot = LocationClientRequirement(
    desiredAccuracy: kCLLocationAccuracyBest,
    distanceFilter: 3,
    allowsBackground: false,
    wantsHeading: true
  )
}

enum LocationPolicy {
  /** A cached fix this old or newer is handed to a new client, or answers a low-accuracy one-shot request, at once. */
  static let replayMaxAge: TimeInterval = 60
  /** When a one-shot request times out, a cached fix this old or newer still answers it. */
  static let timeoutFallbackMaxAge: TimeInterval = 120
  /** A high-accuracy one-shot request waits for a fix at least this accurate (metres), until its timeout. */
  static let highAccuracyMetres: CLLocationAccuracy = 65
  static let minimumTimeout: TimeInterval = 0.5
  /**
   With Precise Location off, Core Location gives an area of a kilometre or more and works out a new one only about four times an hour. One
   this old or newer answers a one-shot request at once, as on Android (LocationService.kt).
   */
  static let approximateKnownMaxAge: TimeInterval = 600
  /** With no newer approximate fix by the timeout, one this old still says which part of town: LAST_FIX_MAX_MS in core/user-fix.ts. */
  static let approximateFallbackMaxAge: TimeInterval = 1800
  /** An approximate one-shot ends this much before the page's own timer, so the page hears its answer. */
  static let approximateHeadStart: TimeInterval = 1
  /** The rider dot is drawn live (blue, with its cone) while its fix is younger than this, then grey: `youDotStaleMs` in core/freshness.ts. */
  static let liveDotMaxAge: TimeInterval = 30

  /** What the manager should be doing. `updates` is nil when nobody wants fixes, so location updates stop. */
  struct Plan: Equatable {
    struct Updates: Equatable {
      var desiredAccuracy: CLLocationAccuracy
      var distanceFilter: CLLocationDistance
    }
    var updates: Updates?
    var background: Bool
    var heading: Bool
  }

  /**
   The most demanding of the clients' requirements: the finest accuracy, the smallest distance filter (none beats any number), the
   background mode if any client allows it, the compass if any client wants it and the device has one. An outstanding high-accuracy
   one-shot request asks for the best accuracy with no filter.
   */
  static func plan(clients: [LocationClientRequirement], oneShotHighAccuracy: [Bool], headingAvailable: Bool) -> Plan {
    var updates: Plan.Updates?
    if !clients.isEmpty || !oneShotHighAccuracy.isEmpty {
      var accuracy: CLLocationAccuracy = kCLLocationAccuracyHundredMeters
      var distance: CLLocationDistance = 1000
      for c in clients {
        accuracy = min(accuracy, c.desiredAccuracy)
        if c.distanceFilter == kCLDistanceFilterNone {
          distance = kCLDistanceFilterNone
        } else if distance != kCLDistanceFilterNone {
          distance = min(distance, c.distanceFilter)
        }
      }
      if oneShotHighAccuracy.contains(true) {
        accuracy = kCLLocationAccuracyBest
        distance = kCLDistanceFilterNone
      }
      updates = Plan.Updates(desiredAccuracy: accuracy, distanceFilter: distance)
    }
    return Plan(
      updates: updates,
      background: clients.contains { $0.allowsBackground },
      heading: headingAvailable && clients.contains { $0.wantsHeading }
    )
  }

  /** A fix taken at `timestamp` is no older than `maxAge` at `now`. A timestamp ahead of the clock counts as fresh. */
  static func fresh(_ timestamp: Date, now: Date, maxAge: TimeInterval) -> Bool {
    now.timeIntervalSince(timestamp) <= maxAge
  }

  /** Seconds the rider dot is still live for a fix taken at `timestamp`; 0 once it is old, or with no fix. Never over the limit. */
  static func liveDotRemaining(_ timestamp: Date?, now: Date) -> TimeInterval {
    guard let timestamp else { return 0 }
    return min(liveDotMaxAge, max(0, liveDotMaxAge - now.timeIntervalSince(timestamp)))
  }

  /**
   Whether a fix answers a one-shot request now. A high-accuracy request needs a valid accuracy of 65 m or better, unless only an
   approximate location is allowed: then any valid fix is the best there will be.
   */
  static func answers(highAccuracy: Bool, horizontalAccuracy: CLLocationAccuracy, approximate: Bool = false) -> Bool {
    !highAccuracy || (horizontalAccuracy >= 0 && (approximate || horizontalAccuracy <= highAccuracyMetres))
  }

  /** How old a known fix may be to answer a one-shot request at once; nil when a precise, high-accuracy one waits for a new fix. */
  static func knownFixMaxAge(highAccuracy: Bool, approximate: Bool) -> TimeInterval? {
    if approximate { return approximateKnownMaxAge }
    return highAccuracy ? nil : replayMaxAge
  }

  /** How old a known fix may be to answer a one-shot request that timed out. */
  static func fallbackMaxAge(approximate: Bool) -> TimeInterval { approximate ? approximateFallbackMaxAge : timeoutFallbackMaxAge }

  /** What the page gets when no fix came and Precise Location is off. A page that does not know the code reads the text as a timeout. */
  static let approximateCode = "APPROXIMATE"
  static let approximateMessage = "Location timed out"

  /**
   Whether "no" means the whole phone's Location Services switch rather than this app: Core Location reports both as a refusal
   (`.denied`), and the fix is in different places in Settings.
   */
  static func isOff(authorized: Bool, servicesEnabled: Bool) -> Bool { !authorized && !servicesEnabled }

  /** What the page gets when location is off for the whole phone. The page also reads this text, so one without the code still says "off". */
  static let offCode = "LOCATION_OFF"
  static let offMessage = "Location services are not enabled"

  /** The one-shot timeout in seconds for the plugin's millisecond option, never under half a second. */
  static func timeoutSeconds(_ timeoutMs: Double, approximate: Bool = false) -> TimeInterval {
    max(minimumTimeout, timeoutMs / 1000.0 - (approximate ? approximateHeadStart : 0))
  }

  /** Degrees in [0, 360): true north when Core Location has it, else magnetic. Nil when neither is valid. */
  static func headingDegrees(trueHeading: CLLocationDirection, magneticHeading: CLLocationDirection) -> Double? {
    let raw = trueHeading >= 0 ? trueHeading : magneticHeading
    guard raw >= 0, raw.isFinite else { return nil }
    return raw.truncatingRemainder(dividingBy: 360)
  }
}
