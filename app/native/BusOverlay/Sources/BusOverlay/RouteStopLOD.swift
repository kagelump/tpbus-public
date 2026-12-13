// How an open route's stops thin out as the map zooms out (route view). Close in, every stop is a white dot ringed in the route's colour
// with its name; further out the dots shrink to small white ticks inside the route line (so the line, not a chain of beads, carries the
// route), and only some stops keep their names: the route's ends, your stop, the selected one and the stop after each always, then the busiest stops, kept
// apart on screen so the names spread along the whole route instead of piling up at its start. Pure and deterministic, as StopLOD: each
// stop gets the zoom its name shows from once, when the route's stops change, so names do not flicker as the map pans.
import Foundation

public enum RouteStopLOD {
  /**
   * The name tiers, coarsest first: from `zoom` a stop's name shows if no stop already named (by an earlier tier, or always named) is
   * within `spacingPt` points of it at that zoom. Stops left after the last tier are named from `allZoom`, where label collision alone
   * decides, as before.
   */
  // A radius, not a label's width: label collision still keeps names apart. Simulator, 612 (54 stops, 天母 to 松山): 56/44/36 pt named 3
  // stops at zoom 11 and 12 by zoom 12, too few for a route that crosses the city; the route's names already win over the base map's.
  public static let tiers: [(zoom: Double, spacingPt: Double)] = [(11, 28), (12, 22), (13, 18)]
  public static let allZoom = 14.0
  /** The zoom an always-named stop (`Stop.always`) gets: below any zoom the map shows. */
  public static let alwaysZoom = 0.0

  /**
   * The plain dot's radius and ring width by zoom: a small white tick inside the 5 pt route line when zoomed out, the full ringed dot from
   * `fullDotZoom`. Your stop, the selected one and the ride destination keep their own fixed size.
   */
  public static let dotRadius: [(zoom: Double, radius: Double)] = [(11, 1.4), (12.5, 1.9), (fullDotZoom, 5)]
  public static let dotRing: [(zoom: Double, width: Double)] = [(12.5, 0), (fullDotZoom, 2.5)]
  public static let fullDotZoom = 14.5

  public struct Stop: Equatable {
    /** The occurrence's key (StopLabels.occurrenceKey). */
    public let key: String
    public let lon: Double
    public let lat: Double
    /** How busy the stop is (the stop catalog's weight: more routes, higher); 0 when unknown. */
    public let weight: Double
    /** Its place in the route: ties in weight go to the earlier stop. */
    public let occurrence: Int
    /** Named at every zoom: a route end, your stop, the selected stop, the stop after either, or the ride destination. */
    public let always: Bool
    public init(key: String, lon: Double, lat: Double, weight: Double, occurrence: Int, always: Bool) {
      self.key = key
      self.lon = lon
      self.lat = lat
      self.weight = weight
      self.occurrence = occurrence
      self.always = always
    }
  }

  /**
   * The zoom each stop's name shows from: `alwaysZoom`, a tier zoom or `allZoom`. Stops are taken busiest first (ties by occurrence, then
   * key), each tier keeping every stop an earlier tier named, so a name never disappears as the map zooms in.
   */
  public static func nameZooms(_ stops: [Stop]) -> [String: Double] {
    let kx = LaneStyle.mPerDeg * cos(25.03 * .pi / 180), ky = LaneStyle.mPerDeg
    var out: [String: Double] = [:]
    var kept: [Int] = []
    for (i, s) in stops.enumerated() where s.always {
      out[s.key] = alwaysZoom
      kept.append(i)
    }
    let order = stops.indices.filter { !stops[$0].always }.sorted { a, b in
      let x = stops[a], y = stops[b]
      if x.weight != y.weight { return x.weight > y.weight }
      if x.occurrence != y.occurrence { return x.occurrence < y.occurrence }
      return x.key < y.key
    }
    for tier in tiers {
      let spacing = tier.spacingPt * StopLOD.metresPerPt(zoom: tier.zoom)
      for i in order where out[stops[i].key] == nil {
        let clear = kept.allSatisfy { j in
          let ex = (stops[i].lon - stops[j].lon) * kx, ny = (stops[i].lat - stops[j].lat) * ky
          return ex * ex + ny * ny >= spacing * spacing
        }
        guard clear else { continue }
        out[stops[i].key] = tier.zoom
        kept.append(i)
      }
    }
    for s in stops where out[s.key] == nil { out[s.key] = allZoom }
    return out
  }

  /** The name layers' zooms, one map layer each: `alwaysZoom`, the tiers', then `allZoom`. */
  public static var nameLayerZooms: [Double] { [alwaysZoom] + tiers.map(\.zoom) + [allZoom] }
}
