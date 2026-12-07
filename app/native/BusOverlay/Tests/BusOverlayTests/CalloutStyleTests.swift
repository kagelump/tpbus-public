@testable import BusOverlay
import XCTest

final class CalloutStyleTests: XCTestCase {
  func testInjectsSourcesAndLayersOnTopOnce() throws {
    let base = #"{"version":8,"sources":{"openmaptiles":{"type":"vector"}},"layers":[{"id":"bg","type":"background"}]}"#
    let once = CalloutStyle.inject(into: base)
    let twice = CalloutStyle.inject(into: once)
    let style = try JSONSerialization.jsonObject(with: Data(twice.utf8)) as! [String: Any]
    let layers = (style["layers"] as! [[String: Any]]).map { $0["id"] as! String }
    XCTAssertEqual(layers, ["bg", "tpbus-callout", "tpbus-stop-obstacle", "tpbus-route-stop-obstacle"])
    let sources = style["sources"] as! [String: Any]
    XCTAssertNotNil(sources["openmaptiles"])
    XCTAssertEqual((sources["tpbus-callouts"] as? [String: Any])?["type"] as? String, "geojson")
  }

  func testTheCalloutRingIsPerFeatureByOutwardOctant() throws {
    let callout = CalloutStyle.layers()[0]
    let layout = callout["layout"] as! [String: Any]
    let match = layout["text-variable-anchor-offset"] as! [Any]
    XCTAssertEqual(match[0] as? String, "match")
    XCTAssertEqual(match.count, 2 + 2 * CalloutRing.octants + 1) // match, input, 8 label/output pairs, fallback
    // octant 6 (west): its first spot is left of the marker, i.e. the text's right edge at the point
    let west = (match[2 + 2 * 6 + 1] as! [Any])[1] as! [Any]
    XCTAssertEqual(west[0] as? String, "right")
    XCTAssertNoThrow(try JSONSerialization.data(withJSONObject: CalloutStyle.layers()))
  }

  func testUnparseableStyleIsReturnedUnchanged() {
    XCTAssertEqual(CalloutStyle.inject(into: "not json"), "not json")
  }
}
