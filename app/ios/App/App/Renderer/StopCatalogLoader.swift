// The stops the native map draws with nothing open (renderer contract §17): the city's catalog, and the catalogs of the scheduled regions
// the map has come to rest over. Reads the files and builds the map features off the main thread; the controller writes the result to
// the base stop source when `onChange` says it is new. No stop crosses the bridge. Main thread only, except the work on `queue`.
//
// A region is read once while it is kept. What is kept is bounded (StopRegions.keep), so a trip down the island does not add up.
import BusOverlay
import Foundation
import MapLibre

final class StopCatalogLoader {
  static let cityURL = Bundle.main.url(forResource: "stop-catalog", withExtension: "json")
  private static let folder = "public/geo/sched"
  /** The boot bundle's coach stops, island-wide: drawn from launch, as the page has them from launch. */
  private static let boot = "kl"

  /** What the base stop source should hold: its features in `language`, and each side's weight by location id (RouteStopLOD). */
  struct Stops {
    let revision: Int
    let features: [MLNShape]
    let weights: [String: Double]
  }

  private(set) var stops: Stops?
  /** `stops` is new. */
  var onChange: (() -> Void)?
  /** What the map shows now; nil while it has no size. */
  struct View { let west, south, east, north, zoom: Double }
  var view: (() -> View?)?

  private let queue = DispatchQueue(label: "org.hinoka.tpbus.stop-catalog", qos: .userInitiated)
  private var language: String
  /** Read once, on `queue` with the city's catalog. */
  private var regions: StopRegions?
  private var city: StopCatalog?
  private var loaded: [String: StopCatalog] = [:]
  /** The loaded regions, the least recently viewed first. */
  private var order: [String] = []
  /** Regions without a readable file: not tried again this session. */
  private var unreadable = Set<String>()
  /** Jobs started: only the newest one's result is used, as it was asked with everything the earlier ones were. */
  private var asked = 0
  private var inView: [String] = []

  /** `language`: "zh" or "en" (`StopCatalog.base`). Starts reading the city's catalog. */
  init(language: String) {
    self.language = language
    load()
  }

  func setLanguage(_ language: String) {
    guard language != self.language else { return }
    self.language = language
    load()
  }

  /** The map came to rest: the regions in view are read if they are not loaded, and are the last to be dropped. */
  func viewSettled() {
    guard let regions, let v = view?() else { return } // the first load ends with this
    let now = regions.inView(west: v.west, south: v.south, east: v.east, north: v.north, zoom: v.zoom).filter { !unreadable.contains($0) }
    guard now != inView else { return }
    inView = now
    if now.contains(where: { loaded[$0] == nil }) {
      load()
    } else {
      order = StopRegions.keep(order, wanted: now, sides: [:]).order
    }
  }

  /** Reads what is wanted and missing, drops what no longer fits, and builds the features. */
  private func load() {
    asked += 1
    let job = asked, language = language, city = city, loaded = loaded, order = order, wanted = inView, known = regions
    queue.async { [weak self] in
      let t0 = CFAbsoluteTimeGetCurrent()
      guard let cityNow = city ?? Self.readCity() else {
        NSLog("[tpbus] stop catalog: unreadable; no stops are drawn")
        return
      }
      let regions = known ?? StopRegions(data: Self.url("regions").flatMap { try? Data(contentsOf: $0) })
      var catalogs = loaded, failed: [String] = []
      for id in wanted where catalogs[id] == nil {
        if let c = Self.read(Self.url(StopRegions.file(of: id))) { catalogs[id] = c } else { failed.append(id) }
      }
      let kept = StopRegions.keep(order, wanted: wanted.filter { catalogs[$0] != nil }, sides: catalogs.mapValues(\.sides.count))
      for id in kept.dropped { catalogs[id] = nil }
      let all = StopCatalog.merged([cityNow] + kept.order.compactMap { catalogs[$0] })
      let features = all.base(language: language).map(Self.feature)
      let weights = Dictionary(all.sides.map { ($0.locationId, $0.weight) }, uniquingKeysWith: max)
      let ms = Int((CFAbsoluteTimeGetCurrent() - t0) * 1000)
      DispatchQueue.main.async {
        guard let self else { return }
        self.unreadable.formUnion(failed)
        if !failed.isEmpty { NSLog("[tpbus] stop catalog: no readable stops for %@", failed.joined(separator: ",")) }
        guard job == self.asked else { return }
        self.city = cityNow
        self.regions = regions
        self.loaded = catalogs
        self.order = kept.order
        self.stops = Stops(revision: job, features: features, weights: weights)
        NSLog("[tpbus] stop catalog: %d sides (%@) ready off main in %d ms; regions %@", all.sides.count, language, ms,
              kept.order.isEmpty ? "none" : kept.order.joined(separator: ","))
        self.viewSettled() // at launch, or after a move while this was read
        if job == self.asked { self.onChange?() } // else the regions in view are on their way: the map is filled once, with them
      }
    }
  }

  private static func url(_ name: String) -> URL? { Bundle.main.url(forResource: name, withExtension: "json", subdirectory: folder) }
  private static func read(_ url: URL?) -> StopCatalog? { url.flatMap { try? Data(contentsOf: $0) }.flatMap(StopCatalog.init(json:)) }
  private static func readCity() -> StopCatalog? {
    read(cityURL).map { city in read(url(StopRegions.file(of: boot))).map { .merged([city, $0]) } ?? city }
  }

  /** A side as the base stop layers read it. */
  static func feature(_ b: StopSplit.BaseStop) -> MLNShape {
    let f = MLNPointFeature()
    f.coordinate = CLLocationCoordinate2D(latitude: b.coordinate[1], longitude: b.coordinate[0])
    f.attributes = [
      "placeId": b.placeId, "locationId": b.locationId, "label": b.label, "sortKey": -b.weight, "dz": b.dotZoom, "lead": b.lead ? 1 : 0,
      "name": b.name, "nz": b.sideNameZoom ?? 0,
    ]
    return f
  }
}
