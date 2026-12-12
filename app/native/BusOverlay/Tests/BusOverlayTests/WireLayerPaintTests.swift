@testable import BusOverlay
import XCTest

final class WireLayerPaintTests: XCTestCase {
  private func decode(_ json: String) throws -> WireBridgeMessage {
    try JSONDecoder().decode(WireBridgeMessage.self, from: Data(json.utf8))
  }

  func testDecodesBasemapPaints() throws {
    let msg = try decode(#"{"protocolVersion":2,"kind":"basemapPaints","paints":[["background","background-color",0.5,0.25,1,0.45]]}"#)
    XCTAssertEqual(msg.kind, "basemapPaints")
    XCTAssertEqual(msg.paints, [WireLayerPaint(layer: "background", prop: "background-color", rgba: [0.5, 0.25, 1, 0.45])])
    XCTAssertEqual(msg.paints?.first?.keyPath, "backgroundColor")
  }

  func testOtherMessagesCarryNoPaints() throws {
    XCTAssertNil(try decode(#"{"protocolVersion":2,"kind":"cancelCamera","cancelCommandId":"c1"}"#).paints)
  }

  func testRejectsOutOfRangeOrShortColours() {
    XCTAssertThrowsError(try decode(#"{"protocolVersion":2,"kind":"basemapPaints","paints":[["a","line-color",2,0,0,1]]}"#))
    XCTAssertThrowsError(try decode(#"{"protocolVersion":2,"kind":"basemapPaints","paints":[["a","line-color",0,0,1]]}"#))
  }

  func testKeyPathsOfThemedProperties() {
    let keys = ["background-color", "fill-color", "fill-extrusion-color", "line-color", "text-color"].map {
      WireLayerPaint(layer: "l", prop: $0, rgba: [0, 0, 0, 1]).keyPath
    }
    XCTAssertEqual(keys, ["backgroundColor", "fillColor", "fillExtrusionColor", "lineColor", nil])
  }

  func testRoundTrips() throws {
    let paint = WireLayerPaint(layer: "water", prop: "fill-color", rgba: [0.1, 0.2, 0.3, 1])
    let data = try JSONEncoder().encode(paint)
    XCTAssertEqual(try JSONDecoder().decode(WireLayerPaint.self, from: data), paint)
  }
}
