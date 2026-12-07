import XCTest
@testable import BusOverlay

final class StopLODTests: XCTestCase {
  /** A place `east` metres east and `north` metres north of a point in Taipei. */
  private func place(_ id: String, east: Double, north: Double = 0, weight: Double) -> StopLOD.Place {
    StopLOD.Place(id: id, lon: 121.55 + east / (LaneStyle.mPerDeg * cos(25.03 * .pi / 180)), lat: 25.03 + north / LaneStyle.mPerDeg, weight: weight)
  }

  func testTheBusiestPlaceOfACrowdShowsFirstAndTheRestJoinAsTheMapZoomsIn() {
    let z11 = StopLOD.tiers[0].spacingPt * StopLOD.metresPerPt(zoom: 11) // about 550 m
    let z13 = StopLOD.tiers[2].spacingPt * StopLOD.metresPerPt(zoom: 13) // about 95 m
    let zooms = StopLOD.minZooms([
      place("quiet", east: 0, weight: 3),
      place("hub", east: 40, weight: 60),
      place("near", east: z13 * 1.5, weight: 5),
      place("far", east: z11 * 1.2, weight: 2),
    ])
    XCTAssertEqual(zooms["hub"], 11) // the busiest of the crowd
    XCTAssertEqual(zooms["far"], 11) // alone in its part of town: shown as early as the hub, however quiet
    XCTAssertEqual(zooms["near"], 13) // clear of the hub only at zoom 13's spacing
    XCTAssertEqual(zooms["quiet"], StopLOD.allZoom) // 40 m from the hub: only once every place shows
  }

  func testATierKeepsEveryPlaceAnEarlierTierShowedAndTiesGoByIdSoTheAnswerIsStable() {
    let ps = (0 ..< 400).map { (i: Int) -> StopLOD.Place in
      let east = Double(i % 20) * 80, north = Double(i / 20) * 80
      return place("p\(i)", east: east, north: north, weight: Double(i % 7))
    }
    let a = StopLOD.minZooms(ps), b = StopLOD.minZooms(ps.reversed())
    XCTAssertEqual(a, b)
    XCTAssertEqual(a.count, 400)
    // Fewer and fewer further out.
    let shown = StopLOD.tiers.map { t in a.values.filter { $0 <= t.zoom }.count }
    XCTAssertEqual(shown, shown.sorted())
    XCTAssertLessThan(shown[0], shown[2])
    XCTAssertGreaterThan(shown[0], 0)
  }

  func testASideSharingItsPlacesNameShowsItOnceFarEnoughFromTheNamedSideOnScreen() {
    XCTAssertEqual(StopLOD.sideNameZoom(apartMetres: 55), 17) // not at zoom 16, where a place's names would double up across the city
    XCTAssertEqual(StopLOD.sideNameZoom(apartMetres: 30), 17)
    XCTAssertEqual(StopLOD.sideNameZoom(apartMetres: 15), 18) // the two sides of a stop across a street
    XCTAssertEqual(StopLOD.sideNameZoom(apartMetres: 7), 19)
    XCTAssertNil(StopLOD.sideNameZoom(apartMetres: 4)) // one stop on screen at any zoom
    XCTAssertNil(StopLOD.sideNameZoom(apartMetres: 0))
  }

  func testBaseStopsDrawOneDotPerPlaceFromItsFirstSide() {
    func side(_ place: String, _ loc: String, _ east: Double, _ w: Double) -> WireStopPresentation {
      let p = self.place(place, east: east, weight: w)
      return WireStopPresentation(placeId: place, locationId: loc, coordinate: [p.lon, p.lat], label: place, secondaryLabel: nil,
                                  role: .context, weight: w, bearingDeg: nil, colorIndex: nil, selected: nil, routeOccurrence: nil)
    }
    let base = StopSplit.base([side("A", "a1", 0, 9), side("A", "a2", 30, 9), side("B", "b1", 2000, 1)])
    XCTAssertEqual(base.map(\.lead), [true, false, true])
    XCTAssertEqual(base[0].dotZoom, base[1].dotZoom)
    XCTAssertEqual(base.map(\.dotZoom), [11, 11, 11])
    // a2 shares A's name (30 m from a1), and shows it from zoom 17.
    XCTAssertEqual(base.map(\.label), ["A", "", "B"])
    XCTAssertEqual(base.map(\.sideNameZoom), [nil, 17, nil])
    XCTAssertEqual(base[1].name, "A")
  }
}
