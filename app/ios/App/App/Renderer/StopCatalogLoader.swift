// The stops the native map draws with nothing open (renderer contract §17): the city's catalog, and the catalogs of the scheduled regions
// the map has come to rest over. Reads the files and builds the map features off the main thread; the controller writes the result to
// the base stop source when `onChange` says it is new. No stop crosses the bridge. Main thread only, except the work on `queue`.
//
// A region is read once while it is kept. What is kept is bounded (StopRegions.keep), so a trip down the island does not add up. What to
// read and when is StopShelf's.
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
    let language: String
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
  private var shelf: StopShelf
  /** Read once, on `queue` with the city's catalog. */
  private var regions: StopRegions?
  private var city: StopCatalog?
  /** The catalogs of the shelf's regions. */
  private var loaded: [String: StopCatalog] = [:]
  private var revision = 0

  /** `language`: "zh" or "en" (`StopCatalog.base`). Starts reading the city's catalog. */
  init(language: String) {
    shelf = StopShelf(language: language)
    load()
  }

  func setLanguage(_ language: String) {
    shelf.setLanguage(language)
    load()
  }

  /** The map came to rest: the regions in view are read if they are not loaded, and are the last to be dropped. */
  func viewSettled() {
    guard let regions, let v = view?() else { return } // the first read ends with this
    shelf.setView(regions.inView(west: v.west, south: v.south, east: v.east, north: v.north, zoom: v.zoom))
    load()
  }

  /** Reads what is wanted and missing, drops what no longer fits, and builds the features. Nothing if that is done or under way. */
  private func load() {
    guard let job = shelf.next() else { return }
    let city = city, loaded = loaded, known = regions
    queue.async { [weak self] in
      let t0 = CFAbsoluteTimeGetCurrent()
      guard let cityNow = city ?? Self.readCity() else {
        NSLog("[tpbus] stop catalog: unreadable; no stops are drawn")
        return
      }
      let regions = known ?? StopRegions(data: Self.url("regions").flatMap { try? Data(contentsOf: $0) })
      var catalogs = loaded
      for id in job.wanted where catalogs[id] == nil { catalogs[id] = Self.read(Self.url(StopRegions.file(of: id))) }
      let failed = job.wanted.filter { catalogs[$0] == nil }
      let kept = StopRegions.keep(job.order, wanted: job.wanted.filter { catalogs[$0] != nil }, sides: catalogs.mapValues(\.sides.count))
      for id in kept.dropped { catalogs[id] = nil }
      let all = StopCatalog.merged([cityNow] + kept.order.compactMap { catalogs[$0] })
      let features = all.base(language: job.language).map(Self.feature)
      let weights = Dictionary(all.sides.map { ($0.locationId, $0.weight) }, uniquingKeysWith: max)
      let ms = Int((CFAbsoluteTimeGetCurrent() - t0) * 1000)
      let result = catalogs
      DispatchQueue.main.async {
        guard let self else { return }
        if !failed.isEmpty { NSLog("[tpbus] stop catalog: no readable stops for %@", failed.joined(separator: ",")) }
        self.city = cityNow
        self.regions = regions
        self.loaded = result
        self.shelf.finish(order: kept.order, failed: failed)
        self.revision += 1
        self.stops = Stops(revision: self.revision, language: job.language, features: features, weights: weights)
        NSLog("[tpbus] stop catalog: %d sides (%@) ready off main in %d ms; regions %@", all.sides.count, job.language, ms,
              kept.order.isEmpty ? "none" : kept.order.joined(separator: ","))
        self.viewSettled() // at launch, or after a move while this was read
        self.load() // another language meanwhile
        if !self.shelf.isReading { self.onChange?() } // else more is on its way: the map is filled once, with it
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
