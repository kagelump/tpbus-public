import XCTest
@testable import BusOverlay

/// The journey planner's marks: which highlights are marks, their colour, and when the city's stops leave the map.
final class TripMarksTests: XCTestCase {
  private func decode(_ json: String) throws -> [WireSemanticHighlight] {
    try JSONDecoder().decode([WireSemanticHighlight].self, from: Data(json.utf8))
  }

  private func context(_ highlights: [WireSemanticHighlight]) -> WireTransitContext {
    WireTransitContext(routes: [], stops: [], highlights: highlights)
  }

  private let trip = ##"""
  [{"id":"l","kind":"planLeg","points":[[121.5,25.0],[121.6,25.1]],"colorIndex":0},
   {"id":"a","kind":"planStop","points":[[121.5,25.0]],"label":"公館","colorIndex":1},
   {"id":"b","kind":"planStop","points":[[121.6,25.1]],"label":"","colorIndex":1,"colour":"#e3002c"},
   {"id":"s","kind":"planStart","points":[[121.49,25.0]],"selected":true},
   {"id":"d","kind":"planDestination","points":[[121.61,25.1]]}]
  """##

  func testMarksInTripOrderWithTheirRidesColour() throws {
    let marks = TripMark.marks(try decode(trip), palette: ["#000001", "#000002"])
    XCTAssertEqual(marks.map(\.kind), ["planStop", "planStop", "planStart", "planDestination"])
    XCTAssertEqual(marks.map(\.label), ["公館", "", "", ""])
    XCTAssertEqual(marks[0].colorHex, "#000002")
    XCTAssertEqual(marks[1].colorHex, "#e3002c")
    XCTAssertEqual([marks[0].lon, marks[0].lat], [121.5, 25.0])
    XCTAssertEqual(marks.map(\.order), marks.map(\.order).sorted())
  }

  func testTheRidersOwnLocationHasNoRing() throws {
    let you = try decode(#"[{"id":"s","kind":"planStart","points":[[121.49,25.0]],"selected":false}]"#)
    XCTAssertEqual(TripMark.marks(you, palette: ["#000001"]), [])
  }

  func testMarksGoToNoOtherSource() throws {
    for h in try decode(trip) where h.isPlanMark { XCTAssertNil(HighlightSplit.source(h)) }
  }

  func testAWalkIsTheLegInTheSlotNoRideUses() throws {
    let legs = try decode(##"""
    [{"id":"w","kind":"planLeg","points":[],"colorIndex":4},
     {"id":"b","kind":"planLeg","points":[],"colorIndex":3},
     {"id":"t","kind":"planLeg","points":[],"colorIndex":4,"colour":"#e3002c"},
     {"id":"l","kind":"lane","points":[],"colorIndex":4}]
    """##)
    XCTAssertEqual(legs.map(\.isPlanWalk), [true, false, false, false])
  }

  func testTripOpen() throws {
    let all = try decode(trip)
    XCTAssertFalse(context([]).tripOpen)
    XCTAssertTrue(context([all[0]]).tripOpen) // a line
    XCTAssertTrue(context([all[3], all[4]]).tripOpen) // both ends, while it is planned
    XCTAssertFalse(context([all[4]]).tripOpen) // a destination alone: the stops around it help
  }
}
