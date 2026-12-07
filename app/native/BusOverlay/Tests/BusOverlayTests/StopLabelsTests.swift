@testable import BusOverlay
import XCTest

final class StopLabelsTests: XCTestCase {
  private func stop(_ place: String, _ lid: String, _ lon: Double, _ lat: Double, role: WireTransitRole = .context, selected: Bool? = nil) -> WireStopPresentation {
    WireStopPresentation(placeId: place, locationId: lid, coordinate: [lon, lat], label: place, secondaryLabel: nil, role: role, weight: nil, bearingDeg: nil, colorIndex: nil, selected: selected, routeOccurrence: nil)
  }

  func testOneLabelPerClusterOfAPlacesSides() {
    let stops = [
      stop("A", "a1", 121.5000, 25.0300),
      stop("A", "a2", 121.5002, 25.0301), // ~22 m from a1: same cluster
      stop("A", "a3", 121.5010, 25.0300), // ~100 m: across the junction, its own label
      stop("B", "b1", 121.5001, 25.0300), // another place right beside A keeps its own name
    ]
    XCTAssertEqual(StopLabels.labelled(stops), [0, 2, 3])
  }

  func testTheFocusedSideLeadsItsClusterAndTheOpenPlaceIsLeftToItsCallouts() {
    let stops = [
      stop("A", "a1", 121.5000, 25.0300),
      stop("A", "a2", 121.5002, 25.0301, role: .relevant),
      stop("A", "a3", 121.5001, 25.0300, role: .focused),
      stop("B", "b1", 121.5100, 25.0300),
      stop("B", "b2", 121.5101, 25.0300, role: .focused, selected: true),
    ]
    XCTAssertEqual(StopLabels.labelled(stops), [2])
  }

  func testARouteStopNamedByACalloutIsNotLabelledAgain() throws {
    let json = #"[{"id":"route-stop:0:4","kind":"selectedStop","anchor":[121.55,25.03],"text":"A","emphasis":"selected","priority":120,"leader":false,"target":{"kind":"routeStop","routeId":"tpe:52","direction":0,"occurrence":4,"locationId":"l4"}},{"id":"board:l1","kind":"boardingSide","anchor":[121.55,25.03],"text":"to B","emphasis":"normal","priority":60,"leader":true,"target":{"kind":"stop","placeId":"p1","locationId":"l1"}}]"#
    let callouts = try JSONDecoder().decode([WireMapCallout].self, from: Data(json.utf8))
    XCTAssertEqual(StopLabels.routeStopsNamed(by: callouts), [StopLabels.occurrenceKey(routeId: "tpe:52", direction: 0, occurrence: 4)])
  }

}
