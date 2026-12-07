// How the city's stops thin out as the map zooms out (renderer contract §17, stop LOD). Close in, every boarding side is a marker with
// its name; further out each place is one small dot without a name, and fewer and fewer of them: the busiest places first, kept apart so
// a dense district does not turn into a blob while the suburbs empty. Pure and deterministic: each place gets the zoom its dot appears
// from, once, when the stops load, so nothing flickers as the map pans (label collision would thin them differently every frame).
import Foundation

public enum StopLOD {
  /**
   * The dot tiers, coarsest first: from `zoom` a place's dot shows if no busier place already shown is within `spacingPt` points of it
   * at that zoom. Places left after the last tier all show from `allZoom`.
   */
  public static let tiers: [(zoom: Double, spacingPt: Double)] = [(11, 22), (12, 16), (13, 11)]
  public static let allZoom = 13.5
  /** From here each side is a marker (rounded square, bus glyph, name), fading in over half a zoom as the place's dot fades out. */
  public static let markerZoom = 14.0
  /** Below this no stop shows (the first tier's dots fade in over the half zoom before it). */
  public static let firstZoom = 10.5

  /**
   * Zooms from which a side that shares its place's name (StopLabels: sides within 60 m share one) shows the name too: the first at which
   * it is `sideNameApartPt` points on screen from the named side. Bucketed so each bucket is one map layer.
   */
  public static let sideNameZooms: [Double] = [17, 18, 19]
  public static let sideNameApartPt = 45.0

  /** The first of `sideNameZooms` at which two sides `apartMetres` apart are `sideNameApartPt` apart on screen; nil if none. */
  public static func sideNameZoom(apartMetres d: Double) -> Double? {
    guard d > 0 else { return nil }
    return sideNameZooms.first { d / metresPerPt(zoom: $0) >= sideNameApartPt }
  }

  public struct Place: Equatable {
    public let id: String
    public let lon: Double
    public let lat: Double
    public let weight: Double
    public init(id: String, lon: Double, lat: Double, weight: Double) {
      self.id = id
      self.lon = lon
      self.lat = lat
      self.weight = weight
    }
  }

  /** Metres per point at zoom 0 (512 pt tiles) at Taipei's latitude (LaneStyle.metresToPt). */
  static func metresPerPt(zoom: Double) -> Double { LaneStyle.mppZ0 / pow(2, zoom) }

  /**
   * The zoom each place's dot shows from: one of the tier zooms or `allZoom`. Places are taken busiest first (ties by id), each tier
   * keeping every place an earlier tier kept, so a place never disappears as the map zooms in.
   */
  public static func minZooms(_ places: [Place]) -> [String: Double] {
    let order = places.indices.sorted { a, b in
      places[a].weight != places[b].weight ? places[a].weight > places[b].weight : places[a].id < places[b].id
    }
    let kx = LaneStyle.mPerDeg * cos(25.03 * .pi / 180), ky = LaneStyle.mPerDeg
    var out: [String: Double] = [:]
    var kept: [Int] = []
    for tier in tiers {
      let spacing = tier.spacingPt * metresPerPt(zoom: tier.zoom)
      // A grid of `spacing` cells: a neighbour within `spacing` is in this cell or one of the eight round it.
      var grid: [Int64: [Int]] = [:]
      func cell(_ i: Int) -> (Int64, Int64) {
        (Int64((places[i].lon * kx / spacing).rounded(.down)), Int64((places[i].lat * ky / spacing).rounded(.down)))
      }
      func key(_ c: (Int64, Int64)) -> Int64 { c.0 &* 1_000_003 &+ c.1 }
      for i in kept { grid[key(cell(i)), default: []].append(i) }
      for i in order where out[places[i].id] == nil {
        let c = cell(i)
        var clear = true
        search: for dx in -1 ... 1 {
          for dy in -1 ... 1 {
            for j in grid[key((c.0 + Int64(dx), c.1 + Int64(dy)))] ?? [] {
              let ex = (places[i].lon - places[j].lon) * kx, ny = (places[i].lat - places[j].lat) * ky
              if ex * ex + ny * ny < spacing * spacing {
                clear = false
                break search
              }
            }
          }
        }
        guard clear else { continue }
        out[places[i].id] = tier.zoom
        kept.append(i)
        grid[key(c), default: []].append(i)
      }
    }
    for p in places where out[p.id] == nil { out[p.id] = allZoom }
    return out
  }
}
