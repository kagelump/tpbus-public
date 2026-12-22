@testable import BusOverlay
import XCTest

final class StopRegionsTests: XCTestCase {
  private static let fixture = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("tests/fixtures/renderer/region-view.json")

  /** The page asks for the same regions in the same views (tests/region-stops.test.ts): a drawn stop is one the page can open. */
  func testRegionsInViewAsThePageAsksForThem() throws {
    let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: Self.fixture)) as? [String: Any])
    let regions = StopRegions(data: try JSONSerialization.data(withJSONObject: XCTUnwrap(raw["manifest"])))
    let cases = try XCTUnwrap(raw["cases"] as? [[String: Any]])
    XCTAssertGreaterThan(cases.count, 4)
    for c in cases {
      let v = try XCTUnwrap(c["view"] as? [NSNumber]).map(\.doubleValue), zoom = try XCTUnwrap(c["zoom"] as? NSNumber).doubleValue
      XCTAssertEqual(regions.inView(west: v[0], south: v[1], east: v[2], north: v[3], zoom: zoom), c["expect"] as? [String], "\(c["name"] ?? "")")
    }
  }

  func testNoRegionsFromAMissingOrOtherFile() {
    XCTAssertTrue(StopRegions(data: nil).isEmpty)
    XCTAssertTrue(StopRegions(data: Data("<!doctype html>".utf8)).isEmpty)
    XCTAssertTrue(StopRegions(data: Data(#"{"format":"sched-regions/2","regions":[{"id":"a","bbox":[1,2,3,4]}]}"#.utf8)).isEmpty)
    XCTAssertTrue(StopRegions(data: Data(#"{"format":"sched-regions/1","regions":[{"id":"a","bbox":[1,2,3]},{"bbox":[1,2,3,4]}]}"#.utf8)).isEmpty)
  }

  func testKeepsTheNewestViewedWithinTheLimitAndNeverDropsOneInView() {
    let sides = ["a": 6, "b": 5, "c": 4, "d": 30]
    var k = StopRegions.keep(["a", "b"], wanted: ["c"], sides: sides, maxSides: 15)
    XCTAssertEqual(k.order, ["a", "b", "c"])
    XCTAssertEqual(k.dropped, [])
    k = StopRegions.keep(["a", "b", "c"], wanted: ["a"], sides: sides, maxSides: 10)
    XCTAssertEqual(k.order, ["c", "a"], "b was viewed longest ago")
    XCTAssertEqual(k.dropped, ["b"])
    k = StopRegions.keep(["a", "b"], wanted: ["d"], sides: sides, maxSides: 15)
    XCTAssertEqual(k.order, ["d"], "over the limit on its own, but on screen")
    XCTAssertEqual(k.dropped, ["a", "b"])
    k = StopRegions.keep(["a", "b"], wanted: [], sides: sides, maxSides: 15)
    XCTAssertEqual(k.order, ["a", "b"])
  }

  func testARegionsRowReplacesTheCitysForTheSameSide() {
    func side(_ place: String, _ id: String, _ weight: Double) -> StopCatalog.Side {
      StopCatalog.Side(placeId: place, locationId: id, lon: 121.4, lat: 25, name: "站", nameEn: "", weight: weight)
    }
    let city = StopCatalog(version: "c", sides: [side("place:tpe:1", "tpe:1", 3), side("place:tpe:2", "tpe:2", 1)])
    let region = StopCatalog(version: "r", sides: [side("place:tao:1", "tpe:1", 5), side("place:tao:1", "tao:1", 5)])
    let all = StopCatalog.merged([city, region])
    XCTAssertEqual(all.sides.map(\.locationId), ["tpe:1", "tpe:2", "tao:1"], "each side once")
    XCTAssertEqual(all.sides.map(\.placeId), ["place:tao:1", "place:tpe:2", "place:tao:1"])
    XCTAssertEqual(all.sides[0].weight, 5)
    XCTAssertEqual(StopCatalog.merged([city]).sides, city.sides)
    XCTAssertEqual(all.base(language: "zh").filter { !$0.label.isEmpty }.count, 2, "one name for the joined place")
  }
}
