// Decoupled native TransitOverlay (Renderer Contract §7):
// Owns high-frequency moving elements (distant bus dots, close-up 2.5D projected vehicle quads in normal power /
// flat schematic buses in Low Power Mode, route badges, focused next-bus chips, and 1-Hz signal countdown pills)
// completely outside MLNMapView redraws. Stationary basemap redraws from vehicle motion or countdowns = 0.
import BusOverlay
import MapLibre
import QuartzCore
import UIKit

final class TransitOverlayView: UIView {
  private weak var mapView: MLNMapView?
  private let fleet: FleetStore
  private let clock: AnchoredClock
  private var appearance: WireAppearanceTokens
  private var preferences: WireRenderingPreferences
  private var profile: WireRenderProfile
  private var signals: [WireSignalHead] = []

  private var displayLink: CADisplayLink?
  private var currentLinkFps: Float = 0
  /** At rest (FleetCadence): when the camera last changed, the last motion step's time and anchors, and the fastest bus between steps. */
  private var lastCameraChange: CFTimeInterval = 0
  private var lastMotionAt: CFTimeInterval = 0
  private var lastLinkStep: CFTimeInterval = 0
  private var lastMotionAnchors: [String: CGPoint] = [:]
  private var cameraChangedSinceMotion = true
  private var restSpeedPtPerS: Double?
  /** Following a bus (the ride, a remote follow): its camera eases every few hundred ms, and the followed bus keeps the full rate between. */
  var followingBus = false {
    didSet { if followingBus != oldValue { updateLinkState() } }
  }
  private var isBackgrounded = false
  private var lastRideDiag: CFTimeInterval = 0
  private var lastVehicles: [EvaluatedVehicle] = []
  private var presentedAnchors: [String: CGPoint] = [:]
  /** Tap radius per drawn bus body (half its on-screen length, at least the dot's 24 pt). */
  private var hitRadius: [String: CGFloat] = [:]
  /** Route badges placed this pass (screen rects): a later, lower-ranked bus drops its badge rather than overlap one. */
  private var placedBadges: [CGRect] = []

  // Layer pools keyed by vehicle / signal ID
  private var vehicleLayers: [String: VehicleNode] = [:]
  private var signalLayers: [String: CATextLayer] = [:]
  private var observers: [NSObjectProtocol] = []
  /** The stop view's lane chevrons: under the buses, moved with the same camera and held still by the same power and visibility state. */
  let chevrons: LaneChevronView
  /**
   * The moving end of the route view's next-bus line: from the bus to where the map's `nextBus` line starts (the first stop ahead), as
   * the web map drew the whole line (bus-layer.ts drawApproach: a 9 pt white casing under 6 pt in the selection colour), below the buses.
   */
  private let approachCasing = CAShapeLayer()
  private let approachLine = CAShapeLayer()
  private var suspended = false

  // Optional diagnostics counters (lightweight integer increments)
  private(set) var overlayFrames = 0
  private(set) var motionTicks = 0
  private(set) var visibleVehicleCount = 0

  /** A close-up bus: its visible faces (BusModel), painted back to front with Core Graphics into a layer sized to the bus. */
  private final class BusBodyLayer: CALayer {
    /** Faces in bus-local points (anchor at 0, 0), and the local point at the layer's top-left. */
    var faces: [BusFace] = []
    var origin = CGPoint.zero
    var bodyColor = UIColor.gray
    private static let skirt = UIColor(red: 0x2D / 255, green: 0x33 / 255, blue: 0x3B / 255, alpha: 1)
    private static let glass = UIColor(red: 0x23 / 255, green: 0x2B / 255, blue: 0x34 / 255, alpha: 1)
    private static let roof = UIColor(red: 0xE9 / 255, green: 0xEC / 255, blue: 0xEF / 255, alpha: 1)

    override init() {
      super.init()
      needsDisplayOnBoundsChange = true
    }

    override init(layer: Any) { super.init(layer: layer) }

    @available(*, unavailable)
    required init?(coder _: NSCoder) { fatalError("init(coder:) not supported") }

