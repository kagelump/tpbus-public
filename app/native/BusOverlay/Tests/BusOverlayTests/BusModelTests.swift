@testable import BusOverlay
import XCTest

final class BusModelTests: XCTestCase {
  /** North-up map, `k` pt per metre, pitched `pitch` degrees (north foreshortened by cos(pitch), as MapLibre draws it). */
  private func projection(k: Double, pitch: Double) -> LocalProjection {
    let c = cos(pitch * .pi / 180)
    return LocalProjection.from(anchor: (100, 100), eastPoint: (100 + k, 100), northPoint: (100, 100 - k * c), pitchDeg: pitch)
  }

  func testLocalProjectionRecoversTheUnforeshortenedScaleForHeight() {
    let pr = projection(k: 2, pitch: 60)
    XCTAssertEqual(pr.pointsPerMetre, 2, accuracy: 1e-9)
    XCTAssertEqual(pr.up.y, -2 * sin(.pi / 3), accuracy: 1e-9)
    let p = pr.point(e: 1, n: 1, h: 1)
    XCTAssertEqual(p.x, 102, accuracy: 1e-9)
    XCTAssertEqual(p.y, 100 - 1 - 2 * sin(.pi / 3), accuracy: 1e-9)
  }

  func testFlatCameraSeesOnlyTops() {
    let faces = BusModel.faces(parts: BusModel.parts(scale: 2), headingDeg: 0, mapBearingDeg: 0, projection: projection(k: 1.5, pitch: 0))
    XCTAssertEqual(faces.count, 5)
    // twice life size: 24 m long on screen at 1.5 pt/m
    let body = faces[1].points.map(\.y)
    XCTAssertEqual(body.max()! - body.min()!, 24 * 1.5, accuracy: 1e-9)
  }

  func testPitchedCameraSeesTheRearOfABusDrivingAwayButNotItsFront() {
    let pr = projection(k: 1.5, pitch: 55)
    let body = BusModel.parts(scale: 2)[1]
    let faces = BusModel.faces(parts: [body], headingDeg: 0, mapBearingDeg: 0, projection: pr)
    // one side (the rear, nearest the camera) plus the top; the long sides are edge-on from straight behind
    XCTAssertEqual(faces.count, 2)
    XCTAssertEqual(faces.last?.shade, 1.08)
    let rear = faces[0].points
    XCTAssertGreaterThan(rear.map(\.y).max()!, 100) // below the anchor on screen: the near end
    // Turned 30°, a long side comes into view too.
    XCTAssertEqual(BusModel.faces(parts: [body], headingDeg: 30, mapBearingDeg: 0, projection: pr).count, 3)
  }

  func testFlatPartsAreTopsOnlyWithAWindscreenAtTheFront() {
    let faces = BusModel.faces(parts: BusModel.flatParts(scale: 2), headingDeg: 90, mapBearingDeg: 0, projection: projection(k: 1, pitch: 50))
    XCTAssertEqual(faces.map(\.paint), [.body, .glass])
    XCTAssertGreaterThan(faces[1].points.map(\.x).min()!, 100) // heading east: the windscreen is east of the anchor
    XCTAssertEqual(BusModel.top(of: faces)!, faces[0].points.map(\.y).min()!, accuracy: 1e-9)
  }
}
