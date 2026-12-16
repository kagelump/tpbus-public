// The app's road shapes (public/geo/route-shapes*.json, the files the page loads), held by the renderer so a route line can arrive as a
// shape reference (WireRouteShapeRef) instead of its points (renderer contract §17). Mirrors src/core/predictor/roadshapes.ts
// (decodePattern, routeShapeToken) and src/data/routeshapes.ts (mergeLearned). Built off the main thread, then used on main.
import Foundation

public final class RouteShapeStore {
  struct Pattern {
    let h: Int64
    let p: [Int32]
    let s: [Int32]
    let token: String
  }

  /** Per key, the shapes the page may be using: the learned one (once the page has laid it over), then the base one. */
  private var patterns: [String: [Pattern]] = [:]
  private var decoded: [String: [[Double]]] = [:]
  private var metres: [String: [Double]] = [:]

  public var count: Int { patterns.count }

  /**
   * `bases` (one city per file), each with the `overlays` pattern of the same key, stop hash and stop count as an alternative, as
   * `mergeLearned` lays it over. The page lays an overlay over only once it has loaded, so either shape may be the one it references; the
   * token says which. A file that is not a `{ v: 1, patterns }` bundle is skipped.
   */
  public convenience init(bases: [Data], overlays: [Data] = []) {
    self.init()
    add(Self.batch(bases: bases, overlays: overlays))
  }

  public init() {}

  /** More sources' shapes, parsed (the slow part) off the main thread by `batch`, then laid in on main by `add`. */
  public struct Batch {
    fileprivate let bases: [[String: Pattern]]
    fileprivate let overlays: [[String: Pattern]]
    public var count: Int { bases.reduce(0) { $0 + $1.count } }
  }

  public static func batch(bases: [Data], overlays: [Data] = []) -> Batch {
    Batch(bases: bases.map(parse), overlays: overlays.map(parse))
  }

  /**
   * Lays a batch in: its bases replace the keys they hold, then its overlays join the base of the same key as `init` describes. With
   * `onlySource`, keys of any other source are skipped, so a later file never replaces (or drops the learned shape of) a key read before.
   */
  public func add(_ batch: Batch, onlySource: String? = nil) {
    let keep = { (k: String) in onlySource == nil || Self.source(ofKey: k) == onlySource }
    for b in batch.bases {
      // The decoded caches are keyed by token as well, so an entry of a replaced shape is never read for its successor.
      for (k, e) in b where keep(k) { patterns[k] = [e] }
    }
    for o in batch.overlays {
      for (k, e) in o where keep(k) {
        if let b = patterns[k]?.last, b.h == e.h, b.s.count == e.s.count { patterns[k] = [e, b] }
      }
    }
  }

  // ── Which file holds which source ─────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * The source a `public/geo` road-shape file holds (its name without `.json`), as src/services/geo-bundles.ts names them:
   * `route-shapes` is Taipei (`tpe`), `route-shapes-<source>` another source, `route-shapes-learned[-<source>]` that source's learned
   * overlay. Nil for any other name.
   */
  public static func source(ofFile name: String) -> (source: String, learned: Bool)? {
    if name == "route-shapes" { return ("tpe", false) }
    if name == "route-shapes-learned" { return ("tpe", true) }
    let learnedPrefix = "route-shapes-learned-", prefix = "route-shapes-"
    if name.hasPrefix(learnedPrefix) {
      let s = String(name.dropFirst(learnedPrefix.count))
      return s.isEmpty ? nil : (s, true)
    }
    guard name.hasPrefix(prefix) else { return nil }
    let s = String(name.dropFirst(prefix.count))
    return s.isEmpty || s.contains("-") || s == "report" ? nil : (s, false)
  }

  /** The source of a pattern key (`txg:R100:0` → `txg`): every key starts with its source, which names its file. */
  public static func source(ofKey key: String) -> String {
    String(key.prefix { $0 != ":" })
  }

  /** Whether a key is held at all (any token). */
  public func has(key: String) -> Bool {
    patterns[key] != nil
  }

  private static func ints(_ any: Any?) -> [Int32]? {
    guard let arr = any as? [NSNumber] else { return nil }
    return arr.map { Int32(truncatingIfNeeded: $0.int64Value) }
  }

