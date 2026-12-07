// The city's boarding sides in two map layers: a base layer that does not change when a stop opens, and a small active layer for the
// sides whose look does (the open place's coloured sides, focused and relevant ones). Pure.
//
// One stop open used to rebuild a single source of every side in the city (11,600 features) because two of them changed colour and all
// the others dimmed: about 130 ms of main thread on a Mac Simulator, several times that on an A13, while the web view's frames waited.
// Now the base source is rebuilt only when the places themselves change; a stop open replaces the active source (a handful of features),
// the base layers' filter (which sides the active layer draws instead) and the base layers' opacity (dimmed while a stop is open).
// With the bundled stop catalog (StopCatalog, contract §17) the base layer is built from the catalog once per language, and the context
// carries only the active sides.
import Foundation

public enum StopSplit {
  /** What the base layer draws of a side: nothing that depends on what is open. */
  public struct BaseStop: Equatable {
    public let placeId: String
    public let locationId: String
    public let coordinate: [Double]
    /** The place name if this side leads its cluster as if nothing were open, else empty (StopLabels). */
    public let label: String
    public let weight: Double
    /** The zoom this side's place shows its dot from (StopLOD), the same for every side of a place. */
    public let dotZoom: Double
    /** The side that draws its place's dot (its first side): zoomed out a place is one dot, not one per side. */
    public let lead: Bool
    /** The place's name, for a side `label` leaves unnamed. */
    public let name: String
    /**
     * A side `label` leaves unnamed shows the name too from this zoom (StopLOD.sideNameZooms), where it is far enough on screen from the
     * side that carries it to read as a stop of its own; nil never (or it is named already).
     */
    public let sideNameZoom: Double?
  }

  /** A side whose look depends on what is open: selected, coloured as a boarding side, or not in plain context. */
  public static func isActive(_ s: WireStopPresentation) -> Bool {
    s.routeOccurrence == nil && (s.selected == true || s.colorIndex != nil || s.role != .context)
  }

  /** The base layer's sides: every place side (not route occurrences), labelled as if nothing were open. */
  public static func base(_ stops: [WireStopPresentation]) -> [BaseStop] {
    let neutralLabels = StopLabels.labelled(stops, neutral: true)
    var places: [StopLOD.Place] = [], leads = Set<Int>(), placeIndex: [String: Int] = [:]
    for (i, s) in stops.enumerated() where s.routeOccurrence == nil && s.coordinate.count == 2 {
      if let k = placeIndex[s.placeId] {
        if (s.weight ?? 0) > places[k].weight {
          places[k] = StopLOD.Place(id: s.placeId, lon: places[k].lon, lat: places[k].lat, weight: s.weight ?? 0)
        }
      } else {
        placeIndex[s.placeId] = places.count
        places.append(StopLOD.Place(id: s.placeId, lon: s.coordinate[0], lat: s.coordinate[1], weight: s.weight ?? 0))
        leads.insert(i)
      }
    }
    let dotZoom = StopLOD.minZooms(places)
    // Each unnamed side's distance to the nearest named side of its place.
    var namedByPlace: [String: [[Double]]] = [:]
    for i in neutralLabels where stops[i].coordinate.count == 2 { namedByPlace[stops[i].placeId, default: []].append(stops[i].coordinate) }
    func sideNameZoom(_ i: Int) -> Double? {
      let s = stops[i]
      guard !neutralLabels.contains(i), !s.label.isEmpty, let named = namedByPlace[s.placeId] else { return nil }
      let k = cos(s.coordinate[1] * .pi / 180)
      let d = named.map { hypot(($0[0] - s.coordinate[0]) * LaneStyle.mPerDeg * k, ($0[1] - s.coordinate[1]) * LaneStyle.mPerDeg) }.min() ?? 0
      return StopLOD.sideNameZoom(apartMetres: d)
    }
    var out: [BaseStop] = []
    out.reserveCapacity(stops.count)
    for (i, s) in stops.enumerated() where s.routeOccurrence == nil && s.coordinate.count == 2 {
      out.append(BaseStop(placeId: s.placeId, locationId: s.locationId, coordinate: s.coordinate,
                          label: neutralLabels.contains(i) ? s.label : "", weight: s.weight ?? 0,
                          dotZoom: dotZoom[s.placeId] ?? StopLOD.allZoom, lead: leads.contains(i), name: s.label,
                          sideNameZoom: sideNameZoom(i)))
    }
    return out
  }

  /** The location ids the active layer draws, which the base layers leave out. */
  public static func activeLocationIds(_ stops: [WireStopPresentation]) -> [String] {
    stops.filter(isActive).map(\.locationId)
  }

  /** Whether a stop is open (a place side selected or focused): the base layer, all plain context then, recedes. */
  public static func anyOpen(_ stops: [WireStopPresentation]) -> Bool {
    stops.contains { $0.routeOccurrence == nil && ($0.selected == true || $0.role == .focused) }
  }
}
