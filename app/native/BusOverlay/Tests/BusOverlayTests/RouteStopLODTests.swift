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

  func testTheRouteStopsSourceNamesTheEndsYourStopAndTheStopAfterIt() {
    let wire = (0 ..< 30).map { (i: Int) -> WireStopPresentation in
      let occ = WireRouteStopOccurrence(routeId: "dir:0", direction: 0, occurrence: i, isContext: i == 10 ? true : nil, isSelected: nil,
                                        isLoop: nil, isTerminal: nil, isRideDestination: nil)
      let lat: Double = 25.03 + Double(i) * 60 / LaneStyle.mPerDeg
      return WireStopPresentation(placeId: "p\(i)", locationId: "l\(i)", coordinate: [121.55, lat], label: "s\(i)", secondaryLabel: nil,
                                  role: .relevant, weight: nil, bearingDeg: nil, colorIndex: nil, selected: nil, routeOccurrence: occ)
    }
    let features = RouteStopLOD.features(wire, named: ["dir:0:0:10"], weights: ["l5": 30])
    let zoom: [Int: Double] = Dictionary(uniqueKeysWithValues: features.map { f -> (Int, Double) in
      ((f.attributes["occurrence"] as? Int) ?? -1, (f.attributes["nameZoom"] as? Double) ?? -1)
    })
    for i in [0, 10, 11, 29] { XCTAssertEqual(zoom[i], RouteStopLOD.alwaysZoom, "stop \(i)") }
    let yours = features.first { ($0.attributes["occurrence"] as? Int) == 10 }
    XCTAssertEqual(yours?.attributes["label"] as? String, "") // its callout names it
    let busy = features.first { ($0.attributes["occurrence"] as? Int) == 5 }
    XCTAssertEqual(busy?.attributes["sortKey"] as? Double, -30)
  }

  func testTheDotExpressionsInterpolateByZoomAndKeepTheFocusSizes() {
    let radius = RouteStopLOD.radiusExpression
    XCTAssertEqual(radius.first as? String, "interpolate")
    // Each zoom stop's value: selected 8.5, your stop 7, ride destination 5, else the plain dot's size at that zoom.
    let first = radius[4] as? [Any] ?? []
    guard first.count == 8 else { return XCTFail("case with three focus branches: \(first)") }
    XCTAssertEqual([first[2], first[4], first[6], first[7]].compactMap { $0 as? Double }, [8.5, 7, 5, RouteStopLOD.dotRadius[0].radius])
    XCTAssertEqual(radius.count, 3 + 2 * RouteStopLOD.dotRadius.count)
    XCTAssertEqual(RouteStopLOD.ringExpression.count, 3 + 2 * RouteStopLOD.dotRing.count)
  }
}
