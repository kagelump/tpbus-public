@testable import BusOverlay
import XCTest

final class CalloutRingTests: XCTestCase {
  private func ring(_ outward: Int = CalloutRing.noPreference) -> [CalloutRing.Candidate] {
    CalloutRing.candidates(outward: outward, textSizePt: 12, markerRadiusPt: 8, padX: 8, padY: 8)
  }

  func testWithoutPreferenceTheNearRingStartsAboveAndTheFarRingStaysOnTheAxes() {
    let cs = ring()
    XCTAssertEqual(cs.count, 12)
    XCTAssertEqual(cs.prefix(4).map(\.anchor), ["bottom", "top", "left", "right"])
    // above: the text's bottom sits marker radius + padding + 2 pt gap above the point, so the pill's edge is 2 pt clear
    XCTAssertEqual(cs[0].dy * 12, -(8 + 8 + 2), accuracy: 1e-9)
    XCTAssertEqual(cs[2].dx * 12, 8 + 8 + 2, accuracy: 1e-9)
    XCTAssertEqual(cs[8].dy * 12, -(8 + 8 + 14), accuracy: 1e-9)
  }

  func testAnOutwardPillTriesItsOwnSideFirstAndNeverReachesFarTowardsItsSiblings() {
    let west = ring(6) // a boarding side west of the junction
    XCTAssertEqual(west.count, 13)
    XCTAssertEqual(west.prefix(3).map(\.anchor), ["right", "bottom-right", "top-right"]) // left of the marker, then its neighbours
    XCTAssertEqual(west[7].anchor, "left") // across, towards the junction: last of the near ring
    XCTAssertTrue(west[8...].allSatisfy { $0.dx <= 0 }) // far spots only on the outward half
    for c in west where c.anchor.contains("-") {
      XCTAssertEqual(c.dx > 0, c.anchor.hasSuffix("left"))
      XCTAssertEqual(c.dy > 0, c.anchor.hasPrefix("top"))
    }
  }

  func testAnOuterRingComesLastOnEveryOctantOutwardFirst() {
    let cs = CalloutRing.candidates(outward: 6, textSizePt: 12, markerRadiusPt: 8, padX: 8, padY: 8, outerGapPt: 36)
    XCTAssertEqual(cs.count, 13 + 8)
    XCTAssertEqual(Array(cs.prefix(13)), ring(6)) // the near and far rings unchanged, tried first
    XCTAssertEqual(cs[13].anchor, "right") // left of the marker, outward
    XCTAssertEqual(cs[13].dx * 12, -(8 + 8 + 36), accuracy: 1e-9)
    XCTAssertEqual(Set(cs[13...].map(\.anchor)).count, 8)
  }

  func testAPillOnARouteOpensWhereTheLineIsNot() {
    func line(_ pts: [(Double, Double)]) -> [(x: Double, y: Double)] { pts.map { (x: $0.0, y: $0.1) } }
    let ns = line(stride(from: -60.0, through: 60, by: 5).map { (0, $0) })
    XCTAssertEqual(CalloutRing.clearOctant(lineOffsets: ns), 2) // a north-south line: beside it (right first), not above across it
    let ew = line(stride(from: -60.0, through: 60, by: 5).map { ($0, 0) })
    XCTAssertEqual(CalloutRing.clearOctant(lineOffsets: ew), 0) // east-west: above
    let corner = line(stride(from: 0.0, through: 60, by: 5).flatMap { [(0, -$0), ($0, 0)] }) // the line comes from the north and turns east
    XCTAssertEqual(CalloutRing.clearOctant(lineOffsets: corner), 6) // the open side, left
    let ending = line(stride(from: 0.0, through: 60, by: 5).map { (0, $0) }) // the route ends here, coming from the south
    XCTAssertEqual(CalloutRing.clearOctant(lineOffsets: ending), 2) // beside it still, rather than on its end
    XCTAssertEqual(CalloutRing.clearOctant(lineOffsets: []), CalloutRing.noPreference)
  }

  func testOutwardOctantFollowsScreenDirection() {
    XCTAssertEqual(CalloutRing.outwardOctant(from: (100, 100), to: (100, 60)), 0)
    XCTAssertEqual(CalloutRing.outwardOctant(from: (100, 100), to: (140, 60)), 1)
    XCTAssertEqual(CalloutRing.outwardOctant(from: (100, 100), to: (140, 100)), 2)
    XCTAssertEqual(CalloutRing.outwardOctant(from: (100, 100), to: (100, 140)), 4)
    XCTAssertEqual(CalloutRing.outwardOctant(from: (100, 100), to: (60, 100)), 6)
    XCTAssertEqual(CalloutRing.outwardOctant(from: (100, 100), to: (60, 60)), 7)
    XCTAssertEqual(CalloutRing.outwardOctant(from: (100, 100), to: (100, 100)), CalloutRing.noPreference)
  }

  func testStyleArrayInterleavesAnchorsAndOffsets() {
    let arr = CalloutRing.styleArray([.init(anchor: "top", dx: 0, dy: 1.23456)])
    XCTAssertEqual(arr[0] as? String, "top")
    XCTAssertEqual(arr[1] as? [Double], [0, 1.235])
  }
}
