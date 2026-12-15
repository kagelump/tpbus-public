import XCTest
@testable import BusOverlay

/// A train leg of a plan carries its line's official colour (`colour`); the renderer draws it over the slot colour.
final class PlanLegColourTests: XCTestCase {
  private func decode(_ json: String) throws -> WireSemanticHighlight {
    try JSONDecoder().decode(WireSemanticHighlight.self, from: Data(json.utf8))
  }

  func testDecodesLineColour() throws {
    let h = try decode(##"{"id":"leg1","kind":"planLeg","points":[[121.5,25.0],[121.6,25.1]],"colorIndex":1,"colour":"#0a59ae"}"##)
    XCTAssertEqual(h.colour, "#0a59ae")
    XCTAssertEqual(h.lineHex, "#0a59ae")
  }

  func testNoColourOrMalformedFallsBackToSlot() throws {
    XCTAssertNil(try decode(#"{"id":"leg2","kind":"planLeg","points":[],"colorIndex":0}"#).lineHex)
    XCTAssertNil(try decode(#"{"id":"leg3","kind":"planLeg","points":[],"colour":"blue"}"#).lineHex)
    XCTAssertNil(try decode(##"{"id":"leg4","kind":"planLeg","points":[],"colour":"#12345z"}"##).lineHex)
  }
}
