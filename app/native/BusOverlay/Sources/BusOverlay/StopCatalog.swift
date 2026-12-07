// The city's boarding sides, shipped in the app bundle (stop-catalog.json, built from the seed by scripts/build-stop-catalog.mjs). The
// renderer draws the city's stops from it and reports `stopCatalog` at initialize, so the page sends only the few sides whose look depends
// on what is open (renderer contract §17). Pure.
import Foundation

public struct StopCatalog {
  public struct Side: Equatable {
    public let placeId: String
    public let locationId: String
    public let lon: Double
    public let lat: Double
    public let name: String
    public let nameEn: String
    public let weight: Double
  }

  /** Content hash written by the build: equal version, equal sides. */
  public let version: String
  public let sides: [Side]

  public init(version: String, sides: [Side]) {
    self.version = version
    self.sides = sides
  }

  /**
   * `{"version", "builtAt", "sides": [[placeId, locationId, lon, lat, name, nameEn, weight], ...]}` (src/core/stop-catalog.ts). A
   * malformed row is skipped. Nil when the data is not such an object.
   */
  public init?(json: Data) {
    guard let obj = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any],
          let version = obj["version"] as? String, let rows = obj["sides"] as? [[Any]] else { return nil }
    var out: [Side] = []
    out.reserveCapacity(rows.count)
    for r in rows where r.count >= 7 {
      guard let p = r[0] as? String, let l = r[1] as? String, let lon = (r[2] as? NSNumber)?.doubleValue,
            let lat = (r[3] as? NSNumber)?.doubleValue, let n = r[4] as? String, lon.isFinite, lat.isFinite else { continue }
      out.append(Side(placeId: p, locationId: l, lon: lon, lat: lat, name: n, nameEn: r[5] as? String ?? "",
                      weight: (r[6] as? NSNumber)?.doubleValue ?? 0))
    }
    self.version = version
    sides = out
  }

  /** The base stop layer's sides in a basemap language ("en…" takes the English name where there is one), labelled as if nothing were open. */
  public func base(language: String) -> [StopSplit.BaseStop] {
    let en = language.hasPrefix("en")
    let stops = sides.map { s in
      WireStopPresentation(placeId: s.placeId, locationId: s.locationId, coordinate: [s.lon, s.lat],
                           label: en && !s.nameEn.isEmpty ? s.nameEn : s.name, secondaryLabel: nil, role: .context,
                           weight: s.weight, bearingDeg: nil, colorIndex: nil, selected: nil, routeOccurrence: nil)
    }
    return StopSplit.base(stops)
  }
}
