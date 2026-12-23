// Writes a trip's marks to the map, and gives their names new sides (TripNameSides) when the camera comes to rest or the sheet has moved.
// The web map does the same in backends/gl-js/plan-name-sides.ts (`PlanNames`).
import BusOverlay
import CoreLocation
import MapLibre
import UIKit

final class TripNames {
  /** How long the camera rests before names change sides. */
  private static let rest: TimeInterval = 0.12

  private weak var mapView: MLNMapView?
  /** The source holding the rider's own dot, a single point, or empty. */
  private let riderSource: String
  private let write: ([MLNShape]) -> Void
  private var marks: [TripMark] = []
  private var viewport: WireViewport?
  private var timer: Timer?

  /** A mark whatever its place in the trip or colour: a plan that updates keeps its names where they are. */
  private struct Key: Hashable {
    let label: String
    let lon, lat: Double
    init(_ m: TripMark) { (label, lon, lat) = (m.label, m.lon, m.lat) }
  }

  /** The sides last chosen; nil inside: none is free, so the name is left out. */
  private var sides: [Key: TripNameSides.Side?] = [:]

  init(mapView: MLNMapView, riderSource: String, write: @escaping ([MLNShape]) -> Void) {
    self.mapView = mapView
    self.riderSource = riderSource
    self.write = write
  }

  deinit { timer?.invalidate() }

  func set(_ marks: [TripMark]) {
    self.marks = marks
    draw()
    settle()
  }

  func viewportChanged(_ vp: WireViewport) {
    viewport = vp
    settle()
  }

  /** The camera is moving: its end calls `settle`. */
  func cameraMoves() {
    timer?.invalidate()
    timer = nil
  }

  /** Place the names again, once things rest. */
  func settle() {
    cameraMoves()
    guard marks.contains(where: { !$0.label.isEmpty }) else { return }
    let t = Timer(timeInterval: Self.rest, repeats: false) { [weak self] _ in self?.place() }
    RunLoop.main.add(t, forMode: .common)
    timer = t
  }

  private func place() {
    guard let mapView, let style = mapView.style, let viewport else { return }
    let size = mapView.bounds.size
    let screen = TripNameSides.Rect(x0: 0, y0: 0, x1: size.width, y1: size.height)
    let rects = viewport.inputExclusionRects.map { TripNameSides.Rect(x0: $0.x, y0: $0.y, x1: $0.x + $0.width, y1: $0.y + $0.height) }
    // An open menu or dialog takes every touch, so where the sheet lies is not known: the viewport comes again when it closes.
    if rects.contains(where: { $0.x0 <= 0 && $0.y0 <= 0 && $0.x1 >= screen.x1 - 1 && $0.y1 >= screen.y1 - 1 }) { return }
    let point = { (c: CLLocationCoordinate2D) -> TripNameSides.Point in
      let p = mapView.convert(c, toPointTo: mapView)
      return .init(x: p.x, y: p.y)
    }
    let points = { (kinds: [String]) in
      self.marks.filter { kinds.contains($0.kind) }.map { point(CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon)) }
    }
    let named = marks.filter { $0.kind == "planStop" && !$0.label.isEmpty }
    let rider = (style.source(withIdentifier: riderSource) as? MLNShapeSource)?.shape as? MLNPointFeature
    let chosen = TripNameSides.place(
      named.map { .init(at: point(CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon)), name: $0.label) },
      .init(
        screen: screen, sheet: TripNameSides.sheet(among: rects, screen: screen), top: viewport.framingInsets.top,
        pins: points(["planDestination"]), rings: points(["planStop", "planStart"]), you: rider.map { point($0.coordinate) }
      )
    )
    let next = Dictionary(zip(named.map(Key.init), chosen), uniquingKeysWith: { a, b in a ?? b })
    guard next != sides else { return } // a source write re-tiles it
    sides = next
    draw()
  }

  /** Until the camera has rested, a new mark's name takes the first side. */
  private func draw() {
    write(TripMarkLayers.shapes(marks) { self.sides[Key($0)] ?? TripNameSides.first })
  }
}
