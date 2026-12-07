import XCTest
@testable import BusOverlay

final class LaneStyleTests: XCTestCase {
  func testSlotsMarchAwayOnDeparturesAndTowardTheStopOnApproaches() {
    let out0 = LaneStyle.slots(lengthM: 100, phase: 0, towardStart: false, selected: true)
    let out5 = LaneStyle.slots(lengthM: 100, phase: 5, towardStart: false, selected: true)
    XCTAssertEqual(out0.first?.s ?? -1, 0, accuracy: 1e-9)
    XCTAssertEqual(out5.first?.s ?? -1, 5, accuracy: 1e-9) // a departure's chevrons move outwards
    let in5 = LaneStyle.slots(lengthM: 100, phase: 5, towardStart: true, selected: true)
    XCTAssertEqual(in5.first?.s ?? -1, 9, accuracy: 1e-9) // an approach's move towards the stop (14 - 5)
    // Unselected lanes stand still, half a spacing in.
    XCTAssertEqual(LaneStyle.slots(lengthM: 100, phase: 5, towardStart: false, selected: false).first?.s ?? -1, 7, accuracy: 1e-9)
  }

  func testStillChevronsSitOnTheLaneAndPointTheWayBusesTravel() {
    // 100 m due east of the stop at Taipei's latitude.
    let east = [[121.55, 25.03], [121.55 + 100 / (LaneStyle.mPerDeg * cos(25.03 * .pi / 180)), 25.03]]
    let out = LaneStyle.stillChevrons(east, towardStart: false)
    XCTAssertEqual(out.count, LaneStyle.slots(lengthM: 100, phase: 0, towardStart: false, selected: false).count)
    XCTAssertEqual(out[0].bearingDeg, 90, accuracy: 1e-6)
    XCTAssertEqual((out[0].lon - 121.55) * LaneStyle.mPerDeg * cos(25.03 * .pi / 180), 7, accuracy: 1e-6) // half a spacing in
    XCTAssertEqual(out[0].lat, 25.03, accuracy: 1e-12)
    XCTAssertEqual(LaneStyle.stillChevrons(east, towardStart: true)[0].bearingDeg, 270, accuracy: 1e-6) // an approach: towards the stop
    XCTAssertTrue(LaneStyle.stillChevrons([[121.55, 25.03]], towardStart: false).isEmpty)
  }

  func testSlotsFadeAlongTheLaneAndEaseAtItsEnds() {
    let out = LaneStyle.slots(lengthM: 180, phase: 0, towardStart: false, selected: true)
    XCTAssertEqual(out[0].fade, 0, accuracy: 1e-9) // eased in at the stop
    XCTAssertEqual(out[1].fade, pow(1 - 14.0 / 180, 0.8), accuracy: 1e-9)
    XCTAssertTrue(zip(out.dropFirst(), out.dropFirst(2)).allSatisfy { $0.fade >= $1.fade })
    XCTAssertTrue(out.allSatisfy { $0.s <= 178 })
  }

  func testShapeFollowsTheWebIconAndZoomRamps() {
    XCTAssertEqual(LaneStyle.scale(zoom: 15, size: 1), 0.35, accuracy: 1e-9)
    XCTAssertEqual(LaneStyle.scale(zoom: 17, size: 1), 0.55, accuracy: 1e-9)
    XCTAssertEqual(LaneStyle.scale(zoom: 19, size: 1), 1.1, accuracy: 1e-9)
    let sh = LaneStyle.shape(zoom: 17, size: 1)
    XCTAssertEqual(sh.half / sh.tip, 1.5, accuracy: 1e-9)
    XCTAssertEqual(LaneStyle.metresToPt(sh.half, zoom: 17), 9 * 0.55, accuracy: 1e-9) // 9 pt of the icon, at its zoom-17 scale
    XCTAssertEqual(LaneStyle.zoomStrength(15), 0.8, accuracy: 1e-9)
    XCTAssertEqual(LaneStyle.zoomStrength(21), 1, accuracy: 1e-9)
  }

  func testDensifyAndSampleAlongALane() {
    // 100 m due east at the equator: normals point north.
    let east = 100 / LaneStyle.mPerDeg
    let s = LaneStyle.densify([[0, 0], [east, 0]], step: 30)
    XCTAssertEqual(s.length, 100, accuracy: 1e-6)
    XCTAssertEqual(s.count, 5) // 0, 30, 60, 90, 100
    XCTAssertEqual(s.lon.last ?? 0, east, accuracy: 1e-12)
    XCTAssertEqual(s.nLat[0] * LaneStyle.mPerDeg, 1, accuracy: 1e-9)
    XCTAssertEqual(s.nLon[0], 0, accuracy: 1e-12)
    let xs = [0.0, 30, 60, 90, 100]
    XCTAssertEqual(LaneStyle.sample(xs, step: 30, length: 100, at: 95) ?? -1, 95, accuracy: 1e-9)
    XCTAssertNil(LaneStyle.sample(xs, step: 30, length: 100, at: 101))
  }
}
