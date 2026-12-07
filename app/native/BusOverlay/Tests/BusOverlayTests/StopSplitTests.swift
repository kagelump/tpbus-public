@testable import BusOverlay
import XCTest

final class StopSplitTests: XCTestCase {
  private func stop(_ place: String, _ lid: String, _ lon: Double, role: WireTransitRole = .context, selected: Bool? = nil, color: Int? = nil) -> WireStopPresentation {
    WireStopPresentation(placeId: place, locationId: lid, coordinate: [lon, 25.03], label: place, secondaryLabel: nil, role: role, weight: 1, bearingDeg: nil, colorIndex: color, selected: selected, routeOccurrence: nil)
  }

  func testOpeningAStopLeavesTheBaseLayerAlone() {
    let closed = [stop("A", "a1", 121.5000), stop("A", "a2", 121.5002), stop("B", "b1", 121.5100)]
    let open = [stop("A", "a1", 121.5000, role: .focused, color: 0), stop("A", "a2", 121.5002, selected: true, color: 1), stop("B", "b1", 121.5100)]
    XCTAssertEqual(StopSplit.base(closed), StopSplit.base(open))
    XCTAssertEqual(StopSplit.base(open).map(\.label), ["A", "", "B"]) // one name per cluster, as if nothing were open
    XCTAssertEqual(StopSplit.activeLocationIds(closed), [])
    XCTAssertEqual(StopSplit.activeLocationIds(open), ["a1", "a2"])
    XCTAssertFalse(StopSplit.anyOpen(closed))
    XCTAssertTrue(StopSplit.anyOpen(open))
  }

  func testRelevantSidesAreActiveButDoNotCountAsOpen() {
    let nearby = [stop("A", "a1", 121.5, role: .relevant), stop("B", "b1", 121.51)]
    XCTAssertEqual(StopSplit.activeLocationIds(nearby), ["a1"])
    XCTAssertFalse(StopSplit.anyOpen(nearby))
  }
}
