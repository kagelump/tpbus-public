import XCTest
@testable import BusOverlay

/// Which side of its mark a trip's stop name takes: whole on the visible map, clear of the pin and the other names. The same cases as the
/// web map's (tests/plan-name-sides.test.ts).
final class TripNameSidesTests: XCTestCase {
  private typealias Point = TripNameSides.Point
  private typealias Rect = TripNameSides.Rect

  private func mark(_ x: Double, _ y: Double, _ name: String = "Taipei City Hall") -> TripNameSides.Mark {
    .init(at: Point(x: x, y: y), name: name)
  }

  private func around(pins: [Point] = [], rings: [Point] = [], you: Point? = nil) -> TripNameSides.Around {
    .init(
      screen: Rect(x0: 0, y0: 0, x1: 390, y1: 780), sheet: Rect(x0: 0, y0: 390, x1: 390, y1: 780), top: 112, pins: pins, rings: rings, you: you)
  }

  private func side(_ m: TripNameSides.Mark, _ a: TripNameSides.Around? = nil) -> String? {
    TripNameSides.place([m], a ?? around())[0]?.anchor
  }

  func testHangsBelowItsMarkWhereThereIsRoom() {
    XCTAssertEqual(side(mark(200, 200)), "top")
    XCTAssertEqual(side(mark(200, 60)), "top") // above the band the trip is framed in
  }

  func testTurnsInwardAtTheEdges() {
    XCTAssertEqual(side(mark(350, 192)), "top-right")
    XCTAssertEqual(side(mark(40, 192)), "top-left")
  }

  func testGoesAboveAtTheSheetAndBesideThePin() {
    XCTAssertEqual(side(mark(200, 375)), "bottom")
    XCTAssertTrue(["left", "right"].contains(side(mark(200, 375), around(pins: [Point(x: 200, y: 375)]))))
  }

  func testLeftOutWithNoWholeSide() {
    XCTAssertNil(side(mark(-30, 200)))
    XCTAssertNil(side(mark(200, 420)))
  }

  func testMakesRoomForANameANeighbourWouldShutIn() {
    let marks = [mark(265, 278, "Taipei Main"), mark(350, 288)]
    let sides = TripNameSides.place(marks, around(pins: [Point(x: 350, y: 280)], rings: marks.map(\.at)))
    XCTAssertFalse(sides.contains { $0 == nil })
  }

  func testTheEndsOfTheTripAreNamedFirst() {
    let marks = ["One", "Two", "Three", "Four", "Five", "Six"].map { mark(200, 250, "\($0) Long Street Junction") }
    let sides = TripNameSides.place(marks, around())
    XCTAssertNotNil(sides[0])
    XCTAssertNotNil(sides[5])
    XCTAssertTrue(sides.contains { $0 == nil })
  }

  func testKeepsOffAnotherRingAndTheRidersDot() {
    let below = Point(x: 200, y: 268)
    XCTAssertEqual(side(mark(200, 250, "City Hall"), around(rings: [below])), "bottom")
    XCTAssertEqual(side(mark(200, 250, "City Hall"), around(you: below)), "bottom")
  }

  func testNotBesideAnotherStopWhoseNameItWouldSeemToBe() {
    let marks = [mark(256, 243, "Songjiang Nanjing"), mark(350, 248, "Songshan")]
    let sides = TripNameSides.place(marks, around(pins: [Point(x: 349, y: 246)], rings: marks.map(\.at)))
    XCTAssertNotNil(sides[0])
    XCTAssertEqual(sides[1]?.anchor.hasPrefix("top"), true)
  }

  func testKeepsClearOfASheetAtTheSide() {
    var wide = around()
    wide.screen = Rect(x0: 0, y0: 0, x1: 844, y1: 390)
    wide.sheet = Rect(x0: 321, y0: 8, x1: 844, y1: 390)
    XCTAssertEqual(side(mark(300, 340), wide), "top-right")
  }

  /** Whatever the trip, a name that is drawn is whole on the screen, off the sheet and the pin, and off the other names. */
  func testDrawnNamesAreWholeAndApart() {
    for seed in 0 ..< 200 {
      let marks = (0 ..< 6).map { i in
        mark(Double((seed * 71 + i * 137) % 390), Double((seed * 53 + i * 89) % 420), ["Songshan", "Taipei City Hall", "Minquan and Songjiang Intersection", "市政府"][(seed + i) % 4])
      }
      let a = around(pins: [marks[5].at], rings: marks.map(\.at))
      let boxes = zip(marks, TripNameSides.place(marks, a)).compactMap { m, s -> Rect? in
        let (w, h) = TripNameSides.size(of: m.name)
        return s?.box(at: m.at, width: w, height: h)
      }
      for (i, b) in boxes.enumerated() {
        XCTAssertTrue(b.x0 >= 0 && b.y0 >= 0 && b.x1 <= 390 && b.y1 <= 390, "seed \(seed)")
        for o in boxes[(i + 1)...] { XCTAssertFalse(b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0, "seed \(seed)") }
      }
    }
  }

  func testTheSheetAmongThePagesTouchAreas() {
    let screen = Rect(x0: 0, y0: 0, x1: 390, y1: 780)
    let menu = Rect(x0: 332, y0: 9, x1: 376, y1: 53), sheet = Rect(x0: 0, y0: 390, x1: 390, y1: 780)
    let path = Rect(x0: 0, y0: 100, x1: 390, y1: 780) // while it moves
    XCTAssertEqual(TripNameSides.sheet(among: [menu, sheet, path], screen: screen), sheet)
    XCTAssertNil(TripNameSides.sheet(among: [menu, Rect(x0: 330, y0: 740, x1: 378, y1: 780)], screen: screen))
  }

  /** Sizes MapLibre drew (width, lines), read from the web map's placement in a browser. */
  func testNameSizes() {
    let drawn: [(String, Double, Double)] = [
      ("Gongguan", 65, 1), ("Songjiang Nanjing", 115, 1), ("Taipei Nangang Exhibition Center", 108, 2),
      ("Minquan and Songjiang Intersection", 148, 2), ("Taipei Municipal School of Special Education", 104, 3), ("市政府", 39, 1),
      ("捷運輔大站(建國一路)", 65, 2),
    ]
    for (name, w, lines) in drawn {
      let size = TripNameSides.size(of: name)
      XCTAssertEqual(size.height, lines * 15.6, accuracy: 0.01, name)
      XCTAssertGreaterThan(size.width, w - 2, name)
      XCTAssertLessThan(size.width, w * 1.12 + 2, name)
    }
    XCTAssertEqual(TripNameSides.size(of: "").width, 0)
  }
}
