// Counts the renderer's writes to its map sources: how often each source was replaced, and how many features its last write held.
// A source write makes MapLibre re-tile the whole source, so these counts show what an interaction rebuilt: the iOS renderer work asks that a selection
// leaves the catalog stops, the labels and unrelated routes and highlights alone. Diagnostics report the totals since the last reset
// (`transitSourceWrites`, as Android's TransitSourceWrites does), and InteractionProbe the writes inside one interaction window.
public struct SourceWrites: Equatable {
  /** Writes per source id. */
  public private(set) var writes: [String: Int] = [:]
  /** Features in each source's last write. */
  public private(set) var features: [String: Int] = [:]

  public init() {}

  public mutating func note(_ source: String, features count: Int) {
    writes[source, default: 0] += 1
    features[source] = count
  }

  public mutating func reset() {
    writes = [:]
    features = [:]
  }

  public var isEmpty: Bool { writes.isEmpty }

  /** One line, sources sorted: `id=writes(features in the last write)`, with the `tpbus-` prefix dropped. */
  public var summary: String {
    writes.keys.sorted().map { id in
      let name = id.hasPrefix("tpbus-") ? String(id.dropFirst(6)) : id
      return "\(name)=\(writes[id]!)(\(features[id] ?? 0))"
    }.joined(separator: " ")
  }
}
