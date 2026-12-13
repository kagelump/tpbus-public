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

  /** Your stop, the selected one and the ride destination (inside its ring) keep a fixed size: `plain` is the dot's at that zoom. */
  static func focusOr(_ plain: Double, selected: Double, context: Double, destination: Double) -> [Any] {
    ["case", ["==", ["get", "isSelected"], 1], selected, ["==", ["get", "isContext"], 1], context,
     ["==", ["get", "isRideDestination"], 1], destination, plain]
  }
  /** The route stop dot's `circle-radius` and `circle-stroke-width` (style JSON, for NSExpression(mglJSONObject:)). */
  public static var radiusExpression: [Any] {
    (["interpolate", ["linear"], ["zoom"]] as [Any]) + dotRadius.flatMap { d -> [Any] in [d.zoom, focusOr(d.radius, selected: 8.5, context: 7, destination: 5)] }
  }
  public static var ringExpression: [Any] {
    (["interpolate", ["linear"], ["zoom"]] as [Any]) + dotRing.flatMap { d -> [Any] in [d.zoom, focusOr(d.width, selected: 2.5, context: 2.5, destination: 2.5)] }
  }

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

  /**
   * The zoom each route stop's name shows from, by occurrence key (StopLabels.occurrenceKey); `weights`: the stop catalog's, by location id. Always named: your stop, the selected stop, the stop
   * after each of them, the ride destination and each direction's first and last stop.
   */
  public static func nameZooms(routeStops stops: [WireStopPresentation], weights: [String: Double]?) -> [String: Double] {
    var ends: [String: (first: Int, last: Int)] = [:]
    // The stop after your stop and after the selected one: the next a rider passes, the one they look for (a busier stop nearby would
    // otherwise take its place, and your stop's own spacing rules it out).
    var nextAfterFocus: Set<String> = []
    for s in stops {
      guard let o = s.routeOccurrence else { continue }
      let k = "\(o.routeId):\(o.direction)"
      let e = ends[k]
      ends[k] = (min(e?.first ?? o.occurrence, o.occurrence), max(e?.last ?? o.occurrence, o.occurrence))
      if (o.isContext ?? false) || (o.isSelected ?? false) {
        nextAfterFocus.insert(StopLabels.occurrenceKey(routeId: o.routeId, direction: o.direction, occurrence: o.occurrence + 1))
      }
    }
    let lod = stops.compactMap { s -> Stop? in
      guard let o = s.routeOccurrence, s.coordinate.count == 2 else { return nil }
      let e = ends["\(o.routeId):\(o.direction)"]
      let key = StopLabels.occurrenceKey(routeId: o.routeId, direction: o.direction, occurrence: o.occurrence)
      let always = (o.isSelected ?? false) || (o.isContext ?? false) || (o.isRideDestination ?? false) || (o.isTerminal ?? false)
        || o.occurrence == e?.first || o.occurrence == e?.last || nextAfterFocus.contains(key)
      return Stop(
        key: key,
        lon: s.coordinate[0], lat: s.coordinate[1], weight: weights?[s.locationId] ?? s.weight ?? 0, occurrence: o.occurrence, always: always)
    }
    return nameZooms(lod)
  }

  /** A route stop as the route stops source holds it (NativeRendererController's `tpbus-route-stops`). */
  public struct Feature {
    public let lon: Double
    public let lat: Double
    public let attributes: [String: Any]
  }

  /**
   * The route stops source's features: each stop's name zoom and its sort key within a name layer (your stop and the selected one first,
   * then the other always-named stops, then the busiest). `named`: the occurrence keys a callout names, whose own label is left empty.
   */
  public static func features(_ stops: [WireStopPresentation], named: Set<String>, weights: [String: Double]?) -> [Feature] {
    let zooms = nameZooms(routeStops: stops, weights: weights)
    return stops.compactMap { s in
      guard let occ = s.routeOccurrence, s.coordinate.count == 2 else { return nil }
      let isSel = (occ.isSelected ?? false) ? 1 : 0
      let isCtx = (occ.isContext ?? false) ? 1 : 0
      let isDest = (occ.isRideDestination ?? false) ? 1 : 0
      let key = StopLabels.occurrenceKey(routeId: occ.routeId, direction: occ.direction, occurrence: occ.occurrence)
      let nameZoom = zooms[key] ?? allZoom
      let sortKey = isSel == 1 ? -1000.0 : (isCtx == 1 || isDest == 1) ? -500.0 : nameZoom == alwaysZoom ? -400.0
        : -(weights?[s.locationId] ?? s.weight ?? 0)
      return Feature(lon: s.coordinate[0], lat: s.coordinate[1], attributes: [
        "routeId": occ.routeId,
        "direction": occ.direction,
        "occurrence": occ.occurrence,
        "locationId": s.locationId,
        "label": named.contains(key) ? "" : s.label,
        "nameZoom": nameZoom,
        "sortKey": sortKey,
        "emphasized": (isSel == 1 || isCtx == 1) ? 1 : 0,
        "isContext": isCtx,
        "isSelected": isSel,
        "isRideDestination": isDest,
      ])
    }
  }

  /** The name layers' zooms, one map layer each: `alwaysZoom`, the tiers', then `allZoom`. */
  public static var nameLayerZooms: [Double] { [alwaysZoom] + tiers.map(\.zoom) + [allZoom] }
}