    override func draw(in ctx: CGContext) {
      ctx.translateBy(x: -origin.x, y: -origin.y)
      ctx.setLineJoin(.round)
      for f in faces {
        guard let first = f.points.first else { continue }
        let base: UIColor
        switch f.paint {
        case .body: base = bodyColor
        case .skirt: base = Self.skirt
        case .glass: base = Self.glass
        case .roof: base = Self.roof
        }
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 1
        base.getRed(&r, green: &g, blue: &b, alpha: &a)
        let k = CGFloat(f.shade)
        ctx.setFillColor(red: min(1, r * k), green: min(1, g * k), blue: min(1, b * k), alpha: a)
        ctx.beginPath()
        ctx.move(to: CGPoint(x: first.x, y: first.y))
        for p in f.points.dropFirst() { ctx.addLine(to: CGPoint(x: p.x, y: p.y)) }
        ctx.closePath()
        ctx.fillPath()
      }
    }
  }

  /**
   * A bus's route number as a map label: bold text in the bus's colour with a white halo, as the map's own labels, not a filled pill (owner,
   * 2026-12-01: the pill drew the eye more than the bus). Redrawn only when its text, colour or size changes.
   */
  private final class BusLabelLayer: CALayer {
    static let haloPt: CGFloat = 2
    private var line: CTLine?
    /** The same text in white, stroked for the halo (Core Text strokes in the text's own colour). */
    private var halo: CTLine?
    private var descent: CGFloat = 0
    private(set) var fontSize: CGFloat = 0

    override init() {
      super.init()
      needsDisplayOnBoundsChange = true
    }

    override init(layer: Any) { super.init(layer: layer) }

    @available(*, unavailable)
    required init?(coder _: NSCoder) { fatalError("init(coder:) not supported") }

