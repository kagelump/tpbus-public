@testable import BusOverlay
import XCTest

final class RouteShapeStoreTests: XCTestCase {
  // The same fixture as tests/route-shape-token.test.ts: the two sides must agree on the token.
  private let base = #"{"v":1,"patterns":{"tpe:R1:0":{"h":7,"p":[12150000,2503000,10,-5,20,3,-2147483000,5],"s":[0,1,2]},"tpe:R2:0":{"h":9,"p":[12150000,2503000,1,1],"s":[0,1]}}}"#
  private let learned = #"{"v":1,"patterns":{"tpe:R1:0":{"h":7,"p":[12150000,2503000,10,-5,20,4,-2147483000,5],"s":[0,1,2]},"tpe:R2:0":{"h":10,"p":[1,1,1,1],"s":[0,1]}}}"#

  func testTokenMatchesTheTypeScriptToken() {
    XCTAssertEqual(RouteShapeStore.token(p: [12_150_000, 2_503_000, 10, -5, 20, 3, -2_147_483_000, 5], s: [0, 1, 2]), "e0630a6c")
    XCTAssertEqual(RouteShapeStore.token(p: [12_150_000, 2_503_000, 10, -5, 20, 4, -2_147_483_000, 5], s: [0, 1, 2]), "1fc3a1c7")
  }

  func testSlicesAReferencedStretchAndRefusesAnotherToken() throws {
    let store = RouteShapeStore(bases: [Data(base.utf8)])
    let pts = try XCTUnwrap(store.coordinates(WireRouteShapeRef(key: "tpe:R1:0", token: "e0630a6c", fromVertex: 1, toVertex: 2)))
    XCTAssertEqual(pts.count, 2)
    XCTAssertEqual(pts[0][0], 121.5001, accuracy: 1e-9)
    XCTAssertEqual(pts[0][1], 25.02995, accuracy: 1e-9)
    XCTAssertEqual(pts[1][0], 121.5003, accuracy: 1e-9)
    XCTAssertNil(store.coordinates(WireRouteShapeRef(key: "tpe:R1:0", token: "1fc3a1c7", fromVertex: 1, toVertex: 2))) // not loaded here
    XCTAssertNil(store.coordinates(WireRouteShapeRef(key: "tpe:R1:0", token: "e0630a6c", fromVertex: 2, toVertex: 9)))
    XCTAssertNil(store.coordinates(WireRouteShapeRef(key: "tpe:R9:0", token: "e0630a6c", fromVertex: 0, toVertex: 1)))
  }

  func testLearnedOverlayReplacesOnlyAMatchingStopHash() {
    let store = RouteShapeStore(bases: [Data(base.utf8)], overlays: [Data(learned.utf8)])
    // Same h and stop count: the learned shape is an alternative, so the page may reference either while its overlay loads.
    XCTAssertEqual(store.tokens(forKey: "tpe:R1:0"), ["1fc3a1c7", "e0630a6c"])
    XCTAssertNotNil(store.coordinates(WireRouteShapeRef(key: "tpe:R1:0", token: "e0630a6c", fromVertex: 0, toVertex: 1)))
    XCTAssertNotNil(store.coordinates(WireRouteShapeRef(key: "tpe:R1:0", token: "1fc3a1c7", fromVertex: 0, toVertex: 1)))
    // A stale overlay (another stop hash) is ignored.
    XCTAssertEqual(store.tokens(forKey: "tpe:R2:0"), [RouteShapeStore.token(p: [12_150_000, 2_503_000, 1, 1], s: [0, 1])])
    XCTAssertEqual(RouteShapeStore(bases: [Data("not json".utf8)]).count, 0)
  }

  // 40 points of a real road shape (tpe:R10443:0). tests/route-shape-token.test.ts checks the same numbers against RouteShape.
  private let real = #"{"v":1,"patterns":{"tpe:R10443:0":{"h":3510965193,"p":[12146597,2508913,-11,4,-59,70,-102,-61,-79,-42,-36,-19,31,-56,-108,-58,66,-128,73,-103,-87,-60,-93,-66,-44,45,-24,26,-33,46,-75,126,-19,37,-48,96,-3,58,-1,129,1,14,7,36,49,103,49,125,16,21,75,67,108,-106,42,-34,28,-19,54,-28,45,-18,24,-7,84,-124,59,-70,76,-90,51,-56,71,-89,68,-93,20,-33,111,-138],"s":[0,39]}}}"#

  func testBuildsABusPathMeasuredAsThePageMeasuresIt() throws {
    let store = RouteShapeStore(bases: [Data(real.utf8)])
    XCTAssertEqual(store.tokens(forKey: "tpe:R10443:0"), ["f75bcb7d"])
    let path = try XCTUnwrap(store.path(key: "tpe:R10443:0", token: "f75bcb7d"))
    XCTAssertEqual(path.points.count, 40)
    XCTAssertEqual(path.cumulativeMetres.count, 40)
    XCTAssertEqual(path.cumulativeMetres[0], 0)
    // RouteShape.cum for the same points (equirectangular frame at the first vertex): within a centimetre.
    XCTAssertEqual(path.cumulativeMetres[1], 11.950411757410398, accuracy: 0.01)
    XCTAssertEqual(path.cumulativeMetres[20], 1798.4126822782923, accuracy: 0.01)
    XCTAssertEqual(path.cumulativeMetres[39], 3581.8687730072634, accuracy: 0.01)
    XCTAssertNil(store.path(key: "tpe:R10443:0", token: "00000000"))
    XCTAssertNil(store.path(key: "tpe:R9:0", token: "f75bcb7d"))
  }

  func testTheSameRoadShapeBuiltHereOrSentWithPointsIsOnePath() throws {
    let store = RouteShapeStore(bases: [Data(real.utf8)])
    let g = try XCTUnwrap(store.path(key: "tpe:R10443:0", token: "f75bcb7d"))
    let key = WireRoadShapeKey(key: "tpe:R10443:0", token: "f75bcb7d")
    let ref = WirePathRef(generation: 1, id: "tpe:R10443:0@1~1.0")
    let built = WireMotionPath(ref: ref, points: g.points, cumulativeMetres: g.cumulativeMetres, shape: key)
    // The page's copy: rounded to 1e-6 degrees and centimetres.
    let sent = WireMotionPath(ref: ref, points: g.points.map { $0.map { ($0 * 1e6).rounded() / 1e6 } },
                              cumulativeMetres: g.cumulativeMetres.map { ($0 * 100).rounded() / 100 }, shape: key)
    let fleet = FleetStore(generation: 1)
    XCTAssertEqual(fleet.commit(WireFleetState(paths: [built], tracks: [])), .applied)
    XCTAssertEqual(fleet.commit(WireFleetState(paths: [sent], tracks: [])), .applied)
    // Without the shape key, changed points under a known id are still refused.
    let unkeyed = WireMotionPath(ref: ref, points: sent.points, cumulativeMetres: sent.cumulativeMetres)
    XCTAssertEqual(fleet.commit(WireFleetState(paths: [unkeyed], tracks: [])), .rejectedInvalidPayload)
  }
}
