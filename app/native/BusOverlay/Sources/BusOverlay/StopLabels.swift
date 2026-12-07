// Which boarding stops carry their place's name (Contract §6: the renderer decides label placement). Pure.
import Foundation

public enum StopLabels {
  /** Sides of one place closer than this share one label (a far side, across a wide junction, gets its own). */
  public static let clusterMetres = 60.0

  private static func rank(_ s: WireStopPresentation) -> Int {
    if s.selected == true { return 0 }
    switch s.role {
    case .focused: return 1
    case .relevant: return 2
    case .context: return 3
    }
  }

  /**
   * The indices of the stops (non-route stops only; route occurrences are labelled per occurrence) that carry a label: one per cluster
   * of a place's sides within `clusterMetres`, the best-ranked side leading (selected, then focused, relevant, context; then input order).
   * A place's other sides draw a marker only, so a place reads once instead of once per side. The open place (one with a selected side)
   * is not labelled at all: its callouts and the sheet name it, as the web stop view leaves it to its callout.
   */
  public static func labelled(_ stops: [WireStopPresentation], clusterMetres: Double = clusterMetres) -> Set<Int> {
    labelled(stops, clusterMetres: clusterMetres, neutral: false)
  }

  /**
   * `neutral`: as if nothing were open (every side unselected and in context), so the answer does not change when a stop opens. The base
   * stop layer (StopSplit) labels from it; the sides that do change look are drawn by the active layer, which uses the full rule.
   */
  static func labelled(_ stops: [WireStopPresentation], clusterMetres: Double = clusterMetres, neutral: Bool) -> Set<Int> {
    let rank: (WireStopPresentation) -> Int = neutral ? { _ in 3 } : Self.rank
    var byPlace: [String: [Int]] = [:]
    var order: [String] = []
    for (i, s) in stops.enumerated() where s.routeOccurrence == nil && s.coordinate.count == 2 && !s.label.isEmpty {
      if byPlace[s.placeId] == nil { order.append(s.placeId) }
      byPlace[s.placeId, default: []].append(i)
    }
    var out = Set<Int>()
    for place in order where neutral || !byPlace[place]!.contains(where: { stops[$0].selected == true }) {
      let members = byPlace[place]!.sorted { (rank(stops[$0]), $0) < (rank(stops[$1]), $1) }
      var leads: [Int] = []
      for i in members {
        let c = stops[i].coordinate
        let near = leads.contains { j in
          let d = stops[j].coordinate
          let dx = (c[0] - d[0]) * 111_320 * cos(c[1] * .pi / 180), dy = (c[1] - d[1]) * 111_320
          return dx * dx + dy * dy < clusterMetres * clusterMetres
        }
        if !near { leads.append(i) }
      }
      out.formUnion(leads)
    }
    return out
  }

  /** The key of a route stop occurrence ("routeId:direction:occurrence"). */
  public static func occurrenceKey(routeId: String, direction: Int, occurrence: Int) -> String {
    "\(routeId):\(direction):\(occurrence)"
  }

  /** Route stop occurrences a callout already names (its target): their own label is left out, so the stop is named once. */
  public static func routeStopsNamed(by callouts: [WireMapCallout]) -> Set<String> {
    Set(callouts.compactMap { c in
      guard let t = c.target, t.kind == "routeStop", let r = t.routeId, let d = t.direction, let o = t.occurrence else { return nil }
      return occurrenceKey(routeId: r, direction: d, occurrence: o)
    })
  }

}
