@testable import BusOverlay
import XCTest

final class StopCatalogTests: XCTestCase {
  private let json = """
  {"version":"8b862a65","builtAt":1,"sides":[
    ["place:tpe:1","tpe:1",121.5000,25.03,"市政府","City Hall",5],
    ["place:tpe:1","tpe:2",121.5002,25.03,"市政府","City Hall",5],
    ["place:ntpc:9","ntpc:9",121.46,25.01,"板橋","",1],
    ["bad","row"],
    ["place:x","x","nope",25.0,"X","",0]
  ]}
  """

  func testReadsTheBuiltFileAndSkipsMalformedRows() throws {
    let catalog = try XCTUnwrap(StopCatalog(json: Data(json.utf8)))
    XCTAssertEqual(catalog.version, "8b862a65")
    XCTAssertEqual(catalog.sides.map(\.locationId), ["tpe:1", "tpe:2", "ntpc:9"])
    XCTAssertEqual(catalog.sides[0], StopCatalog.Side(placeId: "place:tpe:1", locationId: "tpe:1", lon: 121.5, lat: 25.03, name: "市政府", nameEn: "City Hall", weight: 5))
    XCTAssertNil(StopCatalog(json: Data("[[\"a\"]]".utf8))) // the old bare-array form has no version
  }

  func testBaseLabelsOncePerClusterInTheBasemapLanguage() throws {
    let catalog = try XCTUnwrap(StopCatalog(json: Data(json.utf8)))
    XCTAssertEqual(catalog.base(language: "zh-Hant").map(\.label), ["市政府", "", "板橋"])
    // English takes the English name, and keeps the Chinese one where the feed has none.
    XCTAssertEqual(catalog.base(language: "en").map(\.label), ["City Hall", "", "板橋"])
    XCTAssertEqual(catalog.base(language: "en").map(\.weight), [5, 5, 1])
  }
}
