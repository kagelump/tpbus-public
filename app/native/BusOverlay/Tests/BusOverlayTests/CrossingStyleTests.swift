import XCTest
@testable import BusOverlay

final class CrossingStyleTests: XCTestCase {
  func testWidthIsTheStripeLengthOnTheGroundAtEveryZoom() {
    let stops = CrossingStyle.widthStops()
    XCTAssertEqual(stops.keys.sorted(), CrossingStyle.zooms)
    for (z, pt) in stops {
      XCTAssertEqual(pt, LaneStyle.metresToPt(3.6, zoom: z), accuracy: 1e-9)
    }
    // Doubling per zoom level, as a ground width does: about 6.7 pt at zoom 17, 13.3 at 18.
    XCTAssertEqual(stops[18]! / stops[17]!, 2, accuracy: 1e-9)
    XCTAssertEqual(stops[18]!, 13.3, accuracy: 0.05)
  }
}
