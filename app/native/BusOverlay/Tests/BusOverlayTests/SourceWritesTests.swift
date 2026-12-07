@testable import BusOverlay
import XCTest

final class SourceWritesTests: XCTestCase {
  func testCountsWritesAndKeepsTheLastFeatureCount() {
    var w = SourceWrites()
    XCTAssertTrue(w.isEmpty)
    XCTAssertEqual(w.summary, "")
    w.note("tpbus-stops-active", features: 14)
    w.note("tpbus-routes", features: 3)
    w.note("tpbus-stops-active", features: 2)
    XCTAssertEqual(w.writes, ["tpbus-stops-active": 2, "tpbus-routes": 1])
    XCTAssertEqual(w.features, ["tpbus-stops-active": 2, "tpbus-routes": 3])
    XCTAssertEqual(w.summary, "routes=1(3) stops-active=2(2)")
  }

  func testKeepsAnIdWithoutThePrefixAsItIsAndResets() {
    var w = SourceWrites()
    w.note("other", features: 0)
    XCTAssertEqual(w.summary, "other=1(0)")
    w.reset()
    XCTAssertTrue(w.isEmpty)
    XCTAssertEqual(w, SourceWrites())
  }
}
