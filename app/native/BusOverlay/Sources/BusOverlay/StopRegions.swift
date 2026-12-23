// The stop catalogs of the areas outside Greater Taipei (renderer contract §17): which of them the map needs, which to keep, and how they
// join the city's catalog into the one set of sides the base stop layer draws. Pure; the host reads the files (StopCatalogLoader).
import Foundation

/** The scheduled regions' boxes (`public/geo/sched/regions.json`), read for the ones in view. */
public struct StopRegions {
  /** Below this zoom no stop shows (StopLOD.firstZoom), so none is read. */
  public static let minZoom = StopLOD.firstZoom - 0.5
  /** As the page asks for its regions (src/core/sched-regions.ts REGION_VIEW_MAX, REGION_VIEW_MIN_OVERLAP), so what is drawn can be opened (contract §17). */
  public static let viewMax = 3
  public static let viewMinOverlap = 0.2

  struct Region {
    let id: String
    let bbox: [Double] // [west, south, east, north]
  }

  let regions: [Region]

  /** The rows with an id and a four-number box; none for a file that is not `sched-regions/1`. */
  public init(data: Data?) {
    guard let data, let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          obj["format"] as? String == "sched-regions/1", let list = obj["regions"] as? [[String: Any]] else { regions = []; return }
    regions = list.compactMap { r in
      guard let id = r["id"] as? String, !id.isEmpty, let b = (r["bbox"] as? [NSNumber])?.map(\.doubleValue), b.count == 4 else { return nil }
      return Region(id: id, bbox: b)
    }
  }

  public var isEmpty: Bool { regions.isEmpty }

  /** A region's catalog file, without its extension (src/core/stop-catalog.ts regionCatalogFile). */
  public static func file(of region: String) -> String { "stops-\(region)" }

  /**
   * The regions to draw for the view, at most `viewMax`: the one under the view's centre, then those whose box covers at least
   * `viewMinOverlap` of the view, the most overlapped first (src/core/sched-regions.ts regionsInView; tests/fixtures/renderer/region-view.json
   * checks both).
   */
  public func inView(west: Double, south: Double, east: Double, north: Double, zoom: Double) -> [String] {
    guard zoom >= Self.minZoom else { return [] }
    let cx = (west + east) / 2, cy = (south + north) / 2
    let area = max((east - west) * (north - south), 1e-12)
    let met: [(id: String, centre: Bool, overlap: Double, at: Int)] = regions.enumerated().map { i, r in
      let ow = min(r.bbox[2], east) - max(r.bbox[0], west), oh = min(r.bbox[3], north) - max(r.bbox[1], south)
      return (r.id, r.bbox[0] <= cx && cx <= r.bbox[2] && r.bbox[1] <= cy && cy <= r.bbox[3], ow > 0 && oh > 0 ? ow * oh / area : 0, i)
    }
    return met.filter { $0.centre || $0.overlap >= Self.viewMinOverlap }
      .sorted { a, b in
        if a.centre != b.centre { return a.centre }
        return a.overlap != b.overlap ? a.overlap > b.overlap : a.at < b.at
      }
      .prefix(Self.viewMax).map(\.id)
  }

  /** The most region sides kept at once, beside the city's: about the three largest regions a view can meet. */
  public static let maxSides = 20000

  /**
   * Least-recently-viewed bookkeeping: `order` (oldest first) with `wanted` moved to the end, and what to drop, oldest first, so the kept
   * regions have at most `maxSides` sides. A wanted region is never dropped.
   */
  public static func keep(_ order: [String], wanted: [String], sides: [String: Int], maxSides: Int = maxSides) -> (order: [String], dropped: [String]) {
    let next = order.filter { !wanted.contains($0) } + wanted
    var total = next.reduce(0) { $0 + (sides[$1] ?? 0) }
    var dropped: [String] = []
    for id in next where total > maxSides && !wanted.contains(id) {
      total -= sides[id] ?? 0
      dropped.append(id)
    }
    return (next.filter { !dropped.contains($0) }, dropped)
  }
}

/**
 * Which regions' catalogs are loaded, in view and being read: the bookkeeping of the iOS StopCatalogLoader. One read at a time; what
 * changes meanwhile (another view, another language) is looked at when it ends, so no read's result is put over a newer one's.
 */
public struct StopShelf {
  /** One read: the features in `language`, with the `wanted` regions; what is loaded already is `order`. */
  public struct Job: Equatable {
    public let language: String
    public let wanted: [String]
    public let order: [String]
  }

  /** The loaded regions, the least recently viewed first. */
  public private(set) var order: [String] = []
  private var language: String
  private var inView: [String] = []
  /** The language of the last read; nil before the first. */
  private var built: String?
  /** Regions without a readable file: not tried again. */
  private var unreadable = Set<String>()
  private var running: Job?

  public var isReading: Bool { running != nil }

  public init(language: String) { self.language = language }

  public mutating func setLanguage(_ l: String) { language = l }

  /** The map came to rest over these regions. */
  public mutating func setView(_ regions: [String]) {
    inView = regions
    touch()
  }

  /** The read to start now, if one is needed and none runs. */
  public mutating func next() -> Job? {
    let wanted = inView.filter { !unreadable.contains($0) }
    guard running == nil, built != language || wanted.contains(where: { !order.contains($0) }) else { return nil }
    running = Job(language: language, wanted: wanted, order: order)
    return running
  }

  /** The read ended with these regions loaded (StopRegions.keep), and these files unreadable. */
  public mutating func finish(order: [String], failed: [String]) {
    built = running?.language
    running = nil
    self.order = order
    unreadable.formUnion(failed)
    touch()
  }

  private mutating func touch() { order = order.filter { !inView.contains($0) } + inView.filter(order.contains) }
}

public extension StopCatalog {
  /**
   * The catalogs as one, each side once. A later catalog's row for a side replaces an earlier one's, in its position: a region's file has
   * every side of a place it adds a kerb to, with the place as it is grouped then.
   */
  static func merged(_ catalogs: [StopCatalog]) -> StopCatalog {
    guard catalogs.count > 1 else { return catalogs.first ?? StopCatalog(version: "", sides: []) }
    var sides: [Side] = [], at: [String: Int] = [:]
    let count = catalogs.reduce(0) { $0 + $1.sides.count }
    sides.reserveCapacity(count)
    at.reserveCapacity(count)
    for s in catalogs.lazy.flatMap(\.sides) {
      if let i = at[s.locationId] {
        sides[i] = s
      } else {
        at[s.locationId] = sides.count
        sides.append(s)
      }
    }
    return StopCatalog(version: catalogs.map(\.version).joined(separator: "+"), sides: sides)
  }
}