    /** The text and its colour; the layer is resized to fit them with the halo. */
    func set(text: String, color: UIColor, fontSize: CGFloat) {
      self.fontSize = fontSize
      let font = UIFont.systemFont(ofSize: fontSize, weight: .bold)
      let l = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color]))
      halo = CTLineCreateWithAttributedString(
        NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: UIColor(white: 1, alpha: 0.92)])
      )
      var ascent: CGFloat = 0, desc: CGFloat = 0, leading: CGFloat = 0
      let width = CGFloat(CTLineGetTypographicBounds(l, &ascent, &desc, &leading))
      line = l
      descent = desc
      bounds = CGRect(x: 0, y: 0, width: ceil(width + 2 * Self.haloPt), height: ceil(ascent + desc + 2 * Self.haloPt))
      setNeedsDisplay()
    }

    override func draw(in ctx: CGContext) {
      guard let line, let halo else { return }
      // Core Text draws y-up; this layer's context is y-down.
      ctx.translateBy(x: 0, y: bounds.height)
      ctx.scaleBy(x: 1, y: -1)
      ctx.textMatrix = .identity
      ctx.textPosition = CGPoint(x: Self.haloPt, y: Self.haloPt + descent)
      ctx.setLineJoin(.round)
      ctx.setLineWidth(2 * Self.haloPt)
      ctx.setTextDrawingMode(.stroke)
      CTLineDraw(halo, ctx)
      ctx.textPosition = CGPoint(x: Self.haloPt, y: Self.haloPt + descent)
      ctx.setTextDrawingMode(.fill)
      CTLineDraw(line, ctx)
    }
  }

  private final class VehicleNode {
    let root = CALayer()
    let dot = CALayer()
    let body = BusBodyLayer()
    let badge = BusLabelLayer()
    let chip = CATextLayer()
    var lastColor: UInt32?
    /** The far-out dot's fill, tracked apart from `lastColor` (the badge's): a bus first drawn close up must still fill its dot. */
    var dotColor: UInt32?
    var lastBadgeText: String?
    #if DEBUG
      /** Debug builds: seconds since the bus last reported, beside it. */
      let age = CATextLayer()
      var lastAge = -1
    #endif
    var lastChipText: String?
    var is3D = false

    init(scale: CGFloat) {
      root.zPosition = 2
      body.contentsScale = scale
      dot.borderColor = UIColor(white: 1, alpha: 0.92).cgColor
      dot.borderWidth = 1.25
      badge.contentsScale = scale
      chip.alignmentMode = .center
      chip.foregroundColor = UIColor.white.cgColor
      chip.backgroundColor = UIColor(red: 0.12, green: 0.16, blue: 0.22, alpha: 0.92).cgColor
      chip.cornerRadius = 6
      chip.masksToBounds = true
      chip.contentsScale = scale

      root.addSublayer(body)
      root.addSublayer(dot)
      root.addSublayer(badge)
      root.addSublayer(chip)
      #if DEBUG
        age.fontSize = 9
        age.alignmentMode = .left
        age.foregroundColor = UIColor(white: 0.1, alpha: 1).cgColor
        age.backgroundColor = UIColor(white: 1, alpha: 0.8).cgColor
        age.cornerRadius = 3
        age.masksToBounds = true
        age.contentsScale = scale
        age.anchorPoint = CGPoint(x: 0, y: 0.5)
        root.addSublayer(age)
      #endif
      hideAll()
    }

    func hideAll() {
      dot.isHidden = true
      body.isHidden = true
      badge.isHidden = true
      chip.isHidden = true
      #if DEBUG
        age.isHidden = true
      #endif
    }
  }

  private final class LinkProxy {
    weak var owner: TransitOverlayView?
    init(_ owner: TransitOverlayView) { self.owner = owner }
    @objc func onTick(_ link: CADisplayLink) { owner?.tick(link) }
  }

  init(
    mapView: MLNMapView,
    fleet: FleetStore,
    clock: AnchoredClock,
    appearance: WireAppearanceTokens,
    preferences: WireRenderingPreferences,
    profile: WireRenderProfile,
    lanePaletteHex: [String]
  ) {
    chevrons = LaneChevronView(map: mapView, paletteHex: lanePaletteHex)
    self.mapView = mapView
    self.fleet = fleet
    self.clock = clock
    self.appearance = appearance
    self.preferences = preferences
    self.profile = profile
    super.init(frame: mapView.bounds)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    layer.masksToBounds = true
    autoresizingMask = [.flexibleWidth, .flexibleHeight]
    insertSubview(chevrons, at: 0) // the bus layers (added to this view's own layer, with a zPosition) draw above it
    for (l, width, color) in [(approachCasing, 9.0, UIColor.white), (approachLine, 6.0, UIColor(red: 0xAD / 255, green: 0x48 / 255, blue: 0x0F / 255, alpha: 1))] {
      l.fillColor = nil
      l.strokeColor = color.cgColor
      l.lineWidth = width
      l.lineCap = .round
      l.lineJoin = .round
      l.zPosition = 1
      l.isHidden = true
      layer.addSublayer(l)
    }

    let nc = NotificationCenter.default
    observers.append(nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
      self?.isBackgrounded = true
      self?.pauseLink()
      self?.syncChevronMarch()
    })
    observers.append(nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
      self?.isBackgrounded = false
      self?.clock.reanchor()
      self?.fleet.reanchorClock()
      self?.stepAndProject(advanceMotion: true)
      self?.updateLinkState()
      self?.syncChevronMarch()
    })
    observers.append(nc.addObserver(forName: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
      self?.syncChevronMarch()
    })
    observers.append(nc.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
      self?.updateLinkState()
    })
    observers.append(nc.addObserver(forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: .main) { [weak self] _ in
      self?.stepAndProject(advanceMotion: false)
      self?.updateLinkState()
      self?.syncChevronMarch()
    })
    syncChevronMarch()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

  deinit {
    displayLink?.invalidate()
    observers.forEach { NotificationCenter.default.removeObserver($0) }
  }

  // MARK: - Updates

  func setConfig(appearance: WireAppearanceTokens, preferences: WireRenderingPreferences) {
    self.appearance = appearance
    self.preferences = preferences
    stepAndProject(advanceMotion: false)
    updateLinkState()
  }

  func setProfile(_ next: WireRenderProfile) {
    profile = next
    defer { syncChevronMarch() }
    let obscured = next.visibility == "obscured"
    isHidden = obscured
    if obscured {
      pauseLink()
    } else {
      stepAndProject(advanceMotion: false)
      updateLinkState()
    }
  }

  func setSignals(_ heads: [WireSignalHead]) {
    signals = heads
    stepAndProject(advanceMotion: false)
    updateLinkState()
  }

  func fleetDidUpdate() {
    stepAndProject(advanceMotion: true)
    updateLinkState()
  }

  func suspend() {
    suspended = true
    pauseLink()
    syncChevronMarch()
  }

  func resume() {
    suspended = false
    syncChevronMarch()
    clock.reanchor()
    fleet.reanchorClock()
    stepAndProject(advanceMotion: true)
    updateLinkState()
  }

  /** Reprojects already-evaluated positions synchronously with MLNMapView's current camera (0 motion ticks, 0 basemap redraws). */
  func cameraDidChange() {
    guard !isBackgrounded, profile.visibility != "obscured" else { return }
    lastCameraChange = CACurrentMediaTime()
    cameraChangedSinceMotion = true
    chevrons.cameraDidChange()
    projectAll(vehicles: lastVehicles, nowEpochMs: clock.nowEpochMs())
    updateLinkState()
  }

  func resetDiagnostics() {
    overlayFrames = 0
    motionTicks = 0
  }

  // MARK: - Local Touch-Time Hit Testing

  /** Called after every projection pass (motion tick or camera change): the renderer re-evaluates framing watches at rest. */
  var onProjected: (() -> Void)?
  /** Called after each bus motion step (the fleet store has moved its buses). */
  var onMotionStep: (() -> Void)?

  /** Where a vehicle was last drawn (pt, map coordinates), or nil when it is not on screen. */
  func anchor(forVehicle id: String) -> CGPoint? {
    presentedAnchors[id]
  }

  func hitTestVehicles(at point: CGPoint, maxRadiusPt: CGFloat = 24) -> [WireHitTarget] {
    guard !isHidden, !isBackgrounded else { return [] }
    var hits: [WireHitTarget] = []
    for (id, anchor) in presentedAnchors {
      let dist = hypot(point.x - anchor.x, point.y - anchor.y)
      if dist <= max(maxRadiusPt, hitRadius[id] ?? 0) {
        hits.append(.vehicle(id: id, distance: Double(dist)))
      }
    }
    return hits
  }

  // MARK: - Display Link & Adaptive Cadence

  /** The lane chevrons march only when the overlay is live and nothing asks for stillness or economy. */
  private func syncChevronMarch() {
    chevrons.marchAllowed = !isBackgrounded && !suspended && profile.visibility != "obscured" && !isEffectiveLowPower
      && !UIAccessibility.isReduceMotionEnabled
  }

  private var isEffectiveLowPower: Bool {
    profile.power == "low" || ProcessInfo.processInfo.isLowPowerModeEnabled
  }

  private func desiredHz() -> Float {
    guard !isBackgrounded, profile.visibility != "obscured", let map = mapView else { return 0 }
    let hasCountdowns = signals.contains { $0.showCountdown == true }
    let hasVehicles = fleet.totalTrackCount > 0 && map.zoomLevel >= appearance.minFleetZoom
    if !hasVehicles && !hasCountdowns { return 0 }
    if !hasVehicles && hasCountdowns { return 1 }

    var hz: Double
    if isEffectiveLowPower {
      hz = preferences.lowPowerFleetHz
    } else if lastVehicles.contains(where: { $0.role == .focused }) {
      hz = preferences.focusedFleetHz
    } else if map.zoomLevel < appearance.closeUpZoomThreshold {
      hz = min(preferences.contextFleetHz, 6)
    } else {
      hz = preferences.contextFleetHz
    }

    // At rest, only as often as the fastest bus on screen needs (FleetCadence); only a bus on screen fading counts (the scope's padded
    // edge fades buses off screen all the time).
    hz = FleetCadence.hz(
      cap: hz,
      secondsSinceCameraChange: CACurrentMediaTime() - lastCameraChange,
      followingBus: followingBus,
      fadingOnScreen: lastVehicles.contains { $0.fade > 0.02 && $0.fade < 0.98 && presentedAnchors[$0.id] != nil },
      fastestPtPerS: restSpeedPtPerS
    )

    // Adaptive thermal throttling
    switch ProcessInfo.processInfo.thermalState {
    case .serious: hz = min(hz, 10)
    case .critical: hz = min(hz, 4)
    default: break
    }
    return Float(max(1, hz))
  }

  private func pauseLink() {
    displayLink?.isPaused = true
  }

  private func updateLinkState() {
    let hz = desiredHz()
    if hz <= 0 {
      pauseLink()
      return
    }
    if displayLink == nil {
      let link = CADisplayLink(target: LinkProxy(self), selector: #selector(LinkProxy.onTick(_:)))
      link.add(to: .main, forMode: .common)
      displayLink = link
    }
    if abs(hz - currentLinkFps) > 0.25 {
      currentLinkFps = hz
      displayLink?.preferredFrameRateRange = CAFrameRateRange(minimum: max(1, hz * 0.5), maximum: hz, preferred: hz)
    }
    displayLink?.isPaused = false
  }

  private func tick(_ link: CADisplayLink) {
    guard !isBackgrounded, profile.visibility != "obscured" else {
      link.isPaused = true
      return
    }
    // Measured between the link's own frame times: a clock read later in the last tick would make a tick of a few ms skip every other frame.
    guard FleetCadence.stepDue(sinceLastStepS: link.timestamp - lastLinkStep, hz: Double(desiredHz())) else { return }
    lastLinkStep = link.timestamp
    stepAndProject(advanceMotion: true)
    updateLinkState()
  }

  // MARK: - Motion Step & Projection

  private func stepAndProject(advanceMotion: Bool) {
    let now = clock.nowEpochMs()
    if advanceMotion {
      lastVehicles = fleet.step(nowEpochMs: now, defaultColorHex: appearance.defaultVehicleColorHex)
      motionTicks += 1
      #if DEBUG
        MapDrawProbe.shared.noteTick()
      #endif
      onMotionStep?()
    }
    projectAll(vehicles: lastVehicles, nowEpochMs: now)
    if advanceMotion {
      // The buses' own speed on screen, measured only between two steps with the camera still (else the camera's motion counts).
      let t = CACurrentMediaTime()
      restSpeedPtPerS = cameraChangedSinceMotion
        ? nil : FleetCadence.fastestPtPerS(previous: lastMotionAnchors, current: presentedAnchors, dt: t - lastMotionAt)
      lastMotionAt = t
      lastMotionAnchors = presentedAnchors
      cameraChangedSinceMotion = false
    }
  }

  private func projectAll(vehicles: [EvaluatedVehicle], nowEpochMs: Double) {
    guard let map = mapView else { return }
    #if DEBUG
      let probeT0 = CACurrentMediaTime()
    #endif
    defer {
      #if DEBUG
        MapDrawProbe.shared.noteProject(ms: (CACurrentMediaTime() - probeT0) * 1000, buses: visibleVehicleCount)
      #endif
      onProjected?()
    }
    overlayFrames += 1
    let z = map.zoomLevel
    let pitchDeg = Double(map.camera.pitch)
    let lowPower = isEffectiveLowPower || profile.detail == "simplified"
    let closeUp = z >= appearance.closeUpZoomThreshold
    let showFleet = z >= appearance.minFleetZoom
    let visibleBounds = bounds.insetBy(dx: -28, dy: -28)
    let scale = UIScreen.main.scale

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    presentedAnchors.removeAll(keepingCapacity: true)
    hitRadius.removeAll(keepingCapacity: true)
    placedBadges.removeAll(keepingCapacity: true)
    var seenVehicles = Set<String>()
    var visibleCount = 0

    if showFleet {
      let dotR = dotRadius(zoom: z)
      // Focused, then relevant, then context buses (stable within a rank): the higher-ranked bus keeps its badge when two overlap.
      func rank(_ r: WireTransitRole) -> Int { r == .focused ? 0 : r == .relevant ? 1 : 2 }
      let ordered = vehicles.enumerated().sorted { (rank($0.element.role), $0.offset) < (rank($1.element.role), $1.offset) }.map(\.element)
      for v in ordered {
        seenVehicles.insert(v.id)
        let pt = map.convert(CLLocationCoordinate2D(latitude: v.lat, longitude: v.lon), toPointTo: map)
        let onScreen = pt.x.isFinite && pt.y.isFinite && visibleBounds.contains(pt) && v.fade > 0.01
        let node = vehicleLayers[v.id] ?? {
          let n = VehicleNode(scale: scale)
          vehicleLayers[v.id] = n
          layer.addSublayer(n.root)
          return n
        }()

        guard onScreen else {
          node.hideAll()
          continue
        }
        visibleCount += 1
        presentedAnchors[v.id] = pt
        // A muted bus (the stop view: not heading for the open stop) recedes: faint, under the rest, no label.
        let alpha = Float(v.fade * (v.passed ? 0.5 : 1.0) * (v.muted ? 0.4 : 1.0))
        node.root.opacity = alpha
        node.root.zPosition = v.role == .focused ? 6 : (v.role == .relevant ? 4 : (v.muted ? 1 : 2))

        // Close in, every bus is a body at twice life size (as the web canvas draws them): which way it faces and where it sits on the
        // road read at a glance, where a dot with a badge reads as a flag.
        // Further out, the buses that matter here (the focused one, the open route's) stay small flat buses rather than dots, as the web
        // route view's rectangles: which way they head is the point. The rest of the fleet is dots.
        if closeUp || v.role != .context {
          node.dot.isHidden = true
          renderVehicleBody(
            node: node, vehicle: v, anchor: pt, map: map, pitchDeg: pitchDeg, bearingDeg: map.direction,
            use3D: closeUp && !lowPower, minLengthPt: closeUp ? 0 : (v.role == .focused ? 24 : 18)
          )
        } else {
          node.body.isHidden = true
          let r = CGFloat(dotR * (v.role == .focused ? 1.4 : (v.passed ? 0.8 : 1.0)))
          node.dot.bounds = CGRect(x: 0, y: 0, width: r * 2, height: r * 2)
          node.dot.cornerRadius = r
          node.dot.position = pt
          if node.dotColor != v.colorRGB {
            node.dot.backgroundColor = uiColor(rgb: v.colorRGB).cgColor
            node.dotColor = v.colorRGB
          }
          node.dot.isHidden = false
          node.badge.isHidden = true
          node.chip.isHidden = true
        }
        #if DEBUG
          // Seconds since the bus last reported, just right of it (a close-up body is about half a hit radius wide).
          if let at = v.lastReportEpochMs {
            let secs = max(0, Int((nowEpochMs - at) / 1000))
            if secs != node.lastAge {
              let text = "\(secs)s"
              node.age.string = text
              node.age.bounds = CGRect(x: 0, y: 0, width: CGFloat(text.count) * 5.6 + 4, height: 11)
              node.lastAge = secs
            }
            let dx = node.dot.isHidden ? max(10, (hitRadius[v.id] ?? 20) * 0.45) : CGFloat(dotR) + 3
            node.age.position = CGPoint(x: pt.x + dx, y: pt.y)
            node.age.isHidden = false
          } else {
            node.age.isHidden = true
          }
        #endif
      }
    }
    visibleVehicleCount = visibleCount
    #if DEBUG
      if followingBus, CACurrentMediaTime() - lastRideDiag > 1 {
        lastRideDiag = CACurrentMediaTime()
        let foc = vehicles.filter { $0.role == .focused }
        let desc = foc.map { v -> String in
          let p = map.convert(CLLocationCoordinate2D(latitude: v.lat, longitude: v.lon), toPointTo: map)
          return "\(v.id) fade=\(String(format: "%.2f", v.fade)) pt=(\(Int(p.x)),\(Int(p.y))) drawn=\(presentedAnchors[v.id] != nil) body=\(vehicleLayers[v.id].map { !$0.body.isHidden } ?? false) alpha=\(vehicleLayers[v.id]?.root.opacity ?? -1)"
        }.joined(separator: "; ")
        NSLog("[tpbus] RIDEDIAG overlay hidden=\(isHidden) bounds=\(Int(bounds.width))x\(Int(bounds.height)) z=\(String(format: "%.2f", z)) pitch=\(Int(pitchDeg)) closeUp=\(closeUp) showFleet=\(showFleet) vehicles=\(vehicles.count) tracks=\(fleet.totalTrackCount) visible=\(visibleCount) focused=[\(desc)] now=\(Int(nowEpochMs))")
      }
    #endif
    drawApproachLink(vehicles: showFleet ? vehicles : [], map: map)

    // Clean up removed/expired vehicle nodes
    for (id, node) in vehicleLayers where !seenVehicles.contains(id) {
      node.root.removeFromSuperlayer()
      vehicleLayers.removeValue(forKey: id)
    }

    // Render 1-Hz signal countdown badges (binary shown vs not shown)
    let activeSignals = SignalClock.evaluate(signals, at: nowEpochMs).filter { $0.showCountdown }
    var seenSignals = Set<String>()
    for s in activeSignals {
      seenSignals.insert(s.id)
      let pt = map.convert(CLLocationCoordinate2D(latitude: s.lat, longitude: s.lon), toPointTo: map)
      let pill = signalLayers[s.id] ?? {
        let t = CATextLayer()
        t.fontSize = 10.5
        t.alignmentMode = .center
        t.foregroundColor = UIColor.white.cgColor
        t.cornerRadius = 7
        t.masksToBounds = true
        t.contentsScale = scale
        t.bounds = CGRect(x: 0, y: 0, width: 24, height: 15)
        t.zPosition = 5
        layer.addSublayer(t)
        signalLayers[s.id] = t
        return t
      }()
      guard pt.x.isFinite, pt.y.isFinite, visibleBounds.contains(pt) else {
        pill.isHidden = true
        continue
      }
      pill.isHidden = false
      // Text and colour only when they change: setting a CATextLayer's string re-rasterises it, and this runs at the fleet's rate.
      let text = "\(s.remainingSeconds)"
      if pill.string as? String != text { pill.string = text }
      // Just above the head image (NativeRendererController SignalHeadImage: 8 pt per lamp column plus 8, 22.5 pt tall or 30.5 with an
      // arrow row; centred on its anchor, or standing on it from the bottom left on a kerb post), so the count never covers the balls.
      let headW = CGFloat(max(3, s.lamps.count)) * 8 + 8, headH: CGFloat = s.lamps.isEmpty ? 22.5 : 30.5
      pill.position = s.kerbPost
        ? CGPoint(x: pt.x + headW / 2, y: pt.y - headH - 9)
        : CGPoint(x: pt.x, y: pt.y - headH / 2 - 9)
      if pill.name != s.state {
        pill.name = s.state
        switch s.state {
        case "green": pill.backgroundColor = UIColor(red: 0.13, green: 0.56, blue: 0.28, alpha: 0.94).cgColor
        case "amber": pill.backgroundColor = UIColor(red: 0.80, green: 0.52, blue: 0.05, alpha: 0.94).cgColor
        default: pill.backgroundColor = UIColor(red: 0.78, green: 0.18, blue: 0.18, alpha: 0.94).cgColor
        }
      }
    }
    for (id, pill) in signalLayers where !seenSignals.contains(id) {
      pill.removeFromSuperlayer()
      signalLayers.removeValue(forKey: id)
    }
  }

  private func renderVehicleBody(
    node: VehicleNode,
    vehicle v: EvaluatedVehicle,
    anchor: CGPoint,
    map: MLNMapView,
    pitchDeg: Double,
    bearingDeg: Double,
    use3D: Bool,
    minLengthPt: Double
  ) {
    // Linearise the projection at the bus: its anchor plus one metre east and north (three projections, however many faces).
    let e = offsetCoordinate(lon: v.lon, lat: v.lat, east: 1, north: 0)
    let n = offsetCoordinate(lon: v.lon, lat: v.lat, east: 0, north: 1)
    let ep = map.convert(CLLocationCoordinate2D(latitude: e.lat, longitude: e.lon), toPointTo: map)
    let np = map.convert(CLLocationCoordinate2D(latitude: n.lat, longitude: n.lon), toPointTo: map)
    // Bus-local (anchor at 0, 0): a bus that only moves keeps its drawing and its layer just moves; it is redrawn when its shape on
    // screen changes (heading, zoom, pitch, bearing), rounded to a quarter point.
    let projection = LocalProjection.from(
      anchor: (0, 0),
      eastPoint: (Double(ep.x - anchor.x), Double(ep.y - anchor.y)),
      northPoint: (Double(np.x - anchor.x), Double(np.y - anchor.y)),
      pitchDeg: use3D ? pitchDeg : 0
    )
    let lifeLengthPt = projection.pointsPerMetre * BusModel.lengthM
    let scale = max(BusModel.closeUpScale, lifeLengthPt > 0 ? minLengthPt / lifeLengthPt : 0) * (v.passed ? 0.8 : 1)
    let faces = BusModel.faces(
      parts: use3D ? BusModel.parts(scale: scale) : BusModel.flatParts(scale: scale),
      headingDeg: v.headingDeg,
      mapBearingDeg: bearingDeg,
      projection: projection
    ).map { f in
      BusFace(points: f.points.map { (x: ($0.x * 4).rounded() / 4, y: ($0.y * 4).rounded() / 4) }, shade: (f.shade * 50).rounded() / 50, paint: f.paint)
    }
    let xs = faces.flatMap { $0.points.map(\.x) }, ys = faces.flatMap { $0.points.map(\.y) }
    guard let x0 = xs.min(), let x1 = xs.max(), let y0 = ys.min(), let y1 = ys.max(), x1 - x0 < 2000, y1 - y0 < 2000 else {
      node.body.isHidden = true
      return
    }
    let baseColor = uiColor(rgb: v.colorRGB)
    let local = CGRect(x: x0, y: y0, width: max(1, x1 - x0), height: max(1, y1 - y0)).insetBy(dx: -1, dy: -1)
    node.body.frame = local.offsetBy(dx: anchor.x, dy: anchor.y)
    if node.body.faces != faces || node.body.bodyColor != baseColor || node.body.origin != local.origin {
      node.body.faces = faces
      node.body.origin = local.origin
      node.body.bodyColor = baseColor
      node.body.setNeedsDisplay()
      #if DEBUG
        MapDrawProbe.shared.noteBodyRedraw()
      #endif
    }
    node.body.isHidden = false
    hitRadius[v.id] = max(24, CGFloat(projection.pointsPerMetre * BusModel.lengthM * scale / 2))
    let rise = -CGFloat(y0)

    // Route label above vehicle
    // Away from close-up only the focused bus keeps its route label: the route view names one route already. A muted bus has none.
    let badgeText = !v.muted && (minLengthPt == 0 || v.role == .focused) ? v.label : ""
    if !badgeText.isEmpty {
      let fontSize = CGFloat(appearance.badgeFontSizePt)
      if node.lastBadgeText != badgeText || node.lastColor != v.colorRGB || node.badge.fontSize != fontSize {
        // A little darker than the body, so a light livery still reads as text on the pale map.
        node.badge.set(text: badgeText, color: Self.darken(baseColor, by: 0.22), fontSize: fontSize)
        node.lastBadgeText = badgeText
        node.lastColor = v.colorRGB
      }
      node.badge.position = CGPoint(x: anchor.x, y: anchor.y - rise - 11)
      let rect = node.badge.frame.insetBy(dx: -2, dy: -2)
      if v.role != .focused && placedBadges.contains(where: { $0.intersects(rect) }) {
        node.badge.isHidden = true
      } else {
        placedBadges.append(rect)
        node.badge.isHidden = false
      }
    } else {
      node.badge.isHidden = true
    }

    // Optional focused next-bus chip
    if v.role == .focused, let chipText = v.chipText, !chipText.isEmpty {
      if node.lastChipText != chipText {
        node.chip.string = chipText
        node.chip.fontSize = 11
        let width = max(44, CGFloat(chipText.count) * 8 + 14)
        node.chip.bounds = CGRect(x: 0, y: 0, width: width, height: 18)
        node.lastChipText = chipText
      }
      node.chip.position = CGPoint(x: anchor.x, y: anchor.y - rise - 32)
      node.chip.isHidden = false
    } else {
      node.chip.isHidden = true
    }
  }

  private func drawApproachLink(vehicles: [EvaluatedVehicle], map: MLNMapView) {
    guard let v = vehicles.first(where: { $0.role == .focused && $0.approachLink != nil }), let link = v.approachLink, v.fade > 0.01 else {
      approachCasing.isHidden = true
      approachLine.isHidden = true
      return
    }
    let path = CGMutablePath()
    for (i, p) in link.enumerated() {
      // The bus end at the drawn bus (which may sit off its path by its offset), the rest on the road.
      let pt = i == 0 ? presentedAnchors[v.id] ?? map.convert(CLLocationCoordinate2D(latitude: p[1], longitude: p[0]), toPointTo: map)
        : map.convert(CLLocationCoordinate2D(latitude: p[1], longitude: p[0]), toPointTo: map)
      guard pt.x.isFinite, pt.y.isFinite else { continue }
      if path.isEmpty { path.move(to: pt) } else { path.addLine(to: pt) }
    }
    for l in [approachCasing, approachLine] {
      l.path = path
      l.opacity = Float(v.fade)
      l.isHidden = false
    }
  }

  private func dotRadius(zoom z: Double) -> Double {
    let r = appearance.dotRadiusPt
    let c1 = min(1, max(0, (z - 11) / 4.5))
    let c2 = min(1, max(0, (z - 17) / 2))
    return r.minZoom + (r.midZoom - r.minZoom) * c1 + (r.closeZoom - r.midZoom) * c2
  }

  private func polygonPath(_ pts: [CGPoint]) -> CGPath {
    let p = CGMutablePath()
    p.addLines(between: pts)
    p.closeSubpath()
    return p
  }

  private func uiColor(rgb: UInt32) -> UIColor {
    UIColor(
      red: CGFloat((rgb >> 16) & 255) / 255,
      green: CGFloat((rgb >> 8) & 255) / 255,
      blue: CGFloat(rgb & 255) / 255,
      alpha: 1
    )
  }

  private func lighten(_ color: UIColor, by amount: CGFloat) -> UIColor {
    var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 1
    color.getRed(&r, green: &g, blue: &b, alpha: &a)
    return UIColor(red: min(1, r + amount), green: min(1, g + amount), blue: min(1, b + amount), alpha: a)
  }

  private static func darken(_ color: UIColor, by amount: CGFloat) -> UIColor {
    var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 1
    color.getRed(&r, green: &g, blue: &b, alpha: &a)
    return UIColor(red: r * (1 - amount), green: g * (1 - amount), blue: b * (1 - amount), alpha: a)
  }
}
