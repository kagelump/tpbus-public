import CoreGraphics
import XCTest
@testable import BusOverlay

final class FleetCadenceTests: XCTestCase {
  func testAtRestTheBusesMoveJustOftenEnoughForTwoPointStepsWithinTheViewsRate() {
    XCTAssertEqual(FleetCadence.restHz(fastestPtPerS: 0, cap: 12), 1) // every bus stopped (a dwell, a red light)
    XCTAssertEqual(FleetCadence.restHz(fastestPtPerS: 1.6, cap: 12), 1) // 30 km/h at zoom 15: under 2 pt a second
    XCTAssertEqual(FleetCadence.restHz(fastestPtPerS: 6, cap: 12), 4) // the same bus at zoom 17
    XCTAssertEqual(FleetCadence.restHz(fastestPtPerS: 15, cap: 12), 8) // at zoom 18
    XCTAssertEqual(FleetCadence.restHz(fastestPtPerS: 60, cap: 12), 12) // never above the view's rate
    XCTAssertEqual(FleetCadence.restHz(fastestPtPerS: 60, cap: 20), 20)
    XCTAssertEqual(FleetCadence.restHz(fastestPtPerS: nil, cap: 12), 12) // not measured yet (the camera just moved)
    XCTAssertEqual(FleetCadence.restHz(fastestPtPerS: 0, cap: 0.5), 1)
  }

  func testTheFastestSpeedIsTakenOverTheBusesDrawnInBothSteps() {
    let a: [String: CGPoint] = ["x": CGPoint(x: 0, y: 0), "y": CGPoint(x: 10, y: 10), "gone": .zero]
    let b: [String: CGPoint] = ["x": CGPoint(x: 3, y: 4), "y": CGPoint(x: 10, y: 11), "new": CGPoint(x: 500, y: 0)]
    XCTAssertEqual(FleetCadence.fastestPtPerS(previous: a, current: b, dt: 0.5)!, 10, accuracy: 1e-9)
    XCTAssertEqual(FleetCadence.fastestPtPerS(previous: [:], current: b, dt: 1), 0)
    XCTAssertNil(FleetCadence.fastestPtPerS(previous: a, current: b, dt: 0))
  }

  func testTheViewsRateHoldsWhileTheCameraMovesABusIsFollowedOrABusOnScreenFades() {
    func hz(since: Double = 2, following: Bool = false, fading: Bool = false, speed: Double? = 0) -> Double {
      FleetCadence.hz(cap: 20, secondsSinceCameraChange: since, followingBus: following, fadingOnScreen: fading, fastestPtPerS: speed)
    }
    XCTAssertEqual(hz(), 1) // at rest, buses stopped
    XCTAssertEqual(hz(speed: 6), 4)
    XCTAssertEqual(hz(since: 0.2), 20) // a gesture or ease just moved the camera
    XCTAssertEqual(hz(following: true), 20) // the ride: its camera eases every 350 ms, the followed bus stays smooth between
    XCTAssertEqual(hz(fading: true), 20) // a fade at 1 Hz would be a pop
    XCTAssertEqual(hz(speed: nil), 20) // not measured since the camera last moved
  }

  func testATickStepsTheBusesOnlyWhenAStepIsDueWithRoomForALateFrame() {
    XCTAssertTrue(FleetCadence.stepDue(sinceLastStepS: 1 / 20.0, hz: 20)) // every frame of a 20 Hz link
    XCTAssertTrue(FleetCadence.stepDue(sinceLastStepS: 0.8, hz: 1))
    XCTAssertFalse(FleetCadence.stepDue(sinceLastStepS: 1 / 60.0, hz: 1)) // a 60 Hz display that cannot run the link at 1 Hz
    XCTAssertTrue(FleetCadence.stepDue(sinceLastStepS: 0, hz: 0))
  }

  func testTheMarchStepsTwoPointsAtATime() {
    XCTAssertEqual(LaneStyle.marchIntervalS * LaneStyle.marchPtPerS, FleetCadence.maxStepPt, accuracy: 1e-9)
  }
}
