@testable import BusOverlay
import XCTest

final class SourceInputsTests: XCTestCase {
  private func hl(_ id: String, _ kind: String, points: Int = 2, polygon: Int? = nil, selected: Bool? = nil) -> WireSemanticHighlight {
    WireSemanticHighlight(
      id: id, kind: kind, points: Array(repeating: [121.5, 25.0], count: points),
      polygon: polygon.map { Array(repeating: [121.5, 25.0], count: $0) }, colorIndex: 0, selected: selected
    )
  }

  func testWritesFirstThenOnlyOnChangeAndAgainAfterAReset() {
    var inputs = SourceInputs()
    XCTAssertTrue(inputs.changed("a", [1, 2]))
    XCTAssertFalse(inputs.changed("a", [1, 2]))
    XCTAssertTrue(inputs.changed("a", [1, 3]))
    // Empty is an input like any other: the first empty write goes out, the next is skipped.
    XCTAssertTrue(inputs.changed("b", [Int]()))
    XCTAssertFalse(inputs.changed("b", [Int]()))
    // Another type under the same source counts as a change.
    XCTAssertTrue(inputs.changed("a", "x"))
    inputs.reset()
    XCTAssertTrue(inputs.changed("b", [Int]()))
  }

  func testRoutesEachKindToTheSourceTheControllerBuildsItInto() {
    XCTAssertEqual(HighlightSplit.source(hl("1", "lane")), .lanes)
    XCTAssertEqual(HighlightSplit.source(hl("2", "bay")), .bays)
    XCTAssertEqual(HighlightSplit.source(hl("3", "nextBus")), .nextBus)
    XCTAssertEqual(HighlightSplit.source(hl("4", "approach")), .rideAhead)
    XCTAssertEqual(HighlightSplit.source(hl("5", "island", polygon: 4)), .islands)
    XCTAssertEqual(HighlightSplit.source(hl("6", "boardingArea", polygon: 4)), .polygons)
    XCTAssertEqual(HighlightSplit.source(hl("7", "crossing")), .lines)
    // A boarding area without a usable ring or line draws nothing.
    XCTAssertNil(HighlightSplit.source(hl("8", "boardingArea", points: 1, polygon: 2)))
  }

  func testASideSwitchChangesOnlyTheSourcesWhoseHighlightsChanged() {
    let lane = hl("lane", "lane", selected: true)
    let bay = hl("bay", "bay")
    let before = HighlightSplit.split([lane, bay, hl("board", "boardingArea", polygon: 4, selected: true)])
    let after = HighlightSplit.split([hl("lane", "lane", selected: false), bay, hl("board", "boardingArea", polygon: 4, selected: false)])
    XCTAssertEqual(before.count, HighlightSplit.Source.allCases.count)
    var inputs = SourceInputs()
    for s in HighlightSplit.Source.allCases { _ = inputs.changed(s.rawValue, before[s]!) }
    let rewritten = HighlightSplit.Source.allCases.filter { inputs.changed($0.rawValue, after[$0]!) }
    XCTAssertEqual(rewritten, [.polygons, .lanes])
  }
}
