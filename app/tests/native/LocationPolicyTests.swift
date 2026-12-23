import CoreLocation
import Foundation

// Run with swiftc ios/App/App/LocationPolicy.swift tests/native/LocationPolicyTests.swift -o /tmp/location-policy-tests && /tmp/location-policy-tests
@main
struct LocationPolicyTests {
  static func main() {
    let none = kCLDistanceFilterNone
    func client(_ accuracy: CLLocationAccuracy, _ distance: CLLocationDistance, background: Bool = false, heading: Bool = false)
      -> LocationClientRequirement
    {
      LocationClientRequirement(desiredAccuracy: accuracy, distanceFilter: distance, allowsBackground: background, wantsHeading: heading)
    }
    func plan(_ clients: [LocationClientRequirement], oneShots: [Bool] = [], compass: Bool = true) -> LocationPolicy.Plan {
      LocationPolicy.plan(clients: clients, oneShotHighAccuracy: oneShots, headingAvailable: compass)
    }

    // Nobody listening: updates, background and the compass all stop.
    precondition(plan([]) == LocationPolicy.Plan(updates: nil, background: false, heading: false))

    // One client gets what it asked for; a coarse one is capped at 100 m and 1 km.
    precondition(plan([.rendererDot]).updates == .init(desiredAccuracy: kCLLocationAccuracyBest, distanceFilter: 3))
    precondition(plan([.rendererDot]).heading)
    precondition(plan([client(kCLLocationAccuracyKilometer, 5000)]).updates == .init(desiredAccuracy: kCLLocationAccuracyHundredMeters, distanceFilter: 1000))

    // Several clients: the finest accuracy and the smallest filter win, and "no filter" beats any number in either order.
    let ride = client(kCLLocationAccuracyNearestTenMeters, 10, background: true)
    precondition(plan([ride, .rendererDot]).updates == .init(desiredAccuracy: kCLLocationAccuracyBest, distanceFilter: 3))
    precondition(plan([.foreground, .rendererDot]).updates?.distanceFilter == none)
    precondition(plan([.rendererDot, .foreground]).updates?.distanceFilter == none)
    precondition(plan([ride, .rendererDot]).background)
    precondition(!plan([.foreground, .rendererDot]).background)

    // The compass runs only when a client wants it and the device has one.
    precondition(!plan([.foreground]).heading)
    precondition(!plan([.rendererDot], compass: false).heading)

    // A one-shot request alone starts updates; a high-accuracy one asks for the best with no filter, over every client.
    precondition(plan([], oneShots: [false]).updates == .init(desiredAccuracy: kCLLocationAccuracyHundredMeters, distanceFilter: 1000))
    precondition(plan([ride], oneShots: [false, true]).updates == .init(desiredAccuracy: kCLLocationAccuracyBest, distanceFilter: none))
    // A one-shot request never turns on background updates or the compass.
    precondition(plan([], oneShots: [true]) == .init(updates: .init(desiredAccuracy: kCLLocationAccuracyBest, distanceFilter: none), background: false, heading: false))

    // Freshness: up to and including the limit; a fix stamped ahead of the clock counts as fresh.
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    precondition(LocationPolicy.fresh(now.addingTimeInterval(-60), now: now, maxAge: LocationPolicy.replayMaxAge))
    precondition(!LocationPolicy.fresh(now.addingTimeInterval(-60.001), now: now, maxAge: LocationPolicy.replayMaxAge))
    precondition(LocationPolicy.fresh(now.addingTimeInterval(-120), now: now, maxAge: LocationPolicy.timeoutFallbackMaxAge))
    precondition(!LocationPolicy.fresh(now.addingTimeInterval(-121), now: now, maxAge: LocationPolicy.timeoutFallbackMaxAge))
    precondition(LocationPolicy.fresh(now.addingTimeInterval(5), now: now, maxAge: LocationPolicy.replayMaxAge))

    // The rider dot is live for 30 s from when its fix was taken, then old; no fix is not live. A clock behind the fix never waits longer.
    precondition(LocationPolicy.liveDotRemaining(now, now: now) == 30)
    precondition(LocationPolicy.liveDotRemaining(now.addingTimeInterval(-29), now: now) == 1)
    precondition(LocationPolicy.liveDotRemaining(now.addingTimeInterval(-30), now: now) == 0)
    precondition(LocationPolicy.liveDotRemaining(now.addingTimeInterval(-3600), now: now) == 0)
    precondition(LocationPolicy.liveDotRemaining(now.addingTimeInterval(20), now: now) == 30)
    precondition(LocationPolicy.liveDotRemaining(nil, now: now) == 0)

    // Off for the whole phone only when the switch is off; a refusal with it on is this app's own.
    precondition(LocationPolicy.isOff(authorized: false, servicesEnabled: false))
    precondition(!LocationPolicy.isOff(authorized: false, servicesEnabled: true))
    precondition(!LocationPolicy.isOff(authorized: true, servicesEnabled: true))
    precondition(!LocationPolicy.isOff(authorized: true, servicesEnabled: false))

    // A one-shot answer: any fix for a low-accuracy request; 65 m or better, and valid, for a high-accuracy one.
    precondition(LocationPolicy.answers(highAccuracy: false, horizontalAccuracy: 500))
    precondition(LocationPolicy.answers(highAccuracy: false, horizontalAccuracy: -1))
    precondition(LocationPolicy.answers(highAccuracy: true, horizontalAccuracy: 65))
    precondition(LocationPolicy.answers(highAccuracy: true, horizontalAccuracy: 0))
    precondition(!LocationPolicy.answers(highAccuracy: true, horizontalAccuracy: 65.1))
    precondition(!LocationPolicy.answers(highAccuracy: true, horizontalAccuracy: -1)) // Core Location's "invalid"

    // Precise Location off: any valid fix answers, one up to 10 minutes old at once and up to 30 at the timeout, a second before the page's.
    precondition(LocationPolicy.answers(highAccuracy: true, horizontalAccuracy: 5000, approximate: true))
    precondition(!LocationPolicy.answers(highAccuracy: true, horizontalAccuracy: -1, approximate: true))
    precondition(LocationPolicy.knownFixMaxAge(highAccuracy: true, approximate: false) == nil)
    precondition(LocationPolicy.knownFixMaxAge(highAccuracy: false, approximate: false) == 60)
    precondition(LocationPolicy.knownFixMaxAge(highAccuracy: true, approximate: true) == 600)
    precondition(LocationPolicy.fallbackMaxAge(approximate: false) == 120)
    precondition(LocationPolicy.fallbackMaxAge(approximate: true) == 1800)
    precondition(LocationPolicy.timeoutSeconds(12_000, approximate: true) == 11)
    precondition(LocationPolicy.timeoutSeconds(500, approximate: true) == 0.5)

    // Timeouts are milliseconds, never under half a second.
    precondition(LocationPolicy.timeoutSeconds(10_000) == 10)
    precondition(LocationPolicy.timeoutSeconds(100) == 0.5)
    precondition(LocationPolicy.timeoutSeconds(0) == 0.5)

    // Heading: true north first, magnetic when true is invalid (-1), nothing when both are; wrapped into [0, 360).
    precondition(LocationPolicy.headingDegrees(trueHeading: 90, magneticHeading: 85) == 90)
    precondition(LocationPolicy.headingDegrees(trueHeading: -1, magneticHeading: 85) == 85)
    precondition(LocationPolicy.headingDegrees(trueHeading: 0, magneticHeading: 85) == 0)
    precondition(LocationPolicy.headingDegrees(trueHeading: -1, magneticHeading: -1) == nil)
    precondition(LocationPolicy.headingDegrees(trueHeading: .infinity, magneticHeading: 85) == nil)
    precondition(LocationPolicy.headingDegrees(trueHeading: 360, magneticHeading: 0) == 0)
    precondition(LocationPolicy.headingDegrees(trueHeading: 725, magneticHeading: 0) == 5)

    print("LocationPolicyTests passed")
  }
}