  private static func parse(_ data: Data) -> [String: Pattern] {
    guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], (obj["v"] as? NSNumber)?.intValue == 1,
          let pats = obj["patterns"] as? [String: Any] else { return [:] }
    var out: [String: Pattern] = [:]
    out.reserveCapacity(pats.count)
    for (k, v) in pats {
      guard let e = v as? [String: Any], let h = (e["h"] as? NSNumber)?.int64Value, let p = ints(e["p"]), let s = ints(e["s"]) else { continue }
      out[k] = Pattern(h: h, p: p, s: s, token: token(p: p, s: s))
    }
    return out
  }

  /** FNV-1a (32-bit, hex) over the point and stop-vertex integers, each as a 32-bit two's-complement value: `routeShapeToken`. */
  public static func token(p: [Int32], s: [Int32]) -> String {
    var h: UInt32 = 0x811C_9DC5
    func mix(_ v: Int32) { h = (h ^ UInt32(bitPattern: v)) &* 0x0100_0193 }
    mix(Int32(truncatingIfNeeded: p.count))
    mix(Int32(truncatingIfNeeded: s.count))
    for v in p { mix(v) }
    for v in s { mix(v) }
    return String(format: "%08x", h)
  }

  /** The tokens of the shapes held under `key`, the learned one first. */
  public func tokens(forKey key: String) -> [String] {
    patterns[key]?.map(\.token) ?? []
  }

  /**
   * The `[lon, lat]` points of a referenced stretch (vertices `fromVertex...toVertex`), or nil when the key is unknown, no shape under it
   * has the token (the page's shapes are not this copy) or the range is out of bounds.
   */
  public func coordinates(_ ref: WireRouteShapeRef) -> [[Double]]? {
    guard ref.fromVertex >= 0, ref.toVertex > ref.fromVertex,
          let pattern = patterns[ref.key]?.first(where: { $0.token == ref.token }) else { return nil }
    let cacheKey = "\(ref.key)#\(ref.token)"
    let all = decoded[cacheKey] ?? Self.decode(pattern)
    decoded[cacheKey] = all
    guard ref.toVertex < all.count else { return nil }
    return Array(all[ref.fromVertex ... ref.toVertex])
  }

  /**
   * A whole shape as a bus path: its `[lon, lat]` points and the metres along it at each, measured as `RouteShape` measures them (an
   * equirectangular frame at the first vertex, `Frame` in src/core/predictor/geo.ts), so the page's bus distances land on the same spots.
   * Nil when the key is unknown or no shape under it has the token.
   */
  public func path(key: String, token: String) -> (points: [[Double]], cumulativeMetres: [Double])? {
    guard let pattern = patterns[key]?.first(where: { $0.token == token }) else { return nil }
    let cacheKey = "\(key)#\(token)"
    let pts = decoded[cacheKey] ?? Self.decode(pattern)
    decoded[cacheKey] = pts
    guard pts.count >= 2 else { return nil }
    if let cum = metres[cacheKey] { return (pts, cum) }
    let cum = Self.cumulativeMetres(pts)
    metres[cacheKey] = cum
    return (pts, cum)
  }

  /** `RouteShape`'s `cum`: hypot of east/north metres in `Frame(lat0, lon0)` of the first point (kx = 111320 cos lat0, ky = 111320). */
  static func cumulativeMetres(_ pts: [[Double]]) -> [Double] {
    let lon0 = pts[0][0], lat0 = pts[0][1]
    let kx = 111_320 * cos(lat0 * Double.pi / 180), ky = 111_320.0
    var out = [Double](repeating: 0, count: pts.count)
    for i in 1 ..< pts.count {
      let dx = (pts[i][0] - lon0) * kx - (pts[i - 1][0] - lon0) * kx
      let dy = (pts[i][1] - lat0) * ky - (pts[i - 1][1] - lat0) * ky
      out[i] = out[i - 1] + (dx * dx + dy * dy).squareRoot()
    }
    return out
  }

  /** `decodePattern`: the first point absolute, then deltas, in 1e-5 degrees. */
  private static func decode(_ pattern: Pattern) -> [[Double]] {
    var pts: [[Double]] = []
    pts.reserveCapacity(pattern.p.count / 2)
    var lo: Int64 = 0, la: Int64 = 0
    var i = 0
    while i + 1 < pattern.p.count {
      lo += Int64(pattern.p[i])
      la += Int64(pattern.p[i + 1])
      pts.append([Double(lo) / 1e5, Double(la) / 1e5])
      i += 2
    }
    return pts
  }
}

/**
 * The scheduled regions' boxes and the road-shape sources each one shows (`public/geo/sched/regions.json`, built by the private
 * build_sched_regions.py): the renderer reads a region's shapes once the map settles over it, before a route there is opened.
 */
public struct RouteShapeRegions {
  struct Region {
    let bbox: [Double] // [west, south, east, north]
    let sources: [String]
  }

  let regions: [Region]

  /** Regions with a four-number bbox and at least one source; nothing (no regions) for a file that is not `sched-regions/1`. */
  public init(data: Data?) {
    guard let data, let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          obj["format"] as? String == "sched-regions/1", let list = obj["regions"] as? [[String: Any]] else { regions = []; return }
    regions = list.compactMap { r in
      guard let b = (r["bbox"] as? [NSNumber])?.map(\.doubleValue), b.count == 4,
            let s = r["sources"] as? [String], !s.isEmpty else { return nil }
      return Region(bbox: b, sources: s)
    }
  }

  public var isEmpty: Bool { regions.isEmpty }

  /** The sources of every region whose box holds the point, each once, in file order. */
  public func sources(lon: Double, lat: Double) -> [String] {
    var out: [String] = []
    for r in regions where lon >= r.bbox[0] && lat >= r.bbox[1] && lon <= r.bbox[2] && lat <= r.bbox[3] {
      for s in r.sources where !out.contains(s) { out.append(s) }
    }
    return out
  }
}
