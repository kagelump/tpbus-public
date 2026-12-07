// The bus overlay itself: one Core Animation layer per bus over a native map, moved on every display frame the buses or the camera move.
// See README.md for the API, the payload and how it stays anchored to the map.
#if canImport(UIKit)
  import QuartzCore
  import UIKit

  /**
   * What the overlay needs from the map. The host adapts its map view (MLNMapView: `convert(_:toPointTo:)`, `zoomLevel`,
   * `centerCoordinate`), so the package does not link MapLibre.
   */
  public protocol BusOverlayMap: AnyObject {
    /** Where a coordinate is, in the map view's coordinates (the overlay view shares its frame), with the camera the map draws now. */
    func busOverlayPoint(lon: Double, lat: Double) -> CGPoint
    var busOverlayZoom: Double { get }
    var busOverlayCenterLat: Double { get }
  }

  /** The followed bus on one frame, for the host to put the camera on before the buses are placed (`BusOverlay.follow`). */
  public struct BusOverlayFix {
    public let id: String
    public let lon: Double
    public let lat: Double
    /** Degrees from north, along the path. */
    public let heading: Double
  }

  /** Counters since the last `takeStats()`, for the perf markers. */
  public struct BusOverlayStats {
    /** Motion steps (the cadence ticks) and layouts (every time the layers were placed, ticks and camera moves both). */
    public var steps = 0
    public var layouts = 0
    /** Buses placed on screen in the last layout. */
    public var onScreen = 0
    /** Buses known (in the last tracks message, plus those fading out). */
    public var buses = 0
    /** Main-thread time inside the overlay, ms. */
    public var ms = 0.0
  }

  public final class BusOverlay {
    /** Add this above the map view with the same frame (it takes no touches), below anything that should cover the buses. */
    public let view: UIView
    /** Device clock, epoch ms: the clock the tracks' times are on (JS Date.now()). */
    public var clock: () -> Double = { Date().timeIntervalSince1970 * 1000 }
    /** A cap on the motion steps per second (the app's ride profiles: Smart Follow 12, low-power 8); nil: the cadence alone decides. */
    public var maxHz: Double? {
      didSet {
        currentInterval = nil
        configureLink()
      }
    }

    private weak var map: BusOverlayMap?
    private var paths: [String: BusPath] = [:]
    private var buses: [String: Bus] = [:]
    private var order: [String] = []
    private var bands = BusBands.default
    private var link: CADisplayLink?
    private var lastStep: Double?
    private var enabled = true
    private var hiddenByZoom = false
    private var stats = BusOverlayStats()
    private var probes: [(lon: Double, lat: Double, layer: CALayer)] = []
    private var following: (id: String, apply: (BusOverlayFix) -> Void)?
    private var inFollow = false
    private var observers: [NSObjectProtocol] = []

    private final class Bus {
      let layer = CALayer()
      var track: BusTrack
      var path: BusPath
      var colour: UInt32
      var fixT: Double
      var role: String?
      var off: (Double, Double)?
      var smooth = BusSmoother()
      var leaving = false
      var lon = 0.0, lat = 0.0, heading = 0.0
      var placed = false
      // what the layer shows now, so a layout only touches what changed
      var shownColour: UInt32?
      var shownRadius = -1.0
      var shownAlpha: Float = -1
      init(track: BusTrack, path: BusPath, colour: UInt32, fixT: Double) {
        self.track = track
        self.path = path
        self.colour = colour
        self.fixT = fixT
        layer.isHidden = true
        layer.borderColor = UIColor(white: 1, alpha: BusStyle.strokeAlpha).cgColor
        layer.borderWidth = BusStyle.strokeWidth
      }
    }

    public init(map: BusOverlayMap) {
      self.map = map
      view = UIView()
      view.isUserInteractionEnabled = false
      view.backgroundColor = .clear
      view.layer.masksToBounds = true
      view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      let c = NotificationCenter.default
      observers.append(c.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
        self?.link?.isPaused = true
      })
      observers.append(c.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
        self?.lastStep = nil // re-anchor: never replay the time spent in the background
        self?.wake()
      })
    }

    deinit {
      link?.invalidate()
      observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    // MARK: API

    /** Paths the tracks refer to (`kind: "paths"`). Replaces paths with the same id; others are kept. */
    public func setPaths(json: Data) throws { try setPaths(JSONDecoder().decode(BusPathsMessage.self, from: json)) }

    public func setPaths(_ m: BusPathsMessage) throws {
      guard m.v == busTrackVersion else { throw BusWireError.version(m.v) }
      guard m.kind == "paths" else { throw BusWireError.kind(m.kind) }
      for p in m.paths { paths[p.id] = try BusPath(p) }
    }

    /** Every bus to draw now (`kind: "tracks"`). A bus missing from it fades out where it is; one whose path is unknown is skipped. */
    public func setTracks(json: Data) throws { try setTracks(JSONDecoder().decode(BusTracksMessage.self, from: json)) }

    public func setTracks(_ m: BusTracksMessage) throws {
      guard m.v == busTrackVersion else { throw BusWireError.version(m.v) }
      guard m.kind == "tracks" else { throw BusWireError.kind(m.kind) }
      let t0 = CACurrentMediaTime()
      bands = m.bands ?? .default
      var seen = Set<String>()
      for w in m.buses {
        guard let path = paths[w.path] else { continue }
        let track = try BusTrack(at: m.at, t: w.t, s: w.s, v: w.v, brk: w.brk ?? [])
        seen.insert(w.id)
        let colour = BusStyle.rgb(w.colour)
        if let b = buses[w.id] {
          if b.path != path { b.smooth.reanchor() } // another route or direction: place it afresh
          b.track = track
          b.path = path
          b.colour = colour
          b.fixT = w.fixT
          b.smooth.newTrack()
          b.leaving = false
          b.role = w.role
          b.off = w.off.flatMap { $0.count == 2 ? ($0[0], $0[1]) : nil }
        } else {
          let b = Bus(track: track, path: path, colour: colour, fixT: w.fixT)
          b.role = w.role
          b.off = w.off.flatMap { $0.count == 2 ? ($0[0], $0[1]) : nil }
          buses[w.id] = b
          view.layer.addSublayer(b.layer)
        }
      }
      for (id, b) in buses where !seen.contains(id) { b.leaving = true }
      order = buses.keys.sorted()
      stats.ms += (CACurrentMediaTime() - t0) * 1000
      wake()
    }

    /** Off: nothing drawn, no display link. On: drawn again from the tracks it has. */
    public var isEnabled: Bool {
      get { enabled }
      set {
        enabled = newValue
        view.isHidden = !newValue
        if newValue { lastStep = nil; wake() } else { link?.isPaused = true }
      }
    }

    /**
     * The map's camera changed for the frame it is about to draw: place the buses with it now, from the positions they already have (no
     * motion step), as the web layer redraws from the map's `render` event. Call it from the map's per-frame camera callback
     * (MLNMapViewDelegate `mapViewRegionIsChanging`, see README.md); calling it more often only costs a layout.
     */
    public func cameraDidChange() {
      guard enabled, !inFollow else { return }
      let t0 = CACurrentMediaTime()
      layout()
      stats.ms += (CACurrentMediaTime() - t0) * 1000
      if !hiddenByZoom, link?.isPaused ?? true { wake() } // back in the drawable zooms
    }

    /**
     * Follow one bus (nil: stop). On every step (about 30 Hz) the overlay moves the bus, hands it to `apply` (which must move the camera
     * synchronously, e.g. `setCenter(_:animated: false)`), then places every bus with that camera: the camera and the bus come from the
     * same step, so the bus does not shake on screen (docs/bus-follow-view-design.md, "One frame, one position").
     */
    public func follow(_ id: String?, apply: ((BusOverlayFix) -> Void)? = nil) {
      following = id.flatMap { i in apply.map { (i, $0) } }
      configureLink()
      wake()
    }

    /** Debug: rings drawn by the overlay at fixed coordinates, to compare with the same points drawn by the map (anchoring checks). */
    public func setProbes(_ coords: [(lon: Double, lat: Double)]) {
      probes.forEach { $0.layer.removeFromSuperlayer() }
      probes = coords.map { c in
        let l = CALayer()
        l.bounds = CGRect(x: 0, y: 0, width: 22, height: 22)
        l.cornerRadius = 11
        l.borderWidth = 2.5
        l.borderColor = UIColor.black.cgColor
        l.zPosition = 10
        view.layer.addSublayer(l)
        return (c.lon, c.lat, l)
      }
      layout()
    }

    /** Where the overlay last placed the probes, in view coordinates (debug). */
    public var probePoints: [CGPoint] { probes.map { $0.layer.position } }

    /** Where a bus is drawn now (nil: not known or not placed). */
    public func position(of id: String) -> (lon: Double, lat: Double)? {
      guard let b = buses[id], b.placed else { return nil }
      return (b.lon, b.lat)
    }

    /** The counters since the last call. */
    public func takeStats() -> BusOverlayStats {
      let s = stats
      stats = BusOverlayStats()
      stats.onScreen = s.onScreen
      stats.buses = s.buses
      return s
    }

    // MARK: Frames

    private final class LinkTarget {
      weak var owner: BusOverlay?
      init(_ o: BusOverlay) { owner = o }
      @objc func tick(_ l: CADisplayLink) { owner?.tick(l) }
    }

    private var currentInterval: Double?

    /** Starts (or resumes) the display link at the cadence the camera and the buses need, or stops it when nothing is drawn. */
    private func wake() {
      guard enabled, UIApplication.shared.applicationState != .background else { return }
      if link == nil {
        let l = CADisplayLink(target: LinkTarget(self), selector: #selector(LinkTarget.tick(_:)))
        l.add(to: .main, forMode: .common)
        link = l
      }
      configureLink()
      link?.isPaused = buses.isEmpty || (hiddenByZoom && following == nil)
    }

    private func configureLink() {
      guard let l = link, let map else { return }
      var ms = BusStyle.interval(zoom: map.busOverlayZoom, lat: map.busOverlayCenterLat, bands: bands, riding: following != nil)
      if let m = ms, let cap = maxHz, cap > 0 { ms = Swift.max(m, 1000 / cap) }
      guard ms != currentInterval else { return }
      currentInterval = ms
      guard let ms else { return }
      let fps = Float((1000 / ms).rounded())
      l.preferredFrameRateRange = CAFrameRateRange(minimum: Swift.max(1, fps / 2), maximum: fps, preferred: fps)
    }

    private func tick(_ l: CADisplayLink) {
      let t0 = CACurrentMediaTime()
      defer { stats.ms += (CACurrentMediaTime() - t0) * 1000 }
      step()
      if let f = following, let b = buses[f.id], b.placed, !b.leaving {
        inFollow = true // the camera callbacks this causes are covered by the layout below
        f.apply(BusOverlayFix(id: f.id, lon: b.lon, lat: b.lat, heading: b.heading))
        inFollow = false
      }
      layout()
      configureLink()
      if buses.isEmpty || (hiddenByZoom && following == nil) { l.isPaused = true }
    }

    /** Moves every bus along its track to now. */
    private func step() {
      let now = clock()
      var dt = lastStep.map { now - $0 } ?? 0
      if dt > BusSmoothing.gapMs || dt < 0 {
        for b in buses.values { b.smooth.reanchor() }
        dt = 0
      }
      lastStep = now
      stats.steps += 1
      var gone: [String] = []
      for (id, b) in buses {
        if b.leaving {
          if !b.smooth.leave(dtMs: dt) { gone.append(id) }
          continue
        }
        let p = b.track.at(now)
        let s = b.smooth.step(s: p.s, v: p.v, epoch: p.epoch, dtMs: dt)
        var at = b.path.point(at: s)
        if let (e, n) = b.off { (at.lon, at.lat) = offsetCoordinate(lon: at.lon, lat: at.lat, east: e, north: n) }
        b.lon = at.lon
        b.lat = at.lat
        b.heading = at.heading
        b.placed = true
      }
      for id in gone {
        buses[id]?.layer.removeFromSuperlayer()
        buses[id] = nil
      }
      if !gone.isEmpty { order = buses.keys.sorted() }
    }

    /** Places every bus layer at its position with the map's camera now. */
    private func layout() {
      guard let map else { return }
      stats.layouts += 1
      let z = map.busOverlayZoom
      let hide = z < bands.min && following == nil
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      defer { CATransaction.commit() }
      var moves: [Move] = probes.map { Move(layer: $0.layer, at: map.busOverlayPoint(lon: $0.lon, lat: $0.lat), visible: true) }
      if hide != hiddenByZoom {
        hiddenByZoom = hide
        for b in buses.values where !b.layer.isHidden { b.layer.isHidden = true }
      }
      stats.buses = buses.count
      if hide {
        stats.onScreen = 0
        place(moves)
        return
      }
      let r = BusStyle.dotRadius(z), now = clock(), bounds = view.bounds.insetBy(dx: -12, dy: -12)
      var onScreen = 0
      for id in order {
        guard let b = buses[id] else { continue }
        let alpha = b.smooth.fade.clamped01 * (b.role == "passed" ? BusStyle.passedAlpha : 1)
        let pt = b.placed && alpha > 0 ? map.busOverlayPoint(lon: b.lon, lat: b.lat) : CGPoint(x: -1e6, y: -1e6)
        let visible = bounds.contains(pt) && pt.x.isFinite && pt.y.isFinite
        moves.append(Move(layer: b.layer, at: pt, visible: visible))
        guard visible else { continue }
        onScreen += 1
        let scale = b.role == "next" ? BusStyle.nextScale : b.role == "passed" ? BusStyle.passedScale : 1
        // The web dot is a circle of radius r stroked across its edge: half the stroke lies outside it.
        let radius = ((r * scale + BusStyle.strokeWidth / 2) * 10).rounded() / 10
        if radius != b.shownRadius {
          b.layer.bounds = CGRect(x: 0, y: 0, width: radius * 2, height: radius * 2)
          b.layer.cornerRadius = radius
          b.shownRadius = radius
        }
        let colour = b.role == "next" ? BusStyle.approach : (now - b.fixT) / 1000 > BusStyle.staleS ? BusStyle.staleGrey : b.colour
        if colour != b.shownColour {
          b.layer.backgroundColor = UIColor(rgb: colour).cgColor
          b.layer.zPosition = b.role == "next" ? 1 : 0
          b.shownColour = colour
        }
        let a = Float(alpha)
        if a != b.shownAlpha {
          b.layer.opacity = a
          b.shownAlpha = a
        }
      }
      stats.onScreen = onScreen
      place(moves)
    }

    private struct Move {
      let layer: CALayer
      let at: CGPoint
      let visible: Bool
    }

    private func place(_ moves: [Move]) {
      for m in moves {
        if m.visible { m.layer.position = m.at }
        if m.layer.isHidden == m.visible { m.layer.isHidden = !m.visible }
      }
    }
  }

  private extension Double {
    var clamped01: Double { Swift.min(1, Swift.max(0, self)) }
  }

  private extension UIColor {
    convenience init(rgb: UInt32) {
      self.init(red: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255, blue: CGFloat(rgb & 255) / 255, alpha: 1)
    }
  }
#endif
