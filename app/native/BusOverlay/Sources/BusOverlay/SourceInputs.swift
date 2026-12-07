// Per-channel apply for the renderer's map sources (#273): a source is written only when the inputs its features are built from changed.
// A map source write re-tiles the whole source, so rewriting unchanged or empty sources on every context change (a side switch rewrote
// all eight highlight sources, five of them empty) is work the selection does not need. `SourceInputs` remembers each source's last
// inputs; `HighlightSplit` routes each highlight to the source its features go to, as NativeRendererController builds them.

/** The last inputs written to each map source. Reset it whenever the sources are new or emptied (a style load): then every source is written. */
public struct SourceInputs {
  private var last: [String: any Equatable] = [:]

  public init() {}

  /** True, and remembers `inputs`, when the source has not been written since the last reset or its inputs differ from the last ones. */
  public mutating func changed<T: Equatable>(_ source: String, _ inputs: T) -> Bool {
    if let old = last[source] as? T, old == inputs { return false }
    last[source] = inputs
    return true
  }

  public mutating func reset() { last = [:] }
}

/** Which map source a highlight's features go to (NativeRendererController.syncTransitContextLayers). */
public enum HighlightSplit {
  public enum Source: String, CaseIterable {
    case polygons, lines, lanes, bays, islands, nextBus, rideAhead
  }

  public static func source(_ h: WireSemanticHighlight) -> Source? {
    switch h.kind {
    case "lane": return .lanes
    case "bay": return .bays
    case "nextBus": return .nextBus
    case "approach": return .rideAhead
    case "island": return .islands
    default:
      if let ring = h.polygon, ring.count >= 3 { return .polygons }
      return h.points.count >= 2 ? .lines : nil
    }
  }

  /** The highlights each source is built from, in context order; every source present, empty when none goes to it. */
  public static func split(_ highlights: [WireSemanticHighlight]) -> [Source: [WireSemanticHighlight]] {
    var out = Dictionary(uniqueKeysWithValues: Source.allCases.map { ($0, [WireSemanticHighlight]()) })
    for h in highlights {
      if let s = source(h) { out[s]!.append(h) }
    }
    return out
  }
}
