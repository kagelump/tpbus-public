// The journey planner's marks on the map (contract §22): the stops the shown option uses, the start's ring and the destination's pin.
// Pure: which highlights are marks and what each draws. The layers are the app's (Renderer/TripMarkLayers.swift); the web map draws the
// same from backends/gl-js/plan-marks-layer.ts.
import Foundation

public struct TripMark: Equatable {
  public let kind: String
  public let lon: Double
  public let lat: Double
  /** A stop's name, or empty. */
  public let label: String
  /** Its ride's colour: a train line's own, else the palette's. */
  public let colorHex: String
  /** Its place in the trip: names are placed in this order. */
  public let order: Int

  /** The marks among a context's highlights. A start sent unselected is the rider's own location, which has its own dot: not drawn. */
  public static func marks(_ highlights: [WireSemanticHighlight], palette: [String]) -> [TripMark] {
    highlights.enumerated().compactMap { i, h in
      guard h.isPlanMark, let at = h.points.first, at.count == 2, !(h.kind == "planStart" && h.selected == false) else { return nil }
      let n = palette.count
      let slot = n == 0 ? "#000000" : palette[(((h.colorIndex ?? 0) % n) + n) % n]
      return TripMark(kind: h.kind, lon: at[0], lat: at[1], label: h.label ?? "", colorHex: h.lineHex ?? slot, order: i)
    }
  }
}

extension WireSemanticHighlight {
  public var isPlanMark: Bool { kind == "planStop" || kind == "planStart" || kind == "planDestination" }

  /** A walk of the trip: the palette slot no ride uses (PLAN_WALK_COLOR in renderer-api/index.ts). */
  public var isPlanWalk: Bool { kind == "planLeg" && colorIndex == 4 && lineHex == nil }
}

extension WireTransitContext {
  /**
   * Whether a trip is on the map: a line of it, or both its ends while it is planned (`tripOpen` in renderer-api/index.ts). The map then
   * shows the trip's own stops and none of the city's.
   */
  public var tripOpen: Bool {
    let kinds = Set(highlights.map(\.kind))
    return kinds.contains("planLeg") || (kinds.contains("planStart") && kinds.contains("planDestination"))
  }
}
