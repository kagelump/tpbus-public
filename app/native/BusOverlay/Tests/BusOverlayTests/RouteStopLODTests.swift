import XCTest
@testable import BusOverlay

final class RouteStopLODTests: XCTestCase {
  /** A route stop `north` metres north of a point in Taipei (a route running north). */
  private func stop(_ occurrence: Int, north: Double, weight: Double = 0, always: Bool = false) -> RouteStopLOD.Stop {
    RouteStopLOD.Stop(key: "r:0:\(occurrence)", lon: 121.55, lat: 25.03 + north / LaneStyle.mPerDeg, weight: weight, occurrence: occurrence, always: always)
  }

  func testTheEndsAndFocusAreNamedAtEveryZoomAndEveryStopByAllZoom() {
    let stops: [RouteStopLOD.Stop] = (0 ..< 40).map { (i: Int) in stop(i, north: Double(i) * 300, always: i == 0 || i == 39 || i == 20) }
    let z = RouteStopLOD.nameZooms(stops)
    XCTAssertEqual(z.count, 40)
    for k in ["r:0:0", "r:0:39", "r:0:20"] { XCTAssertEqual(z[k], RouteStopLOD.alwaysZoom) }
    XCTAssertTrue(z.values.allSatisfy { RouteStopLOD.nameLayerZooms.contains($0) })
  }

  func testZoomedOutNamesSpreadAlongTheRouteInsteadOfPilingUpAtItsStart() {
    // 60 stops 250 m apart (15 km), nothing busier than the rest: at zoom 11 the old order (first stops first) named the start only.
    let stops: [RouteStopLOD.Stop] = (0 ..< 60).map { (i: Int) in stop(i, north: Double(i) * 250, always: i == 0 || i == 59) }
    let z = RouteStopLOD.nameZooms(stops)
    let at11: [Int] = stops.filter { (z[$0.key] ?? 99) <= 11 }.map { $0.occurrence }.sorted()
    let spacing = RouteStopLOD.tiers[0].spacingPt * StopLOD.metresPerPt(zoom: 11)
    XCTAssertGreaterThan(at11.count, 3)
    XCTAssertLessThan(at11.count, 20)
    // No two named stops closer than the tier's spacing, and the middle of the route has names too.
    for (a, b) in zip(at11, at11.dropFirst()) { XCTAssertGreaterThanOrEqual(Double(b - a) * 250, spacing) }
    XCTAssertTrue(at11.contains { (20 ... 40).contains($0) })
    // More names zoom by zoom.
    let shown: [Int] = RouteStopLOD.tiers.map { t in z.values.filter { $0 <= t.zoom }.count }
    XCTAssertEqual(shown, shown.sorted())
  }

  func testTheBusiestStopOfACrowdIsNamedFirst() {
    let spacing = RouteStopLOD.tiers[0].spacingPt * StopLOD.metresPerPt(zoom: 11)
    let stops = [
      stop(0, north: 0, always: true),
      stop(1, north: spacing * 1.2, weight: 3),
      stop(2, north: spacing * 1.3, weight: 40), // an MRT station: many routes
      stop(3, north: spacing * 3, always: true),
    ]
    let z = RouteStopLOD.nameZooms(stops)
    XCTAssertEqual(z["r:0:2"], 11)
    XCTAssertGreaterThan(z["r:0:1"] ?? 0, 11)
  }

  func testTheAnswerDoesNotDependOnTheInputOrder() {
    let stops: [RouteStopLOD.Stop] = (0 ..< 50).map { (i: Int) in
      let north = Double(i % 10) * 180 + Double(i / 10) * 37
      return stop(i, north: north, weight: Double(i % 4), always: i == 0)
    }
    XCTAssertEqual(RouteStopLOD.nameZooms(stops), RouteStopLOD.nameZooms(stops.reversed()))
  }

  func testAPlainDotIsATickInsideTheLineZoomedOutAndTheFullRingedDotCloseIn() {
    XCTAssertLessThan(RouteStopLOD.dotRadius.first!.radius * 2, 5) // inside the 5 pt route line
    XCTAssertEqual(RouteStopLOD.dotRadius.last!.radius, 5)
    XCTAssertEqual(RouteStopLOD.dotRing.first!.width, 0)
    XCTAssertEqual(RouteStopLOD.dotRing.last!.zoom, RouteStopLOD.fullDotZoom)
  }
}
