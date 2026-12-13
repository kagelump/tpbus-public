// NativeIOSRenderer MapLibre Native controller (Renderer Contract v1.0).
// Owns MLNMapView, TransitOverlayView, private compiled style layers, native camera fitting/gestures,
// local semantic hit testing, warm-offline caching, adaptive power/thermal cadence, and direct
// LocationService integration for the rider dot/cone.
import BusOverlay
import CoreLocation
import MapLibre
import os
import UIKit

final class NativeRendererController: NSObject, MLNMapViewDelegate, UIGestureRecognizerDelegate {
  /// The app's one camera curve (src/core/spring SETTLE_BEZIER): critically damped, no overshoot. The web UI's sheets settle on the
  /// same curve, so a sheet and the camera paired with it arrive together.
  static let settleCurve = CAMediaTimingFunction(controlPoints: 0.25, 0.26, 0.12, 1)
  let generation: Int
  let mapView: MLNMapView
  private weak var webView: PassthroughWebView?
  private let emit: (WireRendererEvent) -> Void

  private let clock = AnchoredClock()
  private let fleet: FleetStore
  private let configManager: StyleConfigManager
  private let cameraMachine: CameraCommandMachine
  private var overlay: TransitOverlayView!

  private var scene: WireSceneSnapshot
  private var revision = 0
  private var styleLoaded = false
  /** The map theme's colours: set on the style when it has loaded, and again whenever the theme changes. */
  private var basemapPaints: [WireLayerPaint] = []
  private var basemapStatus = "loading" // "loading" | "usable" | "unavailable"
  private var phase = "initializing" // "initializing" | "ready" | "suspended" | "recovering" | "failed" | "disposed"
  private var applyingProgrammaticCamera = false
  private var activeCommandId: String?
  private var interactionSeq = 0
  private var loadErrors = 0
  private var isBackgrounded = false

  // Direct LocationService observation for rider dot + heading cone
  private let locationClientId: String
  private var liveDeviceCoordinate: CLLocationCoordinate2D?
  private var liveDeviceAccuracy: Double = 0
  private var liveDeviceHeadingDeg: Double?

  // Diagnostics counters (negligible integer increments)
  private(set) var basemapFrames = 0
  private(set) var bridgeMessagesIn = 0
  private(set) var bridgeMessagesOut = 0
  /** Map source writes since the last diagnostics reset: what an interaction made MapLibre re-tile. */
  private(set) var sourceWrites = SourceWrites()
  /** Each context source's last inputs: a source is rewritten only when they change. Reset by a full sync. */
  private var sourceInputs = SourceInputs()

  private var observers: [NSObjectProtocol] = []
  /**
   * The OpenStreetMap attribution as text beside the (i) button, as the OSMF attribution guideline asks of a map: visible when the map
   * opens, collapsed after five seconds or on the first gesture (the guideline's allowed collapses); the (i) keeps the licence details.
   */
  private let attributionText = UIButton(type: .custom)
  private let attributionInfo = UIButton(type: .custom)
  private var attributionCollapsed = false
  private var attributionClockStarted = false

  // Private MapLibre source & layer identifiers (never exposed outside this controller)
  private enum Src {
    static let highlightPolygons = "tpbus-hl-poly"
    static let highlightLines = "tpbus-hl-line"
    static let lanes = "tpbus-lanes"
    static let bays = "tpbus-bays"
    static let islands = "tpbus-islands"
    static let laneChevrons = "tpbus-lane-chevs"
    static let nextBus = "tpbus-next-bus"
    static let rideAhead = "tpbus-ride-ahead"
    static let pathObstacles = "tpbus-path-obstacles"
    static let routes = "tpbus-routes"
    static let routeApprox = "tpbus-routes-approx"
    static let routeStops = "tpbus-route-stops"
    static let stops = "tpbus-stops"
    static let stopsActive = "tpbus-stops-active"
    static let signals = "tpbus-signals"
    static let bikes = "tpbus-bikes"
    static let bikeCounts = "tpbus-bike-counts"
    static let callouts = "tpbus-callouts"
    static let riderAccuracy = "tpbus-rider-acc"
    static let riderCone = "tpbus-rider-cone"
    static let riderDot = "tpbus-rider-dot"
    static let press = "tpbus-press"
  }

  private enum Layer {
    static let highlightFill = "tpbus-highlight-fill"
    static let highlightLine = "tpbus-highlight-line"
    static func laneGhost(_ k: Int) -> String { "tpbus-lane-ghost-\(k)" }
    static func laneWash(_ k: Int) -> String { "tpbus-lane-wash-\(k)" }
    static func laneEdge(_ k: Int) -> String { "tpbus-lane-edge-\(k)" }
    static let bay = "tpbus-bay"
    static let laneChevStill = "tpbus-lane-chev-still"
    static let nextBusCasing = "tpbus-next-bus-casing"
    static let nextBusLine = "tpbus-next-bus-line"
    static let rideAheadCasing = "tpbus-ride-ahead-casing"
    static let rideAheadLine = "tpbus-ride-ahead-line"
    static let pathObstacle = "tpbus-path-obstacle"
    static let islandArea = "tpbus-island-area"
    static let islandKerb = "tpbus-island-kerb"
    static let islandShadow = "tpbus-island-shadow"
    static let islandTop = "tpbus-island-top"
    static let crossing = "tpbus-crossing"
    static let routeCasing = "tpbus-route-casing"
    static let routeLine = "tpbus-route-line"
    static let routeApprox = "tpbus-route-approx"
    static let routeChev = "tpbus-route-chev"
    static let routeStopHalo = "tpbus-route-stop-halo"
    static let routeStop = "tpbus-route-stop"
    static let routeDest = "tpbus-route-dest"
    /** The route stops' names, one layer per RouteStopLOD name zoom, most important on top (placed first). */
    static let routeStopLabels = RouteStopLOD.nameLayerZooms.map { "tpbus-route-stop-label-\($0)" }
    static let bikeRing = "tpbus-bike-ring"
    static let bikeIcon = "tpbus-bike-icon"
    static let bikeLabel = "tpbus-bike-label"
    static let bikeCountDot = "tpbus-bike-count-dot"
    static let bikeCount = "tpbus-bike-count"
    static let stopDot = "tpbus-stop-dot"
    static let stopGlyph = "tpbus-stop-glyph"
    static let callout = CalloutStyle.calloutLayer
    static let stopObstacle = CalloutStyle.stopObstacleLayer
    static let stopLabel = "tpbus-stop-label"
    static let stopDotActive = "tpbus-stop-dot-active"
    static let stopGlyphActive = "tpbus-stop-glyph-active"
    static let stopLabelActive = "tpbus-stop-label-active"
    static let stopGlowActive = "tpbus-stop-glow-active"
    /** Both stop layers' markers and labels (StopSplit): for hit tests and the route view's visibility. */
    /** The city's places zoomed out (StopLOD): one dot layer per tier zoom, each culled below the zoom its dots fade in from. */
    static let stopLodDots = (StopLOD.tiers.map(\.zoom) + [StopLOD.allZoom]).map { "tpbus-stop-lod-\($0)" }
    /** Names of the sides that share their place's name, close in (StopLOD.sideNameZooms): one layer per zoom bucket. */
    static let stopSideLabels = StopLOD.sideNameZooms.map { "tpbus-stop-label-side-\($0)" }
    /** The base set (StopSplit): the city's stops as nothing open draws them. */
    static let baseStops = Set(stopLodDots + stopSideLabels + [stopDot, stopGlyph, stopLabel])
    static let stopMarkers = stopLodDots + stopSideLabels + [stopDot, stopGlyph, stopLabel, stopDotActive, stopGlyphActive, stopLabelActive]
    static let signalDot = "tpbus-signal-dot"
    static let signalHead = "tpbus-signal-head"
    static let riderAccuracy = "tpbus-rider-acc-fill"
    static let riderCone = "tpbus-rider-cone-fill"
    static let riderDot = "tpbus-rider-dot-circle"
    static let press = "tpbus-press-glow"
  }

  /** The app's boarding-side palette (src/core/theme.ts PALS), then the selected-stop orange (appearance selected colour). */
  private static let paletteHex = ["#146d50", "#4c5f9b", "#8a5a12", "#9b3d5e", "#1f6f8b"]
  private static let selectedHex = "#ad480f"
  /** An island serving an unselected side, relative to the selected side's (the web map's `islDim`). */
  private static let islandDim = 0.5
  /** The stop marker green (backends/gl-js/stop-layer.ts). */
  private static let stopHex = "#146d50"
  /** Framing watch states last reported (an event goes out only when one changes). */
  private var lastWatch: [String: Bool] = [:]
  private static let tiltedPitchDeg: CGFloat = 52
  private var pitchAllowed = false
  private weak var semanticTap: UITapGestureRecognizer?
  /** The current press glow (pressStop); a later press or release makes an earlier timer stale. */
  private var pressToken = 0
  /** MapLibre's double-tap and quick-zoom recognizers, which the semantic tap waits on (enabled per `InteractionPolicy.doubleTapZoom`). */
  private var doubleTapZoomRecognizers: [UIGestureRecognizer] = []
  /** What the stop sources hold (StopSplit), so a context update rebuilds only what changed. Nil: rebuild (new style). Unused with a catalog. */
  private var shownBaseStops: [StopSplit.BaseStop]?
  private var shownActiveIds: [String]?
  private var shownAnyOpen: Bool?
  /**
   * The stop catalog in the app bundle (StopCatalog, contract §17). When present the base stop layer is drawn from it, not from the
   * context, and the plugin reports `stopCatalog` so the page sends only the open place's sides.
   */
  static let stopCatalogURL = Bundle.main.url(forResource: "stop-catalog", withExtension: "json")
  private let ownsStopCatalog = NativeRendererController.stopCatalogURL != nil
  /** The base stop features per language, built off the main thread at launch; nil until they are. */
  private var catalogFeatures: [String: [MLNShape]]?
  /** Each side's weight from the catalog (more routes, higher), by location id: which route stops keep their names zoomed out (RouteStopLOD). */
  private var catalogWeights: [String: Double]?
  /** The catalog's weights came after the route's stops were drawn: draw them again once. */
  private var routeStopWeightsStale = false
  /** The language the base stop source was last filled in from the catalog; nil: fill it (new style). */
  private var shownCatalogLanguage: String?
  /**
   * The app's road shapes, read from the same files the page loads (`public/geo/route-shapes*.json` in the app bundle), by source
   * (RouteShapeStore.source(ofFile:)). The plugin reports `routeShapes` when there are any, so route lines can arrive as shape references
   * (contract §17). `eagerShapeSources` are read at launch; every other source (the scheduled regions and the thb coaches) when the
   * map settles over its region (`shapeRegions`) or a line or bus path first references it. Nil until the launch read is done.
   */
  static let routeShapeFiles: (bases: [String: URL], overlays: [String: URL]) = {
    var bases: [String: URL] = [:], overlays: [String: URL] = [:]
    for url in Bundle.main.urls(forResourcesWithExtension: "json", subdirectory: "public/geo") ?? [] {
      guard let f = RouteShapeStore.source(ofFile: url.deletingPathExtension().lastPathComponent) else { continue }
      if f.learned { overlays[f.source] = url } else { bases[f.source] = url }
    }
    return (bases, overlays)
  }()
  static let eagerShapeSources = ["tpe", "ntpc", "kl"]
  static let shapeRegions = RouteShapeRegions(data: Bundle.main.url(forResource: "regions", withExtension: "json", subdirectory: "public/geo/sched").flatMap { try? Data(contentsOf: $0) })
  private var routeShapes: RouteShapeStore? {
    didSet { commitPendingShapePaths() }
  }
  /** Sources whose shapes have been asked for (read, being read, or found unreadable): each is read at most once a session. */
  private var shapeSourcesRequested = Set<String>()
  /** One road-shape read at a time, in order, so a later source never lands before the launch read it adds to. */
  private let shapeQueue = DispatchQueue(label: "org.hinoka.tpbus.route-shapes", qos: .utility)
  /**
   * The YouBike stations (contract §20), read from the same file the page loads (`public/geo/youbike.json` in the app bundle, outside the
   * native fingerprint). The plugin reports `bikeStations` when it is there. Read off the main thread the first time the scene shows them.
   */
  static let bikeCatalogURL = Bundle.main.url(forResource: "youbike", withExtension: "json", subdirectory: "public/geo")
  /** The stations as map features; nil until read. */
  private var bikeFeatures: [MLNShape]?
  /** The stations' positions by id (live counts are placed on them). */
  private var bikeCoordinates: [String: CLLocationCoordinate2D] = [:]
  /** Whether this style's counts source holds the scene's `bikeCounts`. */
  private var bikeCountsWritten = false
  /** From this zoom a counted badge is a pill with its number (bike-layer.ts BIKE_COUNT_ZOOM). */
  private static let bikeCountZoom = 16.5
  /** The plain badge's scale by zoom (24 pt disc: about 12 pt at z15, 14 at z16, 19 at z18), and a dimmed badge's opacity (§20 `dim`). */
  private static let bikeBadgeScale: [Double: Double] = [bikeMinZoom: 0.5, 16: 0.6, 18: 0.8]
  private static let bikeDimOpacity = 0.6
  /** Whether the bike icon's opacity is the dimmed one (nil: not yet set on this style). */
  private var bikeDimmed: Bool?
  private var bikeCatalogLoading = false
  /** Whether this style's bike source holds the stations (written once per style, when first shown). */
  private var bikeSourceFilled = false
  /** Zoom the stations show from, and how far above it they fade in (core/bike-zoom.ts). */
  private static let bikeMinZoom = 15.0
  private static let bikeFadeZoom = 0.3
  private static let bikeHex = "#1f6fc4"
  /** The tapped station's label colour (ui/bike-glyph.ts BIKE_INK). */
  private static let bikeInkHex = "#174f8c"
  /** Bus paths sent by road-shape reference before the road shapes finished loading, by path id: committed once they load (§18). */
  private var pendingShapePaths: [String: WireMotionPath] = [:]
  private var gestureSinceTiltSettle = false
  private var lowPowerProfile = false
  /** Above this pitch the camera counts as tilted (and a tilt gesture settles there); at or below it, flat. */
  private static let tiltThresholdDeg: CGFloat = 15
  private static let warmOfflineCacheBytes: UInt64 = 150 * 1024 * 1024 // 150 MB persistent LRU

  init(
    request: WireInitializeRequest,
    webView: PassthroughWebView,
    styleJSON: String,
    emit: @escaping (WireRendererEvent) -> Void
  ) {
    self.generation = request.generation
    self.webView = webView
    self.emit = emit
    self.scene = request.initialScene
    self.configManager = StyleConfigManager(storage: UserDefaultsStyleConfigStorage())
    if let sc = request.styleConfig {
      self.configManager.activate(sc)
    }
    self.fleet = FleetStore(generation: request.generation, maxCachedPaths: self.configManager.active.preferences.maxCachedPaths)
    self.cameraMachine = CameraCommandMachine(generation: request.generation, contextEpoch: request.initialScene.contextEpoch)
    self.locationClientId = "native-renderer-gen-\(request.generation)"

    _ = BundledMapGlyphsProtocol.install
    MLNOfflineStorage.shared.setMaximumAmbientCacheSize(UInt(Self.warmOfflineCacheBytes)) { _ in }

    // The callout layer and marker obstacles are part of the style itself (CalloutStyle: a data-driven anchor offset the Darwin API cannot set).
    // Prototype: `-TPBusPillOuterRingPt 36` gives a hemmed-in pill a last ring of spots that far from its marker (CalloutRing).
    CalloutStyle.outerRingGapPt = Self.prototypeSetting("TPBusPillOuterRingPt").flatMap(Double.init).flatMap { $0 > 0 ? $0 : nil }
    mapView = MLNMapView(frame: webView.bounds, styleJSON: CalloutStyle.inject(into: styleJSON))
    #if DEBUG
      // `-TPBusDebugCollision YES`: MapLibre draws its label collision boxes (which spots a pill or name could not take, and why).
      if ["yes", "true", "1"].contains((Self.prototypeSetting("TPBusDebugCollision") ?? "").lowercased()) { mapView.debugMask = [.collisionBoxesMask] }
    #endif
    super.init()

    loadStopCatalog()
    loadRouteShapes()
    mapView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    mapView.delegate = self
    mapView.automaticallyAdjustsContentInset = false
    mapView.logoView.isHidden = true
    mapView.compassView.compassVisibility = .hidden
    mapView.maximumPitch = 65
    mapView.showsUserLocation = false // Authoritative LocationService owns physical GPS

    // Stack MLNMapView behind webView, with decoupled TransitOverlayView directly above MLNMapView
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.backgroundColor = .clear
    webView.insertSubview(mapView, at: 0)
    webView.mapView = mapView

    overlay = TransitOverlayView(
      mapView: mapView,
      fleet: fleet,
      clock: clock,
      appearance: configManager.active.appearance,
      preferences: configManager.active.preferences,
      profile: request.initialScene.profile,
      lanePaletteHex: Self.paletteHex
    )
    overlay.frame = webView.bounds
    webView.insertSubview(overlay, aboveSubview: mapView)
    // The stop view's lane chevrons (in the overlay, under the buses) leave out what MapLibre placed a label over.
    let coverLayers: Set<String> = Set([Layer.callout, Layer.stopLabel, Layer.stopLabelActive, Layer.stopGlyph, Layer.stopGlyphActive] + Layer.routeStopLabels)
    overlay.chevrons.isCovered = { [weak self] rect in
      guard let self, self.styleLoaded else { return false }
      return !self.mapView.visibleFeatures(in: rect, styleLayerIdentifiers: coverLayers).isEmpty
    }
    #if DEBUG
      MapDrawProbe.shared.start()
      MapDrawProbe.shared.pills = { [weak self] in self?.pillsPlaced() ?? (0, 0) }
    #endif
    overlay.onProjected = { [weak self] in self?.checkWatchesAtRest() }
    overlay.onMotionStep = { [weak self] in self?.syncPathObstacles() }

    // Native semantic tap recognizer. It waits for MapLibre's double-tap and double-tap-drag (quick zoom) to fail, MLNMapView's documented
    // way to add a tap of one's own: a double tap that starts on a stop zooms instead of opening it. A tap then lands after the double-tap
    // interval (about 0.3 s). Where the policy turns double-tap zoom off, those recognizers are disabled and a tap does not wait.
    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    semanticTap = tap
    tap.cancelsTouchesInView = false
    tap.delegate = self
    for r in mapView.gestureRecognizers ?? [] {
      let t = r as? UITapGestureRecognizer
      let doubleTap = t?.numberOfTapsRequired == 2 && t?.numberOfTouchesRequired == 1
      let quickZoom = (r as? UILongPressGestureRecognizer)?.numberOfTapsRequired == 1
      guard doubleTap || quickZoom else { continue }
      tap.require(toFail: r)
      doubleTapZoomRecognizers.append(r)
    }
    NSLog("[tpbus] semantic tap waits on %d MapLibre double-tap recognizers", doubleTapZoomRecognizers.count)
    mapView.addGestureRecognizer(tap)

    configureLogging()
    configureLifecycleObservers()
    configureAttributionText()

    // Apply initial camera, viewport, interaction, profile & validate initial fleet
    applyViewport(request.initialScene.viewport)
    applyCameraAxes(request.initialCamera, insets: request.initialScene.viewport.framingInsets, animated: false, durationSec: 0, completion: nil)
    applyInteractionPolicy(request.initialScene.interaction)
    applyRenderProfile(request.initialScene.profile)

    let initFleet = fleet.commit(request.initialScene.fleet)
    switch initFleet {
    case .applied:
      phase = "ready"
      cameraMachine.setPhase("ready")
      // applyRenderProfile above ran while initializing, which holds the map at 1 fps: lift that now the renderer is ready. Without this
      // the map stayed at 1 fps until the next profile, style config or foreground, and the overlay ran ahead of it in gestures.
      applyEffectiveFps()
      overlay.fleetDidUpdate()
      overlay.setSignals(request.initialScene.signals.heads)
      syncLocationSubscription()
      emitStatus()
    case .rejectedInvalidPayload:
      phase = "failed"
      cameraMachine.setPhase("failed")
      emitStatus()
      send(.sceneRejected(generation: generation, revision: 0, reason: "invalidPayload", recoverable: false))
    case let .rejectedMissingPaths(missing):
      phase = "failed"
      cameraMachine.setPhase("failed")
      emitStatus()
      send(.sceneRejected(generation: generation, revision: 0, reason: "missingPath", missingPaths: missing, recoverable: true))
    }

    // Catch up if styleJSON finished synchronously during MLNMapView init
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.styleLoaded, let style = self.mapView.style else { return }
      self.mapView(self.mapView, didFinishLoading: style)
    }
  }

  deinit {
    signalFlipTimer?.invalidate()
    observers.forEach { NotificationCenter.default.removeObserver($0) }
    LocationService.shared.unregisterClient(id: locationClientId)
  }

  // MARK: - Public TPBusRenderer Actions

  /** Instruments › Points of Interest: bridge decode, update apply and camera commands (cheap when not recording). */
  static let signposter = OSSignposter(subsystem: "org.hinoka.tpbus", category: .pointsOfInterest)

  /** A new map theme: recolour the base style's layers in place (the style itself was compiled at initialize, in the theme of then). */
  func handleBasemapPaints(_ paints: [WireLayerPaint]) {
    basemapPaints = paints
    if styleLoaded, let style = mapView.style { applyBasemapPaints(in: style) }
  }

  private func applyBasemapPaints(in style: MLNStyle) {
    for paint in basemapPaints {
      guard let key = paint.keyPath, let layer = style.layer(withIdentifier: paint.layer) else { continue }
      // Only a layer that has this property (the key path names a colour of its own type) takes it; anything else is skipped.
      guard layer.responds(to: NSSelectorFromString(key)) else { continue }
      let c = paint.rgba
      let color = UIColor(red: c[0], green: c[1], blue: c[2], alpha: c[3])
      layer.setValue(NSExpression(forConstantValue: color), forKey: key)
    }
  }

  func handleUpdate(_ tx: WireSceneTransaction) {
    let signpost = Self.signposter.beginInterval("apply update", id: Self.signposter.makeSignpostID(), "r\(tx.revision) \(tx.replace.partNames.joined(separator: "+"))")
    defer { Self.signposter.endInterval("apply update", signpost) }
    #if DEBUG
      InteractionProbe.shared.willApply(parts: tx.replace.partNames)
      let probeT0 = CACurrentMediaTime()
      defer { InteractionProbe.shared.noteUpdate(parts: tx.replace.partNames, ms: (CACurrentMediaTime() - probeT0) * 1000) }
    #endif
    bridgeMessagesIn += 1
    guard phase != "disposed" else { return }
    if tx.generation != generation {
      send(.sceneRejected(generation: tx.generation, revision: tx.revision, reason: "staleGeneration", recoverable: false))
      return
    }
    guard tx.revision > revision else { return }
    let nextEpoch = tx.contextEpoch ?? scene.contextEpoch
    if nextEpoch < scene.contextEpoch {
      send(.sceneRejected(generation: generation, revision: tx.revision, reason: "invalidPayload", recoverable: false))
      return
    }
    if SceneValidation.invalidParts(tx.replace) {
      send(.sceneRejected(generation: generation, revision: tx.revision, reason: "invalidPayload", recoverable: false))
      return
    }

    // The context parts it carries over the ones held (contract §19 C1): what the renderer holds if it applies.
    let context = tx.replace.context?.merged(over: scene.context)

    // Route lines sent by shape reference must resolve against this renderer's road shapes; otherwise the page resends them with points.
    if let ctx = context, tx.replace.context?.routes != nil, case let missing = unresolvedRouteShapes(ctx), !missing.isEmpty {
      revision = tx.revision
      send(.missingRouteShapes(generation: generation, revision: tx.revision, keys: missing))
      return
    }

    // Bus paths sent by road-shape reference are built here; one this renderer cannot build is resent with its points, like a route line.
    var resolvedFleet = tx.replace.fleet
    if let f = resolvedFleet {
      let r = resolveShapePaths(f)
      if !r.missing.isEmpty {
        revision = tx.revision
        send(.missingRouteShapes(generation: generation, revision: tx.revision, keys: r.missing))
        return
      }
      resolvedFleet = r.fleet
    }

    // Validate & commit fleet atomically before mutating any scene state
    if let incomingFleet = resolvedFleet {
      switch fleet.commit(incomingFleet) {
      case .applied:
        break
      case .rejectedInvalidPayload:
        revision = tx.revision
        send(.sceneRejected(generation: generation, revision: tx.revision, reason: "invalidPayload", recoverable: false))
        return
      case let .rejectedMissingPaths(missing):
        revision = tx.revision
        send(.sceneRejected(generation: generation, revision: tx.revision, reason: "missingPath", missingPaths: missing, recoverable: true))
        return
      }
    }

    let prev = scene
    revision = tx.revision
    scene = WireSceneSnapshot(
      contextEpoch: nextEpoch,
      viewport: tx.replace.viewport ?? prev.viewport,
      basemap: tx.replace.basemap ?? prev.basemap,
      context: context ?? prev.context,
      fleet: tx.replace.fleet ?? prev.fleet,
      signals: tx.replace.signals ?? prev.signals,
      location: tx.replace.location ?? prev.location,
      interaction: tx.replace.interaction ?? prev.interaction,
      profile: tx.replace.profile ?? prev.profile,
      watches: tx.replace.watches ?? prev.watches,
      bikes: tx.replace.bikes ?? prev.bikes,
      bikeCounts: tx.replace.bikeCounts ?? prev.bikeCounts
    )
    if tx.replace.watches != nil {
      let ids = Set((scene.watches ?? []).map(\.id))
      lastWatch = lastWatch.filter { ids.contains($0.key) }
    }

    // Pre-freeze ordering rule: if contextEpoch advanced, end pending previous-context commands BEFORE sceneApplied
    if nextEpoch != prev.contextEpoch {
      let superseded = cameraMachine.advanceContextEpoch(nextEpoch, currentCamera: currentCameraAxes())
      if !superseded.isEmpty {
        haltNativeAnimation()
        for ev in superseded { send(ev) }
      }
    }

    if let vp = tx.replace.viewport { applyViewport(vp) }
    if let ip = tx.replace.interaction { applyInteractionPolicy(ip) }
    if let rp = tx.replace.profile {
      applyRenderProfile(rp)
      if rp.labelsAvoidBusPaths != prev.profile.labelsAvoidBusPaths { pathObstacleModeDidChange() }
    }
    if tx.replace.fleet != nil { overlay.fleetDidUpdate() }
    if let sig = tx.replace.signals {
      overlay.setSignals(sig.heads)
      if styleLoaded { syncSignalsLayer() }
    }
    if (tx.replace.bikes != nil || tx.replace.bikeCounts != nil) && styleLoaded {
      if tx.replace.bikeCounts != nil { bikeCountsWritten = false }
      syncBikeLayer()
    }
    if tx.replace.context != nil && styleLoaded { syncTransitContextLayers(previous: prev.context) }
    if tx.replace.basemap != nil && styleLoaded { syncBasemapPresentation() }
    if tx.replace.location != nil {
      syncLocationSubscription()
      if styleLoaded { syncRiderLayer() }
    }

    send(.sceneApplied(generation: generation, revision: revision))
  }

  func handleCameraCommand(_ cmd: WireCameraCommand) {
    Self.signposter.emitEvent("camera command", "\(cmd.id)")
    #if DEBUG
      InteractionProbe.shared.noteCamera()
    #endif
    bridgeMessagesIn += 1
    guard phase != "disposed" else { return }
    let (shouldExecute, immediateEvents) = cameraMachine.enqueue(cmd, currentCamera: currentCameraAxes())
    for ev in immediateEvents { send(ev) }
    guard shouldExecute else { return }

    let effectiveLowPower = scene.profile.power == "low" || ProcessInfo.processInfo.isLowPowerModeEnabled
    let targetInsets = cmd.framingInsets ?? scene.viewport.framingInsets
    let targetAxes = resolveTargetAxes(for: cmd, insets: targetInsets, forceFlat: effectiveLowPower)

    let instant = cmd.transition.kind == "instant" || scene.profile.motion == "reduced" || (cmd.transition.durationMs ?? 0) <= 0
    let durationSec = instant ? 0 : min(1.2, max(0.05, (cmd.transition.durationMs ?? 500) / 1000.0))

    activeCommandId = cmd.id
    if instant {
      applyCameraAxes(targetAxes, insets: targetInsets, animated: false, durationSec: 0, completion: nil)
      activeCommandId = nil
      for ev in cameraMachine.completePending(commandId: cmd.id, outcome: .completed, camera: currentCameraAxes()) {
        send(ev)
      }
    } else {
      let cmdId = cmd.id
      applyCameraAxes(targetAxes, insets: targetInsets, animated: true, durationSec: durationSec) { [weak self] in
        guard let self, self.activeCommandId == cmdId else { return }
        self.activeCommandId = nil
        self.applyViewport(self.scene.viewport) // a band that arrived during the animation
        for ev in self.cameraMachine.completePending(commandId: cmdId, outcome: .completed, camera: self.currentCameraAxes()) {
          self.send(ev)
        }
      }
    }
  }

  func handleCancelCamera(_ commandId: String) {
    bridgeMessagesIn += 1
    guard activeCommandId == commandId || cameraMachine.pending?.id == commandId else { return }
    haltNativeAnimation()
    for ev in cameraMachine.cancel(commandId: commandId, camera: currentCameraAxes()) {
      send(ev)
    }
  }

  func suspend() {
    guard phase == "ready" else { return }
    haltNativeAnimation()
    for ev in cameraMachine.interruptAnyPending(camera: currentCameraAxes()) { send(ev) }
    overlay.suspend()
    signalFlipTimer?.invalidate()
    LocationService.shared.unregisterClient(id: locationClientId)
    phase = "suspended"
    cameraMachine.setPhase("suspended")
    applyEffectiveFps()
    emitStatus()
  }

  func resume(_ replay: WireSceneReplay) {
    guard phase == "suspended" else { return }
    clock.reanchor()
    fleet.reanchorClock()
    if replay.revision >= revision && replay.snapshot.contextEpoch >= scene.contextEpoch {
      switch fleet.commit(replay.snapshot.fleet) {
      case .applied:
        revision = replay.revision
        scene = replay.snapshot
        _ = cameraMachine.advanceContextEpoch(replay.snapshot.contextEpoch, currentCamera: currentCameraAxes())
        applyViewport(scene.viewport)
        applyInteractionPolicy(scene.interaction)
        applyRenderProfile(scene.profile)
        overlay.setSignals(scene.signals.heads)
        if styleLoaded {
          syncTransitContextLayers()
          syncSignalsLayer()
          syncBikeLayer()
          syncBasemapPresentation()
          syncRiderLayer()
        }
        // A line this renderer cannot resolve is not drawn; the page resends it with its points.
        let missing = unresolvedRouteShapes(scene.context)
        if !missing.isEmpty { send(.missingRouteShapes(generation: generation, revision: replay.revision, keys: missing)) }
      case .rejectedInvalidPayload:
        send(.sceneRejected(generation: generation, revision: replay.revision, reason: "invalidPayload", recoverable: false))
      case let .rejectedMissingPaths(missing):
        send(.sceneRejected(generation: generation, revision: replay.revision, reason: "missingPath", missingPaths: missing, recoverable: true))
      }
    }
    phase = "ready"
    cameraMachine.setPhase("ready")
    syncLocationSubscription()
    overlay.resume()
    applyEffectiveFps()
    emitStatus()
  }

  func dispose() {
    guard phase != "disposed" else { return }
    haltNativeAnimation()
    for ev in cameraMachine.interruptAnyPending(camera: currentCameraAxes()) { send(ev) }
    phase = "disposed"
    cameraMachine.setPhase("disposed")
    emitStatus()
    LocationService.shared.unregisterClient(id: locationClientId)
    overlay.suspend()
    signalFlipTimer?.invalidate()
    overlay.removeFromSuperview()
    mapView.delegate = nil
    mapView.removeFromSuperview()
    webView?.mapView = nil
    webView?.solidRects = []
    webView?.allSolid = false
    webView?.isOpaque = true
  }

  func applyStyleConfig(_ config: WireStyleConfig) -> (accepted: Bool, clamped: Bool, effective: WireStyleConfig) {
    let res = configManager.activate(config)
    if res.accepted {
      fleet.maxCachedPaths = res.effective.preferences.maxCachedPaths
      overlay.setConfig(appearance: res.effective.appearance, preferences: res.effective.preferences)
      applyEffectiveFps()
    }
    return res
  }

  func diagnosticsSnapshot() -> WireDiagnosticsSnapshot {
    let thermal: String
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: thermal = "nominal"
    case .fair: thermal = "fair"
    case .serious: thermal = "serious"
    case .critical: thermal = "critical"
    @unknown default: thermal = "nominal"
    }
    return WireDiagnosticsSnapshot(
      generation: generation,
      presentedRevision: revision,
      basemapFrames: basemapFrames,
      overlayFrames: overlay.overlayFrames,
      overlayMotionTicks: overlay.motionTicks,
      overlayVehiclesVisible: overlay.visibleVehicleCount,
      overlayVehiclesTotal: fleet.totalTrackCount,
      bridgeMessagesIn: bridgeMessagesIn,
      bridgeMessagesOut: bridgeMessagesOut,
      effectivePreferences: configManager.active.preferences,
      thermalState: thermal,
      lowPowerMode: ProcessInfo.processInfo.isLowPowerModeEnabled || scene.profile.power == "low",
      pinnedPathCount: fleet.pinnedPathIds.count,
      cachedPathCount: fleet.cachedPathCount,
      transitSourceWrites: sourceWrites.writes,
      transitSourceFeatures: sourceWrites.features
    )
  }

  func resetDiagnostics() {
    basemapFrames = 0
    bridgeMessagesIn = 0
    bridgeMessagesOut = 0
    sourceWrites.reset()
    overlay.resetDiagnostics()
  }

  /** What the route stop source is built from (`syncTransitContextLayers`). */
  private struct RouteStopInputs: Equatable {
    let stops: [WireStopPresentation]
    let named: Set<String>
    let weighted: Bool
  }

  /** Replaces a map source's features, counted for diagnostics and the interaction probe. Every source write goes through here. */
  private func writeSource(_ style: MLNStyle, _ id: String, _ shapes: [MLNShape]) {
    writeSource(style, id, shape: MLNShapeCollectionFeature(shapes: shapes))
  }

  private func writeSource(_ style: MLNStyle, _ id: String, shape: MLNShape) {
    guard let src = style.source(withIdentifier: id) as? MLNShapeSource else { return }
    src.shape = shape
    let features = (shape as? MLNShapeCollectionFeature)?.shapes.count ?? 1
    sourceWrites.note(id, features: features)
    #if DEBUG
      InteractionProbe.shared.noteSourceWrite(id, features: features)
    #endif
  }

  // MARK: - Viewport, Interaction & Profile

  private func applyViewport(_ vp: WireViewport) {
    let rects = vp.inputExclusionRects.map { CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height) }
    webView?.solidRects = rects
    let insets = edgeInsets(vp.framingInsets)
    // The band moves the camera only at rest (contract §4, as on Android): an animated command carries its own band and commits it when
    // it ends, and a gesture owns the camera. Setting the inset meanwhile re-framed the map at once, under the animation (the jump when a
    // stop closed). Both ends apply the latest viewport's band.
    if activeCommandId == nil, cameraMachine.activeGestureId == nil, mapView.contentInset != insets {
      #if DEBUG
        InteractionProbe.shared.noteInset()
      #endif
      mapView.setContentInset(insets, animated: false, completionHandler: nil)
    }
    placeAttribution(obscured: scene.profile.visibility == "obscured")
  }

  private func applyInteractionPolicy(_ policy: WireInteractionPolicy) {
    mapView.isScrollEnabled = policy.pan
    mapView.isZoomEnabled = policy.zoom
    for r in doubleTapZoomRecognizers { r.isEnabled = policy.zoom && policy.doubleTapZoom } // after isZoomEnabled, which sets them too
    mapView.isRotateEnabled = policy.rotate
    pitchAllowed = policy.pitch
    syncPitchEnabled()
    mapView.anchorRotateOrZoomGesturesToCenterCoordinate = policy.anchorGesturesToCenter ?? false
    overlay?.followingBus = policy.anchorGesturesToCenter ?? false // set exactly while following a bus (ride, remote follow)
  }

  /** The policy's tilt gesture, except in low power, which keeps the map flat (applyRenderProfile). */
  private func syncPitchEnabled() {
    mapView.isPitchEnabled = pitchAllowed && !lowPowerProfile && !ProcessInfo.processInfo.isLowPowerModeEnabled
  }

  /** The label-obstacle experiment was switched: rebuild the obstacles at the next motion step, or clear them now. */
  private func pathObstacleModeDidChange() {
    obstacleS = [:]
    lastObstacleCheck = 0
    if pathObstacleRoles == nil, styleLoaded, let style = mapView.style {
      writeSource(style, Src.pathObstacles, [])
    }
  }

  private func applyRenderProfile(_ profile: WireRenderProfile) {
    lowPowerProfile = profile.power == "low"
    syncPitchEnabled()
    let obscured = profile.visibility == "obscured"
    webView?.allSolid = obscured
    mapView.isHidden = obscured
    mapView.accessibilityElementsHidden = obscured
    overlay.setProfile(profile)
    placeAttribution(obscured: obscured)
    if styleLoaded { syncBasemapPresentation() }
    if (profile.power == "low" || ProcessInfo.processInfo.isLowPowerModeEnabled) && mapView.camera.pitch > 0.5 {
      let cam = mapView.camera
      cam.pitch = 0
      applyingProgrammaticCamera = true
      mapView.setCamera(cam, animated: false)
      applyingProgrammaticCamera = false
    }
    applyEffectiveFps()
  }

  private func applyEffectiveFps() {
    if isBackgrounded || phase != "ready" || scene.profile.visibility == "obscured" {
      setMapFps(1, why: isBackgrounded ? "background" : phase != "ready" ? phase : "obscured")
      return
    }
    let prefs = configManager.active.preferences
    let low = scene.profile.power == "low" || ProcessInfo.processInfo.isLowPowerModeEnabled
    var fps = low ? prefs.lowPowerMaxFps : prefs.normalMaxFps
    switch ProcessInfo.processInfo.thermalState {
    case .serious: fps = min(fps, 30)
    case .critical: fps = min(fps, 20)
    default: break
    }
    setMapFps(max(10, fps), why: low ? "low power" : "normal")
  }

  private func setMapFps(_ fps: Int, why: String) {
    guard mapView.preferredFramesPerSecond.rawValue != fps else { return }
    mapView.preferredFramesPerSecond = MLNMapViewPreferredFramesPerSecond(rawValue: fps)
    NSLog("[tpbus] map frame rate cap %d fps (%@)", fps, why)
  }

  /** Obscured maps hide it with the rest of the map's chrome; it otherwise stays in its corner (the web sheet covers it when it is up). */
  private func placeAttribution(obscured: Bool) {
    attributionInfo.isHidden = obscured
    attributionText.isHidden = obscured || attributionCollapsed
  }

  /**
   * The attribution sits in the screen's bottom-left corner, small and faint, as the web map's compact control does: not MapLibre's own
   * (i), which MapLibre lays out inside the camera's content inset (the sheet's band) and so floated about 160 pt up the map.
   */
  private func configureAttributionText() {
    mapView.attributionButton.isHidden = true
    var info = UIButton.Configuration.plain()
    info.image = UIImage(systemName: "info.circle", withConfiguration: UIImage.SymbolConfiguration(pointSize: 12, weight: .regular))
    info.baseForegroundColor = UIColor(white: 0.25, alpha: 0.55)
    info.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 6, bottom: 6, trailing: 6) // a 24 pt tap target round a 12 pt glyph
    attributionInfo.configuration = info
    attributionInfo.accessibilityLabel = "Map data attribution"
    attributionInfo.addAction(UIAction { [weak self] _ in self?.showAttribution() }, for: .touchUpInside)

    var config = UIButton.Configuration.plain()
    config.attributedTitle = AttributedString("© OpenMapTiles © OpenStreetMap", attributes: AttributeContainer([
      .font: UIFont.systemFont(ofSize: 10, weight: .medium),
      .foregroundColor: UIColor(white: 0.2, alpha: 1),
    ]))
    config.contentInsets = NSDirectionalEdgeInsets(top: 2, leading: 6, bottom: 2, trailing: 6)
    config.background.backgroundColor = UIColor(white: 1, alpha: 0.78)
    config.background.cornerRadius = 8
    attributionText.configuration = config
    attributionText.accessibilityLabel = "Map data © OpenMapTiles © OpenStreetMap contributors"
    // The same sheet as the (i): the data sources and their licences.
    attributionText.addAction(UIAction { [weak self] _ in self?.showAttribution() }, for: .touchUpInside)

    for v in [attributionInfo, attributionText] {
      v.translatesAutoresizingMaskIntoConstraints = false
      mapView.addSubview(v)
    }
    let safe = mapView.safeAreaLayoutGuide
    // In the home indicator's corner on a phone that has one, a few points off the bottom edge on one that does not.
    let low = attributionInfo.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: 14)
    low.priority = .defaultHigh
    NSLayoutConstraint.activate([
      attributionInfo.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 2),
      attributionInfo.bottomAnchor.constraint(lessThanOrEqualTo: mapView.bottomAnchor, constant: -2),
      low,
      attributionText.leadingAnchor.constraint(equalTo: attributionInfo.trailingAnchor),
      attributionText.centerYAnchor.constraint(equalTo: attributionInfo.centerYAnchor),
    ])
  }

  private func showAttribution() {
    mapView.showAttribution(attributionInfo)
  }

  /** The five seconds start once the map is first drawn in full and on screen, so a slow style load never uses them up unseen. */
  private func startAttributionClockIfShown() {
    guard !attributionClockStarted, !attributionCollapsed, !attributionText.isHidden, scene.profile.visibility == "visible" else { return }
    attributionClockStarted = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in self?.collapseAttributionText() }
  }

  private func collapseAttributionText() {
    guard !attributionCollapsed else { return }
    attributionCollapsed = true
    UIView.animate(withDuration: 0.35, animations: { self.attributionText.alpha = 0 }, completion: { _ in self.attributionText.isHidden = true })
  }

  // MARK: - Native Camera Execution & Bounded Automatic Zoom Fitting

  private func edgeInsets(_ i: WireInsets) -> UIEdgeInsets {
    UIEdgeInsets(top: CGFloat(i.top), left: CGFloat(i.left), bottom: CGFloat(i.bottom), right: CGFloat(i.right))
  }

  private func normalizeHeading(_ deg: Double) -> Double {
    (deg.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
  }

  private func currentCameraAxes() -> WireCameraAxes {
    let c = mapView.centerCoordinate
    var b = mapView.direction
    if b > 180 { b -= 360 }
    let tilt: WireTiltLevel = mapView.camera.pitch > Self.tiltThresholdDeg ? .tilted : .flat
    return WireCameraAxes(center: [c.longitude, c.latitude], zoom: mapView.zoomLevel, bearingDeg: b, tilt: tilt)
  }

  private func resolveTargetAxes(for cmd: WireCameraCommand, insets: WireInsets, forceFlat: Bool) -> WireCameraAxes {
    let cur = currentCameraAxes()
    if cmd.target.kind == "axes", let a = cmd.target.axes {
      return WireCameraAxes(
        center: (a.center?.count == 2) ? a.center! : cur.center,
        zoom: a.zoom ?? cur.zoom,
        bearingDeg: a.bearingDeg ?? cur.bearingDeg,
        tilt: forceFlat ? .flat : (a.tilt ?? cur.tilt)
      )
    }
    guard cmd.target.kind == "fit", let targets = cmd.target.targets, let c = cmd.target.constraints else {
      return cur
    }
    let mutable = Set(c.mutableAxes)
    let wantBearing = mutable.contains(.bearing) ? (c.bearingDeg ?? cur.bearingDeg) : cur.bearingDeg
    let wantTilt: WireTiltLevel = forceFlat ? .flat : (mutable.contains(.tilt) ? (c.tilt ?? cur.tilt) : cur.tilt)
    let pitchDeg: CGFloat = wantTilt == .tilted ? Self.tiltedPitchDeg : 0

    let reqPts = targets.filter { $0.priority == "required" }.flatMap(\.points)
    let prefPts = targets.filter { $0.priority != "required" }.flatMap(\.points)
    let allPts = reqPts + prefPts
    guard !allPts.isEmpty else {
      return WireCameraAxes(center: cur.center, zoom: cur.zoom, bearingDeg: wantBearing, tilt: wantTilt)
    }

    let preferredZoom = c.preferredZoom ?? cur.zoom
    let maxOut = c.maxAutoZoomOut ?? (c.zoomRange.max - c.zoomRange.min)
    let zoomFloor = max(c.zoomRange.min, preferredZoom - maxOut)
    let zoomCeiling = c.zoomRange.max
    // The fit keeps `marginPt` clear inside the band, clamped to a quarter of the band (as framing watches clamp it).
    let bandW = Double(mapView.bounds.width) - insets.left - insets.right
    let bandH = Double(mapView.bounds.height) - insets.top - insets.bottom
    let mx = max(0, min(c.marginPt ?? 0, bandW / 4)), my = max(0, min(c.marginPt ?? 0, bandH / 4))
    let uiInsets = edgeInsets(WireInsets(top: insets.top + my, right: insets.right + mx, bottom: insets.bottom + my, left: insets.left + mx))

    func fitPoints(_ pts: [[Double]]) -> (center: CLLocationCoordinate2D, zoom: Double)? {
      let coords = pts.compactMap { p -> CLLocationCoordinate2D? in
        p.count == 2 ? CLLocationCoordinate2D(latitude: p[1], longitude: p[0]) : nil
      }
      guard !coords.isEmpty else { return nil }
      if coords.count == 1 {
        return (coords[0], min(zoomCeiling, max(zoomFloor, preferredZoom)))
      }
      let poly = MLNPolyline(coordinates: coords, count: UInt(coords.count))
      let seed = MLNMapCamera(lookingAtCenter: coords[0], altitude: mapView.camera.altitude, pitch: pitchDeg, heading: normalizeHeading(wantBearing))
      let fitted = mapView.camera(seed, fitting: poly, edgePadding: paddingBeyondContentInset(uiInsets))
      let z = MLNZoomLevelForAltitude(fitted.altitude, pitchDeg, fitted.centerCoordinate.latitude, mapView.bounds.size)
      return (fitted.centerCoordinate, z)
    }

    // Bounded automatic zoom precedence (Contract §4):
    // 1. Try fitting all targets (required + preferred). If fitted zoom >= zoomFloor, use min(preferredZoom, fittedZoom).
    // 2. Otherwise shed preferred targets and fit required targets within [zoomFloor, zoomCeiling].
    var chosen = fitPoints(allPts)
    if let ch = chosen, ch.zoom < zoomFloor, !reqPts.isEmpty {
      chosen = fitPoints(reqPts)
    }
    guard let result = chosen else {
      return WireCameraAxes(center: cur.center, zoom: cur.zoom, bearingDeg: wantBearing, tilt: wantTilt)
    }
    let finalCenter = mutable.contains(.center) ? [result.center.longitude, result.center.latitude] : cur.center
    let rawZoom = min(preferredZoom, result.zoom)
    let finalZoom = mutable.contains(.zoom) ? min(zoomCeiling, max(zoomFloor, rawZoom)) : cur.zoom
    return WireCameraAxes(center: finalCenter, zoom: finalZoom, bearingDeg: wantBearing, tilt: wantTilt)
  }

  private func applyCameraAxes(
    _ axes: WireCameraAxes,
    insets: WireInsets,
    animated: Bool,
    durationSec: TimeInterval,
    completion: (() -> Void)?
  ) {
    let center = CLLocationCoordinate2D(latitude: axes.center[1], longitude: axes.center[0])
    let pitchDeg: CGFloat = axes.tilt == .tilted ? Self.tiltedPitchDeg : 0
    let alt = MLNAltitudeForZoomLevel(axes.zoom, pitchDeg, center.latitude, mapView.bounds.size)
    let cam = MLNMapCamera(lookingAtCenter: center, altitude: alt, pitch: pitchDeg, heading: normalizeHeading(axes.bearingDeg))
    let uiInsets = edgeInsets(insets)

    applyingProgrammaticCamera = true
    if !animated {
      if mapView.contentInset != uiInsets {
        mapView.setContentInset(uiInsets, animated: false, completionHandler: nil)
      }
      mapView.setCamera(cam, animated: false)
      applyingProgrammaticCamera = false
      overlay?.cameraDidChange()
      completion?()
    } else {
      // MapLibre adds contentInset to edgePadding: pass only the difference, so the band is padded once, then commit the inset (the
      // centre is already where the band puts it, so committing it moves nothing).
      mapView.setCamera(
        cam,
        withDuration: durationSec,
        animationTimingFunction: NativeRendererController.settleCurve,
        edgePadding: paddingBeyondContentInset(uiInsets),
        completionHandler: { [weak self] in
          if let self, self.mapView.contentInset != uiInsets {
            self.applyingProgrammaticCamera = true
            self.mapView.setContentInset(uiInsets, animated: false, completionHandler: nil)
            self.applyingProgrammaticCamera = false
          }
          completion?()
        }
      )
      applyingProgrammaticCamera = false
    }
  }

  /** The edge padding that, added to the map's current contentInset (as MapLibre does), pads the camera by exactly `want`. */
  private func paddingBeyondContentInset(_ want: UIEdgeInsets) -> UIEdgeInsets {
    let c = mapView.contentInset
    return UIEdgeInsets(top: want.top - c.top, left: want.left - c.left, bottom: want.bottom - c.bottom, right: want.right - c.right)
  }

  private func haltNativeAnimation() {
    activeCommandId = nil
    applyingProgrammaticCamera = true
    mapView.setCamera(mapView.camera, animated: false)
    applyingProgrammaticCamera = false
    applyViewport(scene.viewport) // the stopped command never commits its band
  }

  // MARK: - Prototype: labels avoid bus paths

  /**
   * A prototype switch: a launch argument (`-Name value`) also stays set for later launches from the home screen. Debug builds only: a
   * value a dev build saved must not change a release installed over it.
   */
  private static func prototypeSetting(_ name: String) -> String? {
    #if DEBUG
      let d = UserDefaults.standard
      if let arg = d.volatileDomain(forName: UserDefaults.argumentDomain)[name] { d.set("\(arg)", forKey: name) }
      return d.string(forKey: name)
    #else
      return nil
    #endif
  }

  /**
   * Which buses' roads are label obstacles: the Debug tab's switch (the render profile's `labelsAvoidBusPaths`), unless this launch
   * passed `-TPBusPathObstacles off|near|all` (that launch only: an old test launch must not override the switch for good).
   */
  static let launchPathObstacleMode: String? = {
    let d = UserDefaults.standard
    d.removeObject(forKey: "TPBusPathObstacles") // persisted by earlier prototype builds
    #if DEBUG
      return d.volatileDomain(forName: UserDefaults.argumentDomain)["TPBusPathObstacles"].map { "\($0)" }
    #else
      return nil
    #endif
  }()
  private var pathObstacleRoles: Set<WireTransitRole>? {
    #if DEBUG
      let mode = Self.launchPathObstacleMode ?? scene.profile.labelsAvoidBusPaths ?? "off"
    #else
      let mode = "off" // a debug experiment: never in a release build
    #endif
    switch mode {
    case "near": return [.focused, .relevant] // the buses that matter here: focused, the route's, those heading for the open stop
    case "all": return [.focused, .relevant, .context]
    default: return nil
    }
  }
  /** `-TPBusPathAheadM 250`: how far ahead of each bus its road is kept clear. */
  static let pathAheadM = Double(prototypeSetting("TPBusPathAheadM") ?? "") ?? 250
  /** `-TPBusPathObstaclesVisible YES`: draw the obstacles faintly, for screenshots. */
  static let pathObstaclesVisible = ["yes", "true", "1"].contains((prototypeSetting("TPBusPathObstaclesVisible") ?? "").lowercased())
  /** `-TPBusPathPills NO`: the pills ignore the paths (only stop, route-stop and basemap labels avoid them). Default: pills avoid them too. */
  static let pathPills = !["no", "false", "0"].contains((prototypeSetting("TPBusPathPills") ?? "").lowercased())

  /** How far round a pill's anchor (points, at the zoom the obstacles are built at) bus roads are not obstacles. */
  static let pillClearPt = Double(prototypeSetting("TPBusPathPillClearPt") ?? "") ?? 60

  private var lastObstacleCheck: CFTimeInterval = 0
  private var obstacleS: [String: Double] = [:]

  private static func obstacleImage() -> UIImage {
    let size = CGSize(width: 10, height: 10)
    return UIGraphicsImageRenderer(size: size).image { ctx in
      UIColor(red: 0.85, green: 0.1, blue: 0.1, alpha: 1).setFill()
      ctx.cgContext.fillEllipse(in: CGRect(origin: .zero, size: size))
    }
  }

  /**
   * Rebuilds the obstacle lines when the set of buses changes or one has moved 30 m since (checked at most twice a second, on motion
   * steps): each rebuild re-runs label placement, so the lines change every few seconds rather than every frame.
   */
  private func syncPathObstacles() {
    guard let roles = pathObstacleRoles, styleLoaded, let style = mapView.style else { return }
    let now = CACurrentMediaTime()
    guard now - lastObstacleCheck >= 0.5 else { return }
    lastObstacleCheck = now
    let t0 = now
    let stretches = fleet.stretchesAhead(roles: roles, behindM: 15, aheadM: Self.pathAheadM)
    let moved = Set(stretches.map(\.id)) != Set(obstacleS.keys) || stretches.contains { abs($0.s - (obstacleS[$0.id] ?? -1e9)) > 30 }
    guard moved else { return }
    obstacleS = Dictionary(uniqueKeysWithValues: stretches.map { ($0.id, $0.s) })
    // Never near a pill's own marker: a pill whose marker sits on a bus's road (a boarding side usually does) would otherwise find every
    // spot round it blocked and not be placed at all. Within `pillClearPt` of an anchor the road is left free for the pill.
    let clearM = Self.pillClearPt * LaneStyle.mppZ0 / pow(2, mapView.zoomLevel)
    let anchors = (scene.context.callouts ?? []).compactMap { $0.anchor.count == 2 ? $0.anchor : nil }
    var lines: [MLNPolylineFeature] = []
    for st in stretches {
      guard !anchors.isEmpty else { // no pills: the road as it is (resampling every road costs ~20 ms with a city of buses)
        var coords = st.points.map { CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) }
        lines.append(MLNPolylineFeature(coordinates: &coords, count: UInt(coords.count)))
        continue
      }
      let samples = LaneStyle.densify(st.points, step: 4)
      var run: [CLLocationCoordinate2D] = []
      func flush() {
        if run.count >= 2 { lines.append(MLNPolylineFeature(coordinates: &run, count: UInt(run.count))) }
        run = []
      }
      for i in 0 ..< samples.count {
        let lon = samples.lon[i], lat = samples.lat[i], k = cos(lat * .pi / 180)
        let near = anchors.contains { a in hypot((a[0] - lon) * LaneStyle.mPerDeg * k, (a[1] - lat) * LaneStyle.mPerDeg) < clearM }
        if near { flush() } else { run.append(CLLocationCoordinate2D(latitude: lat, longitude: lon)) }
      }
      flush()
    }
    writeSource(style, Src.pathObstacles, lines)
    #if DEBUG
      MapDrawProbe.shared.noteObstacles(ms: (CACurrentMediaTime() - t0) * 1000, lines: lines.count, points: stretches.reduce(0) { $0 + $1.points.count })
    #endif
  }

  #if DEBUG
    /** Pills on screen now, and pills sent: a pill that an obstacle leaves no spot for is not placed at all. */
    private func pillsPlaced() -> (shown: Int, sent: Int) {
      guard styleLoaded else { return (0, 0) }
      let shown = Set(mapView.visibleFeatures(in: mapView.bounds, styleLayerIdentifiers: [Layer.callout]).compactMap { $0.attribute(forKey: "id") as? String })
      let sent = (scene.context.callouts ?? []).filter { c in
        let p = mapView.convert(CLLocationCoordinate2D(latitude: c.anchor[1], longitude: c.anchor[0]), toPointTo: mapView)
        return mapView.bounds.contains(p)
      }
      return (shown.count, sent.count)
    }
  #endif

  // MARK: - Compiled Private MapLibre Layers

  /** A lane's road width in points by zoom: its feature's `w` metres (the lane width unless the road carries its own) times `factor`. */
  private static func metresWide(_ factor: Double) -> NSExpression {
    NSExpression(mglJSONObject: ["interpolate", ["linear"], ["zoom"]] + [14.0, 16, 17, 18, 19, 20, 22].flatMap { z -> [Any] in
      [z, ["*", ["get", "w"], factor * LaneStyle.metresToPt(1, zoom: z)]]
    })
  }

  /** A lane's colour faded along `line-progress` (its distance from the stop) by LaneStyle.fade, its alphas times `scale`. */
  private static func laneGradient(_ hex: String, scale: Double = 1) -> NSExpression {
    let c = UIColor(hexString: hex)
    var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 1
    c.getRed(&r, green: &g, blue: &b, alpha: &a)
    return NSExpression(mglJSONObject: ["interpolate", ["linear"], ["line-progress"]] + LaneStyle.fade.sorted { $0.at < $1.at }.flatMap { k -> [Any] in
      // A CSS colour string: the style's colour parser reads it, with no NSExpression colour function in between.
      [k.at, String(format: "rgba(%.0f, %.0f, %.0f, %.3f)", Double(r) * 255, Double(g) * 255, Double(b) * 255, min(1, k.alpha * scale))]
    })
  }

  /** `a` moved `t` of the way to `b` (the web map's `mix`). */
  private static func mix(_ a: String, _ b: String, _ t: Double) -> String {
    func rgb(_ h: String) -> [Double] {
      let v = Int(h.dropFirst(), radix: 16) ?? 0
      return [Double((v >> 16) & 255), Double((v >> 8) & 255), Double(v & 255)]
    }
    let A = rgb(a), B = rgb(b)
    return "#" + zip(A, B).map { String(format: "%02x", Int(($0 + ($1 - $0) * t).rounded())) }.joined()
  }

  /**
   * OSM's own bus stops and stations (POI class `bus`) leave every basemap POI layer: our stops are the bus stops on this map. The page's
   * themed style already filters them (core/theme.ts themeStyle); this also covers the bundled style the plugin falls back to.
   */
  private static func dropBasemapBusStops(in style: MLNStyle) {
    let notBus = NSPredicate(format: "%K != %@", "class", "bus")
    for layer in style.layers {
      guard let sym = layer as? MLNSymbolStyleLayer, sym.sourceLayerIdentifier == "poi" else { continue }
      sym.predicate = sym.predicate.map { NSCompoundPredicate(andPredicateWithSubpredicates: [$0, notBus]) } ?? notBus
    }
  }

  /**
   * One chevron image per palette colour for the still chevrons, as the web map drew its `chev` icons: a 32 pt box pointing east, tip 6 pt
   * ahead of the centre, wings 5 pt behind and 9 pt to either side, a white casing under the side's colour (LaneStyle widths).
   */
  private func registerChevronImages(in style: MLNStyle) {
    for (k, hex) in Self.paletteHex.enumerated() {
      let img = UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32)).image { ctx in
        let g = ctx.cgContext
        g.setLineCap(.round)
        g.setLineJoin(.round)
        for (width, color) in [(5.5, UIColor(white: 1, alpha: LaneStyle.casingAlpha)), (3.5, UIColor(hexString: hex))] {
          g.beginPath()
          g.move(to: CGPoint(x: 11, y: 7))
          g.addLine(to: CGPoint(x: 22, y: 16))
          g.addLine(to: CGPoint(x: 11, y: 25))
          g.setLineWidth(width)
          g.setStrokeColor(color.cgColor)
          g.strokePath()
        }
      }
      style.setImage(img, forName: "tpbus-chev\(k)")
    }
  }

  private func installPrivateLayers(in style: MLNStyle) {
    /** Below the style's callout layer, so pills and the marker obstacles stay on top and are placed first. */
    func addBelowCallouts(_ layer: MLNStyleLayer) {
      if let top = style.layer(withIdentifier: Layer.callout) { style.insertLayer(layer, below: top) } else { style.addLayer(layer) }
    }
    func emptySource(_ id: String) -> MLNShapeSource {
      if let existing = style.source(withIdentifier: id) as? MLNShapeSource { return existing }
      let src = MLNShapeSource(identifier: id, shape: MLNShapeCollection(shapes: []), options: nil)
      style.addSource(src)
      return src
    }

    let hlPolySrc = emptySource(Src.highlightPolygons)
    let hlLineSrc = emptySource(Src.highlightLines)
    let rtSrc = emptySource(Src.routes)
    let rtApproxSrc = emptySource(Src.routeApprox)
    let rtStopSrc = emptySource(Src.routeStops)
    let stopSrc = emptySource(Src.stops)
    let stopActiveSrc = emptySource(Src.stopsActive)
    shownBaseStops = nil
    shownCatalogLanguage = nil
    shownActiveIds = nil
    shownAnyOpen = nil
    let sigSrc = emptySource(Src.signals)
    let rAccSrc = emptySource(Src.riderAccuracy)
    let rConeSrc = emptySource(Src.riderCone)
    let rDotSrc = emptySource(Src.riderDot)

    // 1. Highlights (separate polygon and line sources so lines are never auto-closed as fills)
    let hlFill = MLNFillStyleLayer(identifier: Layer.highlightFill, source: hlPolySrc)
    hlFill.fillColor = NSExpression(forConstantValue: UIColor(red: 0.15, green: 0.35, blue: 0.56, alpha: 0.22))
    addBelowCallouts(hlFill)

    let hlLine = MLNLineStyleLayer(identifier: Layer.highlightLine, source: hlLineSrc)
    // Lines in their boarding side's palette colour (feature `color`); the ride's approach has its own layers (3c).
    hlLine.lineColor = NSExpression(format: "CAST(color, 'UIColor')")
    hlLine.lineOpacity = NSExpression(format: "TERNARY(selected == 1, 0.92, 0.6)")
    hlLine.lineWidth = NSExpression(format: "TERNARY(selected == 1, 5.0, 4.0)")
    hlLine.lineCap = NSExpression(forConstantValue: "round")
    hlLine.predicate = NSPredicate(format: "kind != 'crossing'") // crossings are zebras (1c)
    addBelowCallouts(hlLine)

    // 1b. The stop view's lanes, as the web map draws them (backends/gl-js/map-adapter.ts, `st-lane`/`st-edge`/`st-ghost`/`st-bay`): the selected
    // side's road a wide pale wash with crisp edges in its colour, strongest at the stop and fading out along the lane (each lane runs
    // from the stop outwards, so `line-progress` is the distance from the stop), plus its boarding bay; the other sides a thin muted
    // centre line. A line gradient cannot read feature data, so there is one layer per palette colour. The lanes lie on the road: they go
    // under the 3D buildings, which cover them. Chevrons are LaneChevronView, above the map.
    if style.source(withIdentifier: Src.lanes) == nil {
      style.addSource(MLNShapeSource(identifier: Src.lanes, shape: nil, options: [.lineDistanceMetrics: true]))
    }
    let laneSrc = style.source(withIdentifier: Src.lanes)!
    let baySrc = emptySource(Src.bays)
    let buildings = style.layers.first { $0 is MLNFillExtrusionStyleLayer }
    func addLane(_ l: MLNStyleLayer) {
      if let b = buildings { style.insertLayer(l, below: b) } else { addBelowCallouts(l) }
    }
    for k in 0 ..< 5 {
      let ghost = MLNLineStyleLayer(identifier: Layer.laneGhost(k), source: laneSrc)
      ghost.predicate = NSPredicate(format: "ci == %d AND sel == 0", k)
      ghost.lineGradient = Self.laneGradient(Self.mix(Self.paletteHex[k], "#7d8f89", LaneStyle.ghostGrey))
      ghost.lineWidth = Self.byZoom([15: 1.2, 18: 2.4, 20: 4])
      ghost.lineOpacity = Self.byZoom([15.5: 0, 16.5: LaneStyle.unselectedDim])
      ghost.lineJoin = NSExpression(forConstantValue: "round")
      addLane(ghost)
    }
    // The other sides' chevrons stand still, so the map draws them (the web map's `st-chev-dim`): flat on the road, pointing the way buses
    // travel, fading along the lane, from zoom 15.5, under the selected side's wash. The selected side's march in LaneChevronView.
    registerChevronImages(in: style)
    let still = MLNSymbolStyleLayer(identifier: Layer.laneChevStill, source: emptySource(Src.laneChevrons))
    still.iconImageName = NSExpression(mglJSONObject: ["concat", "tpbus-chev", ["to-string", ["get", "ci"]]])
    still.iconRotation = NSExpression(forKeyPath: "rot")
    still.iconRotationAlignment = NSExpression(forConstantValue: "map")
    still.iconPitchAlignment = NSExpression(forConstantValue: "map")
    still.iconAllowsOverlap = NSExpression(forConstantValue: true)
    still.iconIgnoresPlacement = NSExpression(forConstantValue: true)
    still.iconScale = Self.byZoom([15: LaneStyle.scale(zoom: 15), 17: LaneStyle.scale(zoom: 17), 19: LaneStyle.scale(zoom: 19)])
    still.iconOpacity = NSExpression(mglJSONObject: ["interpolate", ["linear"], ["zoom"], 15.5, 0, 16.5, ["*", ["get", "f"], LaneStyle.stillOpacity]])
    addLane(still)
    for k in 0 ..< 5 {
      let wash = MLNLineStyleLayer(identifier: Layer.laneWash(k), source: laneSrc)
      wash.predicate = NSPredicate(format: "ci == %d AND sel == 1", k)
      wash.lineGradient = Self.laneGradient(Self.mix(Self.paletteHex[k], "#fbfaf2", LaneStyle.washLighten))
      wash.lineWidth = Self.metresWide(1)
      wash.lineBlur = NSExpression(forConstantValue: LaneStyle.washBlurPt)
      wash.lineOpacity = Self.byZoom([15: LaneStyle.washOpacity * LaneStyle.lowZoomStrength, 19: LaneStyle.washOpacity])
      wash.lineJoin = NSExpression(forConstantValue: "round")
      addLane(wash)
    }
    let bay = MLNLineStyleLayer(identifier: Layer.bay, source: baySrc)
    bay.lineColor = NSExpression(format: "CAST(color, 'UIColor')")
    bay.lineWidth = Self.metresWide(LaneStyle.bayWidthShare)
    bay.lineOpacity = Self.byZoom([15: LaneStyle.bayOpacity * LaneStyle.lowZoomStrength, 19: LaneStyle.bayOpacity])
    bay.lineJoin = NSExpression(forConstantValue: "round")
    addLane(bay)
    for k in 0 ..< 5 {
      let edge = MLNLineStyleLayer(identifier: Layer.laneEdge(k), source: laneSrc)
      edge.predicate = NSPredicate(format: "ci == %d AND sel == 1", k)
      edge.lineGradient = Self.laneGradient(Self.paletteHex[k], scale: 1.1)
      edge.lineWidth = Self.byZoom([15: LaneStyle.edgeWidthPt * 0.5, 18: LaneStyle.edgeWidthPt, 20: LaneStyle.edgeWidthPt * 1.8])
      edge.lineGapWidth = Self.metresWide(1)
      edge.lineOpacity = Self.byZoom([15: LaneStyle.edgeOpacity * LaneStyle.lowZoomStrength, 19: LaneStyle.edgeOpacity])
      edge.lineJoin = NSExpression(forConstantValue: "round")
      addLane(edge)
    }

    // 1c. Marked crossings near the open place, as the web map's `zebra`: a dashed line in the map theme's zebra colour, the stripes its
    // dashes (CrossingStyle). On the road over the lanes, under the platforms and the 3D buildings. Their colour comes with the base
    // map's (native-theme-paints.ts, by this layer's id); until then, the sage theme's.
    let crossing = MLNLineStyleLayer(identifier: Layer.crossing, source: hlLineSrc)
    crossing.predicate = NSPredicate(format: "kind == 'crossing'")
    crossing.lineColor = NSExpression(forConstantValue: UIColor(hexString: CrossingStyle.defaultHex))
    crossing.lineWidth = Self.byZoom(CrossingStyle.widthStops())
    crossing.lineDashPattern = NSExpression(forConstantValue: CrossingStyle.dash)
    crossing.lineOpacity = NSExpression(forConstantValue: CrossingStyle.opacity)
    crossing.lineCap = NSExpression(forConstantValue: "butt")
    crossing.lineJoin = NSExpression(forConstantValue: "round")
    addLane(crossing)

    // 1c. Mapped bus platforms near the open place, as the web map draws them (backends/gl-js/map-adapter.ts `isl-*`): pale in the colour of the side
    // each serves, with a kerb in its deep colour so it reads against the road and the lane wash; the selected side's at full strength,
    // the others at half. A platform mapped as an area is filled and kerbed; one mapped as a line is drawn 4.8 m wide over a 6.2 m kerb.
    // They lie on the road, over the lanes and under the 3D buildings.
    let islandSrc = emptySource(Src.islands)
    let islandOpacity = NSExpression(format: "TERNARY(sel == 1, 1.0, %@)", NSNumber(value: Self.islandDim))
    let islandArea = MLNFillStyleLayer(identifier: Layer.islandArea, source: islandSrc)
    islandArea.predicate = NSPredicate(format: "$geometryType == 'Polygon'")
    islandArea.fillColor = NSExpression(format: "CAST(fill, 'UIColor')")
    islandArea.fillOpacity = islandOpacity
    addLane(islandArea)
    let islandKerb = MLNLineStyleLayer(identifier: Layer.islandKerb, source: islandSrc)
    islandKerb.predicate = NSPredicate(format: "$geometryType == 'Polygon'")
    islandKerb.lineColor = NSExpression(format: "CAST(kerb, 'UIColor')")
    islandKerb.lineWidth = Self.metresWide(0.9)
    islandKerb.lineOpacity = islandOpacity
    addLane(islandKerb)
    let islandShadow = MLNLineStyleLayer(identifier: Layer.islandShadow, source: islandSrc)
    islandShadow.predicate = NSPredicate(format: "$geometryType == 'LineString'")
    islandShadow.lineColor = NSExpression(format: "CAST(kerb, 'UIColor')")
    islandShadow.lineWidth = Self.metresWide(6.2)
    islandShadow.lineOpacity = NSExpression(format: "TERNARY(sel == 1, 0.95, %@)", NSNumber(value: Self.islandDim * 0.95))
    islandShadow.lineJoin = NSExpression(forConstantValue: "round")
    addLane(islandShadow)
    let islandTop = MLNLineStyleLayer(identifier: Layer.islandTop, source: islandSrc)
    islandTop.predicate = NSPredicate(format: "$geometryType == 'LineString'")
    islandTop.lineColor = NSExpression(format: "CAST(fill, 'UIColor')")
    islandTop.lineWidth = Self.metresWide(4.8)
    islandTop.lineOpacity = islandOpacity
    islandTop.lineJoin = NSExpression(forConstantValue: "round")
    addLane(islandTop)

    // 2. Rider accuracy + heading cone (below transit overlays)
    let accLayer = MLNFillStyleLayer(identifier: Layer.riderAccuracy, source: rAccSrc)
    accLayer.fillColor = NSExpression(forConstantValue: UIColor(red: 0.16, green: 0.50, blue: 1.0, alpha: 0.14))
    accLayer.fillOutlineColor = NSExpression(forConstantValue: UIColor(red: 0.16, green: 0.50, blue: 1.0, alpha: 0.35))
    addBelowCallouts(accLayer)

    let coneLayer = MLNFillStyleLayer(identifier: Layer.riderCone, source: rConeSrc)
    coneLayer.fillColor = NSExpression(forConstantValue: UIColor(red: 0.16, green: 0.50, blue: 1.0, alpha: 0.28))
    addBelowCallouts(coneLayer)

    // 3. Routes (casing + solid + approx dashed)
    let rtCasing = MLNLineStyleLayer(identifier: Layer.routeCasing, source: rtSrc)
    rtCasing.lineColor = NSExpression(forConstantValue: UIColor.white)
    rtCasing.lineWidth = NSExpression(forConstantValue: 9)
    rtCasing.lineCap = NSExpression(forConstantValue: "round")
    rtCasing.lineJoin = NSExpression(forConstantValue: "round")
    addBelowCallouts(rtCasing)

    let rtLine = MLNLineStyleLayer(identifier: Layer.routeLine, source: rtSrc)
    rtLine.lineColor = NSExpression(format: "TERNARY(direction == 0, %@, %@)", UIColor(red: 0.08, green: 0.43, blue: 0.31, alpha: 1), UIColor(red: 0.18, green: 0.37, blue: 0.62, alpha: 1))
    rtLine.lineWidth = NSExpression(forConstantValue: 5)
    rtLine.lineCap = NSExpression(forConstantValue: "round")
    rtLine.lineJoin = NSExpression(forConstantValue: "round")
    // The stretches before your stop recede (RouteGeometry.opacity, ROUTE_PASSED_OPACITY), as on the web map.
    rtLine.lineOpacity = NSExpression(forKeyPath: "opacity")
    addBelowCallouts(rtLine)

    let rtApprox = MLNLineStyleLayer(identifier: Layer.routeApprox, source: rtApproxSrc)
    rtApprox.lineColor = NSExpression(format: "TERNARY(direction == 0, %@, %@)", UIColor(red: 0.08, green: 0.43, blue: 0.31, alpha: 1), UIColor(red: 0.18, green: 0.37, blue: 0.62, alpha: 1))
    rtApprox.lineWidth = NSExpression(forConstantValue: 5)
    rtApprox.lineDashPattern = NSExpression(forConstantValue: [1.2, 1.8])
    rtApprox.lineOpacity = NSExpression(forKeyPath: "opacity")
    addBelowCallouts(rtApprox)

    // Still white chevrons along the solid route line, pointing the way the bus travels (each feature runs from one stop to the next), as the
    // web map's `rt-chev`: a 12 pt box pointing east, the chevron inside the 5 pt line. Not on the dashed approximate stretches.
    style.setImage(UIGraphicsImageRenderer(size: CGSize(width: 12, height: 12)).image { ctx in
      let g = ctx.cgContext
      g.setLineCap(.round)
      g.setLineJoin(.round)
      g.setLineWidth(1.5)
      g.setStrokeColor(UIColor.white.cgColor)
      g.beginPath()
      g.move(to: CGPoint(x: 4.75, y: 3.75))
      g.addLine(to: CGPoint(x: 7, y: 6))
      g.addLine(to: CGPoint(x: 4.75, y: 8.25))
      g.strokePath()
    }, forName: Layer.routeChev)
    let rtChev = MLNSymbolStyleLayer(identifier: Layer.routeChev, source: rtSrc)
    rtChev.minimumZoomLevel = 14
    rtChev.symbolPlacement = NSExpression(forConstantValue: "line")
    rtChev.symbolSpacing = NSExpression(forConstantValue: 72)
    rtChev.iconImageName = NSExpression(forConstantValue: Layer.routeChev)
    rtChev.iconRotationAlignment = NSExpression(forConstantValue: "map")
    rtChev.iconPitchAlignment = NSExpression(forConstantValue: "map")
    rtChev.iconAllowsOverlap = NSExpression(forConstantValue: true)
    rtChev.iconIgnoresPlacement = NSExpression(forConstantValue: true)
    rtChev.iconOpacity = NSExpression(forKeyPath: "opacity")
    addBelowCallouts(rtChev)

    // 3b. The route view's next bus, bold from the first stop ahead of it to the selected stop (the web map's approach path, bus-layer.ts):
    // over the route line, under its stop dots and names. The overlay draws the moving rest, from the bus to here.
    let nextBusSrc = emptySource(Src.nextBus)
    for (id, width, color) in [(Layer.nextBusCasing, 9.0, UIColor.white), (Layer.nextBusLine, 6.0, UIColor(hexString: Self.selectedHex))] {
      let l = MLNLineStyleLayer(identifier: id, source: nextBusSrc)
      l.lineColor = NSExpression(forConstantValue: color)
      l.lineWidth = NSExpression(forConstantValue: width)
      l.lineCap = NSExpression(forConstantValue: "round")
      l.lineJoin = NSExpression(forConstantValue: "round")
      addBelowCallouts(l)
    }

    // 3c. The ride's road ahead of the followed bus, as the web ride draws it (bootstrap.ts `rideAheadSource`): orange on a white casing, in place
    // of the route line (whose raw road shape zigzags at junctions; this is the smoothed path), widening as the camera comes in. While the
    // bus is off its route, the whole route thin and faint. It lies on the road, under the 3D buildings, as the web ride's does.
    let rideAheadSrc = emptySource(Src.rideAhead)
    func rideWidth(_ stops: [(Double, Double, Double)]) -> NSExpression {
      NSExpression(mglJSONObject: ["interpolate", ["linear"], ["zoom"]] + stops.flatMap { z, w, mutedW -> [Any] in
        [z, ["case", ["==", ["get", "muted"], 1], mutedW, w]]
      })
    }
    for (id, color, width, opacity) in [
      (Layer.rideAheadCasing, UIColor.white, rideWidth([(15, 7, 6), (18, 13, 10), (19, 18, 13)]), 0.7),
      (Layer.rideAheadLine, UIColor(hexString: Self.selectedHex), rideWidth([(15, 4, 3), (18, 8, 5), (19, 12, 7)]), 0.55),
    ] {
      let l = MLNLineStyleLayer(identifier: id, source: rideAheadSrc)
      l.lineColor = NSExpression(forConstantValue: color)
      l.lineWidth = width
      l.lineOpacity = NSExpression(mglJSONObject: ["case", ["==", ["get", "muted"], 1], opacity, 1])
      l.lineCap = NSExpression(forConstantValue: "round")
      l.lineJoin = NSExpression(forConstantValue: "round")
      addLane(l)
    }

    // 4. Binary traffic signal dots (subtle, context-gated; zero uncertainty UI)
    let sigLayer = MLNCircleStyleLayer(identifier: Layer.signalDot, source: sigSrc)
    sigLayer.circleRadius = NSExpression(forConstantValue: 4.5)
    sigLayer.circleColor = NSExpression(format: "TERNARY(state == 'green', %@, TERNARY(state == 'amber', %@, %@))", UIColor.systemGreen, UIColor.systemOrange, UIColor.systemRed)
    sigLayer.circleStrokeColor = NSExpression(forConstantValue: UIColor.white)
    sigLayer.circleStrokeWidth = NSExpression(forConstantValue: 1.5)
    sigLayer.circleOpacity = NSExpression(format: "TERNARY(look != nil, 0, 1)")
    sigLayer.circleStrokeOpacity = NSExpression(format: "TERNARY(look != nil, 0, 1)")
    addBelowCallouts(sigLayer)

    // Taipei-style heads (balls + arrow lamps + the route's movement), one image per look (SignalHeadImage)
    let headLayer = MLNSymbolStyleLayer(identifier: Layer.signalHead, source: sigSrc)
    headLayer.predicate = NSPredicate(format: "look != nil")
    headLayer.iconImageName = NSExpression(forKeyPath: "look")
    headLayer.iconAnchor = NSExpression(format: "TERNARY(kerb == 1, 'bottom-left', 'center')")
    headLayer.iconAllowsOverlap = NSExpression(forConstantValue: true)
    headLayer.iconIgnoresPlacement = NSExpression(forConstantValue: true)
    addBelowCallouts(headLayer)

    // 4b. YouBike stations (contract §20): a generic bicycle badge (not the operator's logo) from bikeMinZoom up while the scene shows
    // them, below the stops (added next), so a stop wins where both sit; the open card's station ringed.
    registerBikeImage(in: style)
    let bikeSrc = emptySource(Src.bikes)
    bikeSourceFilled = false
    let bikeRing = MLNCircleStyleLayer(identifier: Layer.bikeRing, source: bikeSrc)
    bikeRing.minimumZoomLevel = Float(Self.bikeMinZoom)
    bikeRing.predicate = NSPredicate(format: "id == %@", "")
    // Round the badge (12–14 pt), and from bikeCountZoom a count's 40 pt pill (bike-layer.ts `bike-ring`).
    // One zoom curve (no zoom step round a zoom interpolate, which MapLibre rejects): 16.49 → 16.5 is the jump.
    bikeRing.circleRadius = Self.byZoom([Self.bikeMinZoom: 9, 16: 10.5, Self.bikeCountZoom - 0.01: 10.75, Self.bikeCountZoom: 23])
    bikeRing.circleColor = NSExpression(forConstantValue: UIColor.clear)
    bikeRing.circleStrokeColor = NSExpression(forConstantValue: UIColor(hexString: Self.bikeHex))
    bikeRing.circleStrokeWidth = NSExpression(forConstantValue: 2.5)
    bikeRing.isVisible = false
    addBelowCallouts(bikeRing)
    let bikeIcon = MLNSymbolStyleLayer(identifier: Layer.bikeIcon, source: bikeSrc)
    bikeIcon.minimumZoomLevel = Float(Self.bikeMinZoom)
    bikeIcon.iconImageName = NSExpression(forConstantValue: "tpbus-bike")
    bikeIcon.iconScale = Self.byZoom(Self.bikeBadgeScale)
    bikeIcon.iconOpacity = Self.byZoom([Self.bikeMinZoom: 0, Self.bikeMinZoom + Self.bikeFadeZoom: 1])
    bikeDimmed = nil
    bikeIcon.iconAllowsOverlap = NSExpression(forConstantValue: true)
    bikeIcon.iconIgnoresPlacement = NSExpression(forConstantValue: false) // in the collision index: the base map's labels move off it
    bikeIcon.isVisible = false
    addBelowCallouts(bikeIcon)
    // Live counts (§20 `bikeCounts`) over the plain badges of the stations they name: below bikeCountZoom a disc in the count's tone
    // (normal adds nothing there), from it a pill with the number. Image and text are per-feature attributes (`dot`, `img`, `t`, `ink`).
    let countSrc = emptySource(Src.bikeCounts)
    bikeCountsWritten = false
    let countDot = MLNSymbolStyleLayer(identifier: Layer.bikeCountDot, source: countSrc)
    countDot.minimumZoomLevel = Float(Self.bikeMinZoom)
    countDot.maximumZoomLevel = Float(Self.bikeCountZoom)
    countDot.predicate = NSPredicate(format: "tone != 0")
    countDot.iconImageName = NSExpression(forKeyPath: "dot")
    countDot.iconScale = Self.byZoom(Self.bikeBadgeScale)
    countDot.iconOpacity = Self.byZoom([Self.bikeMinZoom: 0, Self.bikeMinZoom + Self.bikeFadeZoom: 1])
    countDot.iconAllowsOverlap = NSExpression(forConstantValue: true)
    countDot.iconIgnoresPlacement = NSExpression(forConstantValue: true)
    countDot.isVisible = false
    addBelowCallouts(countDot)
    let count = MLNSymbolStyleLayer(identifier: Layer.bikeCount, source: countSrc)
    count.minimumZoomLevel = Float(Self.bikeCountZoom)
    count.iconImageName = NSExpression(forKeyPath: "img")
    count.iconScale = NSExpression(forConstantValue: 1) // one size: 40 × 20
    count.iconAllowsOverlap = NSExpression(forConstantValue: true)
    count.iconIgnoresPlacement = NSExpression(forConstantValue: false)
    count.text = NSExpression(forKeyPath: "t")
    count.textFontNames = NSExpression(forConstantValue: ["Noto Sans Bold"])
    count.textFontSize = NSExpression(forConstantValue: 11)
    count.textOffset = NSExpression(forConstantValue: NSValue(cgVector: CGVector(dx: Self.bikePill.textDx / 11, dy: 0)))
    count.textColor = NSExpression(format: "CAST(ink, 'UIColor')") // a hex string attribute, as the highlights' `color`
    count.textAllowsOverlap = NSExpression(forConstantValue: true)
    count.textIgnoresPlacement = NSExpression(forConstantValue: true)
    count.isVisible = false
    addBelowCallouts(count)

    // 5. Boarding stops & built-in MapLibre C++ symbol collision for bilingual stop labels
    // Stop markers as the web map draws them (backends/gl-js/stop-layer.ts): a rounded square, tinted per stop (a template image is an SDF icon, so
    // its colour is data-driven and it gets a real halo), with a white bus on it from zoom 13.5. Sized by zoom only, as there.
    registerStopImages(in: style)
    let stopSize = Self.byZoom([11: 0.4, 13: 0.55, 15: 0.7, 17: 0.85, 19: 1.0])
    // Two sets of the same layers (StopSplit): the base set draws every side as plain context, with its dimming and the sides it leaves to
    // the active set as layer properties; the active set, above it, draws those few sides with per-stop colour, halo and dimming.
    func addStopLayers(source: MLNSource, dot: String, glyph: String, label: String, active: Bool) {
      // The base set's markers start at StopLOD.markerZoom, fading in over the dots; the open place's sides show at every zoom.
      let markerFade = Self.byZoom([StopLOD.markerZoom: 0, StopLOD.markerZoom + 0.5: 0.95])
      let stopDot = MLNSymbolStyleLayer(identifier: dot, source: source)
      stopDot.minimumZoomLevel = active ? 11 : Float(StopLOD.markerZoom)
      stopDot.iconImageName = NSExpression(forConstantValue: "tpbus-stop-sq")
      stopDot.iconScale = stopSize
      stopDot.iconColor = active ? NSExpression(format: "CAST(color, 'UIColor')") : NSExpression(forConstantValue: UIColor(red: 0x14 / 255, green: 0x6D / 255, blue: 0x50 / 255, alpha: 1)) /* stopHex */
      stopDot.iconHaloColor = NSExpression(forConstantValue: UIColor.white)
      stopDot.iconHaloWidth = active ? NSExpression(format: "TERNARY(selected == 1, 2.5, 1.6)") : NSExpression(forConstantValue: 1.6)
      stopDot.iconOpacity = active ? NSExpression(format: "TERNARY(dim == 1, 0.55, 0.95)") : markerFade
      stopDot.iconAllowsOverlap = NSExpression(forConstantValue: true)
      stopDot.iconIgnoresPlacement = NSExpression(forConstantValue: false) // in the collision index: the base map's labels move off it
      stopDot.iconPitchAlignment = NSExpression(forConstantValue: "viewport")
      stopDot.iconRotationAlignment = NSExpression(forConstantValue: "viewport")
      addBelowCallouts(stopDot)

      let stopGlyph = MLNSymbolStyleLayer(identifier: glyph, source: source)
      stopGlyph.minimumZoomLevel = active ? 13.5 : Float(StopLOD.markerZoom)
      stopGlyph.iconImageName = NSExpression(forConstantValue: "tpbus-stop-bus")
      stopGlyph.iconScale = stopSize
      stopGlyph.iconOpacity = active ? NSExpression(format: "TERNARY(dim == 1, 0.55, 0.95)") : markerFade
      stopGlyph.iconAllowsOverlap = NSExpression(forConstantValue: true)
      stopGlyph.iconIgnoresPlacement = NSExpression(forConstantValue: true)
      stopGlyph.iconPitchAlignment = NSExpression(forConstantValue: "viewport")
      stopGlyph.iconRotationAlignment = NSExpression(forConstantValue: "viewport")
      addBelowCallouts(stopGlyph)

      let stopLabel = MLNSymbolStyleLayer(identifier: label, source: source)
      // The base set names the places by how spread out they are (their StopLOD dot zoom `dz`): at z14 the first two tiers' (only the
      // first tier's left one name on a downtown screen), from 15 the third's, from 16 all. The open place's sides (active set) are always named.
      stopLabel.text = active
        ? NSExpression(forKeyPath: "label")
        : NSExpression(mglJSONObject: [
          "step", ["zoom"],
          ["case", ["<=", ["get", "dz"], StopLOD.tiers[1].zoom], ["get", "label"], ""],
          15, ["case", ["<=", ["get", "dz"], StopLOD.tiers[2].zoom], ["get", "label"], ""],
          16, ["get", "label"],
        ])
      stopLabel.textFontNames = NSExpression(forConstantValue: ["Noto Sans Bold"])
      stopLabel.textFontSize = Self.byZoom([13: 11.5, 16: 13]) // capped: the names stay below the map's open callouts
      stopLabel.textColor = NSExpression(forConstantValue: UIColor(red: 0x1F / 255, green: 0x5A / 255, blue: 0x47 / 255, alpha: 1))
      if !active { stopLabel.minimumZoomLevel = Float(StopLOD.markerZoom) } // the dots carry no names
      stopLabel.textOpacity = active ? NSExpression(format: "TERNARY(dim == 1, 0.6, 1.0)") : Self.byZoom([StopLOD.markerZoom: 0, StopLOD.markerZoom + 0.5: 1])
      stopLabel.maximumTextWidth = NSExpression(forConstantValue: 8)
      stopLabel.textHaloColor = NSExpression(forConstantValue: UIColor.white)
      stopLabel.textHaloWidth = NSExpression(forConstantValue: 1.5)
      stopLabel.textRadialOffset = NSExpression(forConstantValue: 0.95)
      stopLabel.textPadding = NSExpression(forConstantValue: 3.0)
      stopLabel.textVariableAnchor = NSExpression(forConstantValue: ["top", "bottom", "left", "right"])
      stopLabel.symbolSortKey = NSExpression(forKeyPath: "sortKey")
      addBelowCallouts(stopLabel)
    }
    // Touch feedback under the stop markers: a soft disc in the selection colour on the stop a finger has just touched (pressStop).
    let pressGlow = MLNCircleStyleLayer(identifier: Layer.press, source: emptySource(Src.press))
    pressGlow.circleRadius = Self.byZoom([11: 12, 15: 18, 18: 24])
    pressGlow.circleColor = NSExpression(forConstantValue: UIColor(hexString: Self.selectedHex))
    pressGlow.circleBlur = NSExpression(forConstantValue: 0.55)
    pressGlow.circleOpacity = NSExpression(forConstantValue: 0)
    pressGlow.circleOpacityTransition = MLNTransition(duration: 0.08, delay: 0)
    addBelowCallouts(pressGlow)
    // Zoomed out, each place is one small dot without a name (its lead side's), and fewer of them further out (StopLOD): one layer per
    // tier, culled below the zoom its dots fade in from, so a dot not shown neither draws nor answers a tap. They fade out as the markers
    // fade in.
    for (z, id) in zip(StopLOD.tiers.map(\.zoom) + [StopLOD.allZoom], Layer.stopLodDots) {
      let dots = MLNCircleStyleLayer(identifier: id, source: stopSrc)
      dots.predicate = Self.lodDotPredicate(zoom: z, leaveOut: nil)
      dots.minimumZoomLevel = Float(z - 0.5)
      dots.maximumZoomLevel = Float(StopLOD.markerZoom + 0.5)
      dots.circleRadius = Self.byZoom([10.5: 1.8, 12: 2.4, 13: 3, 14: 3.6])
      dots.circleColor = NSExpression(forConstantValue: UIColor(hexString: Self.stopHex))
      dots.circleStrokeColor = NSExpression(forConstantValue: UIColor.white)
      dots.circleStrokeWidth = Self.byZoom([11: 0.7, 14: 1.2])
      let fade = Self.byZoom([z - 0.5: 0, z: 0.95, StopLOD.markerZoom: 0.95, StopLOD.markerZoom + 0.5: 0])
      dots.circleOpacity = fade
      dots.circleStrokeOpacity = fade
      addBelowCallouts(dots)
    }
    addStopLayers(source: stopSrc, dot: Layer.stopDot, glyph: Layer.stopGlyph, label: Layer.stopLabel, active: false)
    // Close in, a side that shares its place's name (within 60 m of the named side, StopLabels) shows it too once it is far enough from
    // that side on screen to read as a stop of its own (StopLOD.sideNameZoom), placed after the places' own names.
    for (z, id) in zip(StopLOD.sideNameZooms, Layer.stopSideLabels) {
      guard let named = style.layer(withIdentifier: Layer.stopLabel) as? MLNSymbolStyleLayer else { break }
      let l = MLNSymbolStyleLayer(identifier: id, source: stopSrc)
      l.predicate = Self.sideLabelPredicate(zoom: z, leaveOut: nil)
      l.minimumZoomLevel = Float(z)
      l.text = NSExpression(forKeyPath: "name")
      l.textFontNames = named.textFontNames
      l.textFontSize = named.textFontSize
      l.textColor = named.textColor
      l.maximumTextWidth = named.maximumTextWidth
      l.textHaloColor = named.textHaloColor
      l.textHaloWidth = named.textHaloWidth
      l.textRadialOffset = named.textRadialOffset
      l.textPadding = named.textPadding
      l.textVariableAnchor = named.textVariableAnchor
      l.textOpacity = Self.byZoom([z: 0, z + 0.3: 1])
      l.symbolSortKey = NSExpression(format: "sortKey + 1000")
      addBelowCallouts(l)
    }
    // The free map's carousel card in view (`glow`): a soft halo in its colour under its marker, so the eye finds the card's stop on the
    // map. Steady, no pulse (product north star: no animated emphasis on spatial visuals).
    let stopGlow = MLNCircleStyleLayer(identifier: Layer.stopGlowActive, source: stopActiveSrc)
    stopGlow.predicate = NSPredicate(format: "glow == 1")
    stopGlow.minimumZoomLevel = 11
    stopGlow.circleRadius = Self.byZoom([11: 11, 13: 14, 15: 18, 17: 22, 19: 26])
    stopGlow.circleColor = NSExpression(format: "CAST(color, 'UIColor')")
    stopGlow.circleBlur = NSExpression(forConstantValue: 0.75)
    stopGlow.circleOpacity = NSExpression(forConstantValue: 0.6)
    stopGlow.circlePitchAlignment = NSExpression(forConstantValue: "viewport")
    addBelowCallouts(stopGlow)
    addStopLayers(source: stopActiveSrc, dot: Layer.stopDotActive, glyph: Layer.stopGlyphActive, label: Layer.stopLabelActive, active: true)

    // 6. Route stop occurrences
    let rsHalo = MLNCircleStyleLayer(identifier: Layer.routeStopHalo, source: rtStopSrc)
    rsHalo.predicate = NSPredicate(format: "isSelected == 1 OR isContext == 1")
    rsHalo.circleRadius = NSExpression(format: "TERNARY(isSelected == 1, 16, 13)")
    rsHalo.circleColor = NSExpression(format: "TERNARY(isSelected == 1, %@, %@)", UIColor(red: 0.78, green: 0.44, blue: 0.23, alpha: 0.22), UIColor(red: 0.15, green: 0.35, blue: 0.56, alpha: 0.18))
    addBelowCallouts(rsHalo)

    // A plain stop is a small white tick inside the route line zoomed out, and a white dot ringed in the line's colour close in
    // (RouteStopLOD.dotRadius / dotRing), so the line carries the route instead of a chain of beads. Your stop and the selected one keep
    // their size, and so does the ride destination inside its ring.
    let rsDot = MLNCircleStyleLayer(identifier: Layer.routeStop, source: rtStopSrc)
    let focusOr = { (plain: Double, selected: Double, context: Double, destination: Double) -> Any in
      ["case", ["==", ["get", "isSelected"], 1], selected, ["==", ["get", "isContext"], 1], context,
       ["==", ["get", "isRideDestination"], 1], destination, plain] as [Any]
    }
    rsDot.circleRadius = NSExpression(mglJSONObject: ["interpolate", ["linear"], ["zoom"]] as [Any]
      + RouteStopLOD.dotRadius.flatMap { d -> [Any] in [d.zoom, focusOr(d.radius, 8.5, 7.0, 5.0)] })
    rsDot.circleColor = NSExpression(format: "TERNARY(isSelected == 1, %@, TERNARY(isContext == 1, %@, %@))", UIColor(red: 0.78, green: 0.44, blue: 0.23, alpha: 1), UIColor(red: 0.15, green: 0.35, blue: 0.56, alpha: 1), UIColor.white)
    rsDot.circleStrokeColor = NSExpression(
      format: "TERNARY(isSelected == 1 OR isContext == 1, %@, TERNARY(direction == 1, %@, %@))",
      UIColor.white, UIColor(red: 0.18, green: 0.37, blue: 0.62, alpha: 1), UIColor(red: 0.08, green: 0.43, blue: 0.31, alpha: 1)
    )
    rsDot.circleStrokeWidth = NSExpression(mglJSONObject: ["interpolate", ["linear"], ["zoom"]] as [Any]
      + RouteStopLOD.dotRing.flatMap { d -> [Any] in [d.zoom, focusOr(d.width, 2.5, 2.5, 2.5)] })
    addBelowCallouts(rsDot)

    let rsDest = MLNCircleStyleLayer(identifier: Layer.routeDest, source: rtStopSrc)
    rsDest.predicate = NSPredicate(format: "isRideDestination == 1")
    rsDest.circleRadius = NSExpression(forConstantValue: 13)
    rsDest.circleOpacity = NSExpression(forConstantValue: 0)
    rsDest.circleStrokeColor = NSExpression(forConstantValue: UIColor(red: 0.51, green: 0.26, blue: 0.12, alpha: 1))
    rsDest.circleStrokeWidth = NSExpression(forConstantValue: 3)
    addBelowCallouts(rsDest)

    // Names by RouteStopLOD: your stop, the selected one and the route's ends at every zoom, the busiest stops (spread along the route)
    // from their tier's zoom, the rest from RouteStopLOD.allZoom. Least important layer first, so the most important one is on top and
    // placed first; each fades in over the third of a zoom before its own, so it is fully shown from it.
    for (z, id) in zip(RouteStopLOD.nameLayerZooms, Layer.routeStopLabels).reversed() {
      let rsLabel = MLNSymbolStyleLayer(identifier: id, source: rtStopSrc)
      rsLabel.predicate = NSPredicate(format: "nameZoom == %@", NSNumber(value: z))
      if z > RouteStopLOD.alwaysZoom {
        rsLabel.minimumZoomLevel = Float(z - 0.3)
        rsLabel.textOpacity = Self.byZoom([z - 0.3: 0, z: 1])
      }
      rsLabel.text = NSExpression(forKeyPath: "label")
      rsLabel.textFontNames = NSExpression(forConstantValue: ["Noto Sans Regular"])
      rsLabel.textFontSize = NSExpression(format: "TERNARY(emphasized == 1, 13.5, 11.5)")
      rsLabel.textColor = NSExpression(
        format: "TERNARY(emphasized == 1, %@, %@)",
        UIColor(red: 0.68, green: 0.28, blue: 0.06, alpha: 1),
        UIColor(red: 0.15, green: 0.22, blue: 0.27, alpha: 1)
      )
      rsLabel.textHaloColor = NSExpression(forConstantValue: UIColor.white)
      rsLabel.textHaloWidth = NSExpression(forConstantValue: 1.8)
      rsLabel.textRadialOffset = NSExpression(forConstantValue: 0.85)
      rsLabel.textPadding = NSExpression(forConstantValue: 4.0)
      rsLabel.textVariableAnchor = NSExpression(forConstantValue: ["left", "right", "top", "bottom"])
      rsLabel.symbolSortKey = NSExpression(forKeyPath: "sortKey")
      addBelowCallouts(rsLabel)
    }

    // 6b. Map callouts (boarding-side, selected-stop pills) in MapLibre's own label placement: one collision system with the stop,
    // route-stop and basemap labels, highest priority first. The layer and the marker obstacles come with the style (CalloutStyle), on
    // top, so they are placed first; every layer here goes below them. There are no leader lines (MapLibre does not report where it put a
    // pill): each pill touches its stop's marker, opening away from its siblings, and a boarding side's marker wears its pill's colour.
    registerCalloutImages(in: style)

    // 6c. Prototype: the road the buses that matter are about to drive, as invisible collision obstacles, so stop, route-stop and
    // basemap labels move to a free side (or hide) instead of sitting where a bus is about to pass. With `pathPills` they go on top, placed
    // before the pills, so a pill opens away from the road too; otherwise directly under the pills, which then ignore them. Markers (which
    // ignore placement) are unaffected.
    do { // always installed (empty while off), so the Debug tab's switch applies without a style reload
      style.setImage(Self.obstacleImage(), forName: "tpbus-obstacle")
      let obstacles = MLNSymbolStyleLayer(identifier: Layer.pathObstacle, source: emptySource(Src.pathObstacles))
      obstacles.symbolPlacement = NSExpression(forConstantValue: "line")
      obstacles.symbolSpacing = NSExpression(forConstantValue: 10)
      obstacles.iconImageName = NSExpression(forConstantValue: "tpbus-obstacle")
      obstacles.iconScale = Self.byZoom([12: 0.6, 14: 0.8, 16: 1.0, 17: 1.4, 18: 2.0])
      obstacles.iconAllowsOverlap = NSExpression(forConstantValue: true)
      obstacles.iconIgnoresPlacement = NSExpression(forConstantValue: false)
      obstacles.iconOpacity = NSExpression(forConstantValue: Self.pathObstaclesVisible ? 0.45 : 0)
      obstacles.minimumZoomLevel = 12 // where buses first show (appearance.minFleetZoom)
      if Self.pathPills { style.addLayer(obstacles) } else { addBelowCallouts(obstacles) }
    }

    // 6d. The tapped YouBike station's label (contract §20): the page's text (name, then "YouBike 2.0 · N docks"), above the stop labels so
    // it always shows once tapped, as the web map's `bike-label`.
    do {
      let l = MLNSymbolStyleLayer(identifier: Layer.bikeLabel, source: emptySource(Src.bikes))
      l.minimumZoomLevel = Float(Self.bikeMinZoom)
      l.predicate = NSPredicate(format: "id == %@", "")
      l.text = NSExpression(forConstantValue: "")
      l.textFontNames = NSExpression(forConstantValue: ["Noto Sans Bold"])
      l.textFontSize = Self.byZoom([Self.bikeMinZoom: 13, 18: 14])
      l.textLineHeight = NSExpression(forConstantValue: 1.25)
      l.maximumTextWidth = NSExpression(forConstantValue: 18)
      // Centred under the badge (or pill): to one side it ran off the screen's edge and covered the neighbours' pills.
      l.textAnchor = NSExpression(forConstantValue: "top")
      l.textOffset = NSExpression(forConstantValue: NSValue(cgVector: CGVector(dx: 0, dy: 1.15)))
      l.textAllowsOverlap = NSExpression(forConstantValue: true)
      l.textColor = NSExpression(forConstantValue: UIColor(hexString: Self.bikeInkHex))
      l.textHaloColor = NSExpression(forConstantValue: UIColor.white)
      l.textHaloWidth = NSExpression(forConstantValue: 2)
      l.isVisible = false
      addBelowCallouts(l)
    }

    // 7. Rider GPS / estimatedJourney dot
    let rDot = MLNCircleStyleLayer(identifier: Layer.riderDot, source: rDotSrc)
    rDot.circleRadius = NSExpression(forConstantValue: 7)
    rDot.circleColor = NSExpression(forConstantValue: UIColor(red: 0.16, green: 0.50, blue: 1.0, alpha: 1))
    rDot.circleStrokeColor = NSExpression(forConstantValue: UIColor.white)
    rDot.circleStrokeWidth = NSExpression(forConstantValue: 2.5)
    addBelowCallouts(rDot)
  }

  /**
   * Rebuild the sources whose part of the context changed since `previous` (nil: all of them). A source update makes MapLibre convert
   * and re-tile every feature on the main thread, so an unchanged part costs nothing here.
   */
  private func syncTransitContextLayers(previous: WireTransitContext? = nil) {
    guard let style = mapView.style else { return }
    let ctx = scene.context
    let highlightsChanged = previous?.highlights != ctx.highlights
    let routesChanged = previous?.routes != ctx.routes
    // The stop state and the route's stops are separate parts on the wire (contract §19 C2); the layers below read them together.
    let stopsChanged = previous?.stops != ctx.stops || previous?.routeStops != ctx.routeStops
    let allStops = ctx.allStops
    let calloutsChanged = previous?.callouts != ctx.callouts
    // A full sync (style load, resume) writes every source: they may be new and empty.
    if previous == nil { sourceInputs.reset() }

    // Highlights
    if highlightsChanged {
    var hlPolys: [MLNShape] = []
    var hlLines: [MLNShape] = []
    var laneLines: [MLNShape] = []
    var bayLines: [MLNShape] = []
    var islandShapes: [MLNShape] = []
    var stillChevrons: [MLNShape] = []
    var nextBusLines: [MLNShape] = []
    var rideAheadLines: [MLNShape] = []
    var chevronLanes: [LaneChevronView.LaneInput] = []
    // Which source each kind goes to must match HighlightSplit.source (BusOverlay): the write gate below compares its split.
    for h in scene.context.highlights {
      if h.kind == "lane" || h.kind == "bay" {
        let coords = h.points.compactMap { $0.count == 2 ? CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) : nil }
        guard coords.count >= 2 else { continue }
        let ci = ((h.colorIndex ?? 0) % 5 + 5) % 5, sel = h.selected ?? false
        let f = MLNPolylineFeature(coordinates: coords, count: UInt(coords.count))
        f.attributes = ["id": h.id, "ci": ci, "sel": sel ? 1 : 0, "w": h.widthMetres ?? LaneStyle.washWidthM, "color": Self.paletteHex[ci]]
        if h.kind == "bay" {
          bayLines.append(f)
        } else {
          laneLines.append(f)
          chevronLanes.append(.init(colorIndex: ci, selected: sel, towardStart: h.towardStart ?? false, points: h.points))
          if !sel {
            for c in LaneStyle.stillChevrons(h.points, towardStart: h.towardStart ?? false) where c.fade > 0.02 {
              let p = MLNPointFeature()
              p.coordinate = CLLocationCoordinate2D(latitude: c.lat, longitude: c.lon)
              p.attributes = ["ci": ci, "rot": c.bearingDeg - 90, "f": c.fade] // the image points east
              stillChevrons.append(p)
            }
          }
        }
        continue
      }
      if h.kind == "nextBus" {
        let coords = h.points.compactMap { $0.count == 2 ? CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) : nil }
        if coords.count >= 2 { nextBusLines.append(MLNPolylineFeature(coordinates: coords, count: UInt(coords.count))) }
        continue
      }
      if h.kind == "approach" {
        // The ride's road ahead (selected), or the whole route muted while the bus is off it.
        let coords = h.points.compactMap { $0.count == 2 ? CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) : nil }
        guard coords.count >= 2 else { continue }
        let f = MLNPolylineFeature(coordinates: coords, count: UInt(coords.count))
        f.attributes = ["muted": (h.selected ?? false) ? 0 : 1]
        rideAheadLines.append(f)
        continue
      }
      if h.kind == "island" {
        let ci = ((h.colorIndex ?? 0) % 5 + 5) % 5
        let look: [String: Any] = [
          "id": h.id, "sel": (h.selected ?? false) ? 1 : 0, "w": 1,
          "fill": Self.mix(Self.paletteHex[ci], "#fbfaf2", 0.62), "kerb": Self.mix(Self.paletteHex[ci], "#0b1f19", 0.12),
        ]
        if let ring = h.polygon, ring.count >= 3 {
          let coords = ring.compactMap { $0.count == 2 ? CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) : nil }
          let f = MLNPolygonFeature(coordinates: coords, count: UInt(coords.count))
          f.attributes = look
          islandShapes.append(f)
        } else if h.points.count >= 2 {
          let coords = h.points.compactMap { $0.count == 2 ? CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) : nil }
          let f = MLNPolylineFeature(coordinates: coords, count: UInt(coords.count))
          f.attributes = look
          islandShapes.append(f)
        }
        continue
      }
      if let polyPts = h.polygon, polyPts.count >= 3 {
        let coords = polyPts.compactMap { $0.count == 2 ? CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) : nil }
        if coords.count >= 3 {
          let f = MLNPolygonFeature(coordinates: coords, count: UInt(coords.count))
          f.attributes = ["id": h.id, "kind": h.kind]
          hlPolys.append(f)
        }
      } else if h.points.count >= 2 {
        let coords = h.points.compactMap { $0.count == 2 ? CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) : nil }
        if coords.count >= 2 {
          let f = MLNPolylineFeature(coordinates: coords, count: UInt(coords.count))
          f.attributes = [
            "id": h.id,
            "kind": h.kind,
            "selected": (h.selected ?? false) ? 1 : 0,
            "color": h.colorIndex.map { Self.paletteHex[(($0 % 5) + 5) % 5] } ?? "#26598f",
          ]
          hlLines.append(f)
        }
      }
    }
    // Only the sources whose highlights changed (HighlightSplit): a side switch leaves the empty and unchanged ones alone.
    let split = HighlightSplit.split(ctx.highlights)
    let dirty = { (s: HighlightSplit.Source) in self.sourceInputs.changed(s.rawValue, split[s]!) }
    if dirty(.polygons) { writeSource(style, Src.highlightPolygons, hlPolys) }
    if dirty(.lines) { writeSource(style, Src.highlightLines, hlLines) }
    if dirty(.lanes) {
      writeSource(style, Src.lanes, laneLines)
      writeSource(style, Src.laneChevrons, stillChevrons)
      overlay.chevrons.setLanes(chevronLanes)
    }
    if dirty(.bays) { writeSource(style, Src.bays, bayLines) }
    if dirty(.islands) { writeSource(style, Src.islands, islandShapes) }
    if dirty(.nextBus) { writeSource(style, Src.nextBus, nextBusLines) }
    if dirty(.rideAhead) { writeSource(style, Src.rideAhead, rideAheadLines) }
    }

    // Routes
    if routesChanged {
    var solidRoutes: [MLNShape] = []
    var approxRoutes: [MLNShape] = []
    for r in scene.context.routes {
      let coords = routePoints(r).compactMap { $0.count == 2 ? CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) : nil }
      guard coords.count >= 2 else { continue }
      let f = MLNPolylineFeature(coordinates: coords, count: UInt(coords.count))
      f.attributes = ["id": r.id, "routeId": r.routeId, "direction": r.direction, "opacity": r.opacity ?? 1.0]
      if r.approximate { approxRoutes.append(f) } else { solidRoutes.append(f) }
    }
    writeSource(style, Src.routes, solidRoutes)
    writeSource(style, Src.routeApprox, approxRoutes)
    }

    // Route stops: their labels also depend on the callouts (a stop a callout names is not labelled twice).
    if stopsChanged || calloutsChanged || routeStopWeightsStale {
      routeStopWeightsStale = false
      let namedByCallout = StopLabels.routeStopsNamed(by: ctx.callouts ?? [])
      let drawn = allStops.filter { $0.routeOccurrence != nil && $0.coordinate.count == 2 }
      // Built from the stops with a route occurrence, the names callouts take and the catalog's weights (which may load after the route
      // is drawn): rewritten only when those change.
      let inputs = RouteStopInputs(stops: drawn, named: namedByCallout, weighted: catalogWeights != nil)
      if sourceInputs.changed(Src.routeStops, inputs) {
        let nameZooms = Self.routeStopNameZooms(drawn, weights: catalogWeights)
        var routeStopFeatures: [MLNShape] = []
        for s in drawn {
          guard let occ = s.routeOccurrence else { continue }
          let f = MLNPointFeature()
          f.coordinate = CLLocationCoordinate2D(latitude: s.coordinate[1], longitude: s.coordinate[0])
          let isSel = (occ.isSelected ?? false) ? 1 : 0
          let isCtx = (occ.isContext ?? false) ? 1 : 0
          let isDest = (occ.isRideDestination ?? false) ? 1 : 0
          let key = StopLabels.occurrenceKey(routeId: occ.routeId, direction: occ.direction, occurrence: occ.occurrence)
          let nameZoom = nameZooms[key] ?? RouteStopLOD.allZoom
          // Within a name layer: your stop and the selected one first, then the route's ends, then the busiest (RouteStopLOD's order).
          let sortKey = isSel == 1 ? -1000.0 : (isCtx == 1 || isDest == 1) ? -500.0 : nameZoom == RouteStopLOD.alwaysZoom ? -400.0
            : -(catalogWeights?[s.locationId] ?? s.weight ?? 0)
          f.attributes = [
            "routeId": occ.routeId,
            "direction": occ.direction,
            "occurrence": occ.occurrence,
            "locationId": s.locationId,
            "label": namedByCallout.contains(key) ? "" : s.label,
            "nameZoom": nameZoom,
            "sortKey": sortKey,
            "emphasized": (isSel == 1 || isCtx == 1) ? 1 : 0,
            "isContext": isCtx,
            "isSelected": isSel,
            "isRideDestination": isDest,
          ]
          routeStopFeatures.append(f)
        }
        writeSource(style, Src.routeStops, routeStopFeatures)
      }
    }

    // Place stops, split (StopSplit): the base source only when the places themselves change, the few active sides on every change.
    if stopsChanged {
      // With a catalog the base layer is the catalog's (syncCatalogStops); the context then holds only the active sides.
      if !ownsStopCatalog {
        let base = StopSplit.base(allStops)
        if base != shownBaseStops {
          shownBaseStops = base
          writeSource(style, Src.stops, base.map(Self.baseStopFeature))
        }
      }
      // One name per cluster of a place's sides (StopLabels); with a stop open, the other places recede (as the web map dims them).
      let labelled = StopLabels.labelled(allStops)
      let anyOpen = StopSplit.anyOpen(allStops)
      var activeFeatures: [MLNShape] = []
      for (index, s) in allStops.enumerated() where s.coordinate.count == 2 && StopSplit.isActive(s) {
        let f = MLNPointFeature()
        f.coordinate = CLLocationCoordinate2D(latitude: s.coordinate[1], longitude: s.coordinate[0])
        let roleBonus = s.role == .focused ? -1000.0 : (s.role == .relevant ? -500.0 : 0.0)
        let selected = s.selected ?? false
        let color = s.colorIndex.map { Self.paletteHex[(($0 % 5) + 5) % 5] } ?? (selected ? Self.selectedHex : Self.stopHex)
        f.attributes = [
          "placeId": s.placeId,
          "locationId": s.locationId,
          "label": labelled.contains(index) ? s.label : "",
          "role": s.role.rawValue,
          "selected": selected ? 1 : 0,
          "color": color,
          "dim": anyOpen && s.role == .context ? 1 : 0,
          "glow": (s.glow ?? false) && !anyOpen ? 1 : 0,
          "sortKey": roleBonus - (s.weight ?? 0.0),
        ]
        activeFeatures.append(f)
      }
      writeSource(style, Src.stopsActive, activeFeatures)
      // The base layers leave the active sides to the active layers, and recede while a stop is open: layer properties, no re-tiling.
      let activeIds = StopSplit.activeLocationIds(allStops)
      let activeIdsChanged = activeIds != shownActiveIds
      if activeIdsChanged {
        shownActiveIds = activeIds
        let leaveOut = activeIds.isEmpty ? nil : NSPredicate(format: "NOT (locationId IN %@)", activeIds)
        for id in [Layer.stopDot, Layer.stopGlyph, Layer.stopLabel] { (style.layer(withIdentifier: id) as? MLNSymbolStyleLayer)?.predicate = leaveOut }
        // A place with an active side keeps its dot only if another of its sides leads; the active layer draws the active sides.
        for (z, id) in zip(StopLOD.tiers.map(\.zoom) + [StopLOD.allZoom], Layer.stopLodDots) {
          (style.layer(withIdentifier: id) as? MLNCircleStyleLayer)?.predicate = Self.lodDotPredicate(zoom: z, leaveOut: leaveOut)
        }
        for (z, id) in zip(StopLOD.sideNameZooms, Layer.stopSideLabels) {
          (style.layer(withIdentifier: id) as? MLNSymbolStyleLayer)?.predicate = Self.sideLabelPredicate(zoom: z, leaveOut: leaveOut)
        }
      }
      // With a stop open, the only stops on the map are its own sides (the web map hides the rest): the base set is hidden, so its
      // markers neither draw, answer taps nor hold label space, and only the open sides' markers stay collision obstacles.
      if anyOpen != shownAnyOpen || (anyOpen && activeIdsChanged) {
        shownAnyOpen = anyOpen
        (style.layer(withIdentifier: Layer.stopObstacle) as? MLNSymbolStyleLayer)?.predicate =
          anyOpen ? NSPredicate(format: "locationId IN %@", activeIds) : nil
      }
    }
    let hasActiveRoute = !ctx.routes.isEmpty
    let baseShown = !hasActiveRoute && !(shownAnyOpen ?? false)
    for id in Layer.stopMarkers + [Layer.stopObstacle] {
      style.layer(withIdentifier: id)?.isVisible = Layer.baseStops.contains(id) ? baseShown : !hasActiveRoute
    }

    // A pill's side follows the route line near it (syncCalloutLayer): the routes, or the ride's road ahead and the next-bus line.
    let lineKinds: Set<String> = ["approach", "nextBus"]
    let pillLinesChanged = !(ctx.callouts ?? []).isEmpty
      && (routesChanged || previous?.highlights.filter { lineKinds.contains($0.kind) } != ctx.highlights.filter { lineKinds.contains($0.kind) })
    if calloutsChanged || stopsChanged {
      syncCalloutLayer()
    } else if pillLinesChanged {
      syncCalloutLayer(onlyIfSidesChanged: true) // the ride's road ahead is resent every 50 m: re-place the pills only if one turns
    }
    if calloutsChanged { obstacleS = [:] } // the cut round the pills moved: rebuild the path obstacles at the next motion step
  }

  private static func catalogLanguage(_ basemapLanguage: String) -> String { basemapLanguage.hasPrefix("en") ? "en" : "zh" }

  private static func baseStopFeature(_ b: StopSplit.BaseStop) -> MLNShape {
    let f = MLNPointFeature()
    f.coordinate = CLLocationCoordinate2D(latitude: b.coordinate[1], longitude: b.coordinate[0])
    f.attributes = [
      "placeId": b.placeId, "locationId": b.locationId, "label": b.label, "sortKey": -b.weight, "dz": b.dotZoom, "lead": b.lead ? 1 : 0,
      "name": b.name, "nz": b.sideNameZoom ?? 0,
    ]
    return f
  }

  /** A side-name bucket: the sides that show their place's name from `zoom`, less any `leaveOut`. */
  private static func sideLabelPredicate(zoom: Double, leaveOut: NSPredicate?) -> NSPredicate {
    let bucket = NSPredicate(format: "nz == %@", NSNumber(value: zoom))
    return leaveOut.map { NSCompoundPredicate(andPredicateWithSubpredicates: [bucket, $0]) } ?? bucket
  }

  /** A tier's dots: the lead sides of the places whose dots show from `zoom` (StopLOD), less any `leaveOut`. */
  private static func lodDotPredicate(zoom: Double, leaveOut: NSPredicate?) -> NSPredicate {
    let tier = NSPredicate(format: "lead == 1 AND dz == %@", NSNumber(value: zoom))
    return leaveOut.map { NSCompoundPredicate(andPredicateWithSubpredicates: [tier, $0]) } ?? tier
  }

  /** Reads the baked catalog and builds the base stop features for both languages off the main thread, then fills the base source. */
  private func loadStopCatalog() {
    guard let url = Self.stopCatalogURL else { return }
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let t0 = CFAbsoluteTimeGetCurrent()
      guard let data = try? Data(contentsOf: url), let catalog = StopCatalog(json: data) else {
        NSLog("[tpbus] stop catalog: unreadable; no stops are drawn")
        return
      }
      var out: [String: [MLNShape]] = [:]
      for lang in ["zh", "en"] { out[lang] = catalog.base(language: lang).map(Self.baseStopFeature) }
      let weights = Dictionary(catalog.sides.map { ($0.locationId, $0.weight) }, uniquingKeysWith: max)
      let ms = Int((CFAbsoluteTimeGetCurrent() - t0) * 1000)
      DispatchQueue.main.async {
        guard let self else { return }
        NSLog("[tpbus] stop catalog %@: %d sides loaded off main in %d ms", catalog.version, catalog.sides.count, ms)
        self.catalogFeatures = out
        self.catalogWeights = weights
        self.syncCatalogStops()
        if !(self.scene.context.routeStops ?? []).isEmpty {
          self.routeStopWeightsStale = true
          self.syncTransitContextLayers(previous: self.scene.context)
        }
      }
    }
  }

  /** Fills the base stop source from the catalog when the style or the language is new. */
  private func syncCatalogStops() {
    guard styleLoaded, let style = mapView.style, let features = catalogFeatures else { return }
    let lang = Self.catalogLanguage(scene.basemap.language)
    guard lang != shownCatalogLanguage, let shapes = features[lang] else { return }
    let t0 = CFAbsoluteTimeGetCurrent()
    shownCatalogLanguage = lang
    writeSource(style, Src.stops, shapes)
    NSLog("[tpbus] stop catalog: base source (%@) set in %d ms", lang, Int((CFAbsoluteTimeGetCurrent() - t0) * 1000))
  }

  /** A route line's points: its own, or the referenced stretch of a road shape (empty if it does not resolve). */
  private func routePoints(_ r: WireRouteGeometry) -> [[Double]] {
    guard r.points.isEmpty, let ref = r.shape else { return r.points }
    return routeShapes?.coordinates(ref) ?? []
  }

  /** The shape keys of route lines sent without points that this renderer cannot draw (shapes not loaded, unknown key, other token). */
  private func unresolvedRouteShapes(_ ctx: WireTransitContext) -> [String] {
    var out: [String] = []
    for r in ctx.routes where r.points.isEmpty {
      guard let ref = r.shape else { continue }
      if routeShapes?.coordinates(ref) == nil, !out.contains(ref.key) { out.append(ref.key) }
    }
    if !out.isEmpty {
      // A source not read yet is read now, for the lines after this one; this one goes back to the page, as at launch.
      if routeShapes != nil { requestShapeSources(of: out) }
      NSLog("[tpbus] route shapes: %@ unresolved (%@); the page resends them with points", out.joined(separator: ","), routeShapes == nil ? "not loaded yet" : "unknown key, other token or source not read yet")
    }
    return out
  }

  /**
   * The fleet with each path sent by road-shape reference built from the road shapes (points and metres as the page measures them). While
   * the shapes are still loading such a path is held, and the buses on it wait until they load (`commitPendingShapePaths`), rather than
   * the path being reported missing and sent again in full. `missing`: shape keys this renderer cannot build (unknown key, other token).
   */
  private func resolveShapePaths(_ f: WireFleetState) -> (fleet: WireFleetState, missing: [String]) {
    let paths = f.paths ?? []
    guard !pendingShapePaths.isEmpty || paths.contains(where: { $0.points.isEmpty && $0.shape != nil }) else { return (f, []) }
    var out: [WireMotionPath] = [], missing: [String] = [], dropped = Set<String>()
    for p in paths {
      guard p.points.isEmpty, let sk = p.shape else { out.append(p); continue }
      guard let store = routeShapes else {
        pendingShapePaths[p.ref.id] = p
        continue
      }
      if let g = store.path(key: sk.key, token: sk.token) {
        out.append(WireMotionPath(ref: p.ref, points: g.points, cumulativeMetres: g.cumulativeMetres, shape: sk))
      } else {
        // Sent back for its points now (a bus never waits on a lazy read); its source is read for the paths after this one.
        requestShapeSources(of: [sk.key])
        dropped.insert(p.ref.id)
        if !missing.contains(sk.key) { missing.append(sk.key) }
      }
    }
    dropped.formUnion(pendingShapePaths.keys)
    let tracks = dropped.isEmpty ? f.tracks : f.tracks.filter { t in t.pathRef.map { !dropped.contains($0.id) } ?? true }
    return (WireFleetState(paths: f.paths == nil ? nil : out, tracks: tracks), missing)
  }

  /** Commits the bus paths held while the road shapes loaded, with the latest buses; asks the page to resend any it cannot build. */
  private func commitPendingShapePaths() {
    guard routeShapes != nil, !pendingShapePaths.isEmpty, phase != "failed" else { return }
    let held = Array(pendingShapePaths.values)
    pendingShapePaths.removeAll()
    let r = resolveShapePaths(WireFleetState(paths: held, tracks: scene.fleet.tracks))
    NSLog("[tpbus] route shapes: %d bus paths held while loading, %d built", held.count, r.fleet.paths?.count ?? 0)
    if !r.missing.isEmpty { send(.missingRouteShapes(generation: generation, revision: revision, keys: r.missing)) }
    if case .applied = fleet.commit(r.fleet) { overlay.fleetDidUpdate() }
  }

  /** Reads the launch sources' road shapes (the ones the page also loads), off the main thread. A reference that arrives first is resolved by the page's resend. */
  private func loadRouteShapes() {
    let files = Self.routeShapeFiles
    guard !files.bases.isEmpty else { return }
    let sources = Self.eagerShapeSources.filter { files.bases[$0] != nil }
    shapeSourcesRequested.formUnion(sources)
    let bases = sources.compactMap { files.bases[$0] }, overlays = sources.compactMap { files.overlays[$0] }
    shapeQueue.async { [weak self] in
      _ = Self.shapeRegions.isEmpty // read regions.json here, off main, before the first camera settle needs it
      let t0 = CFAbsoluteTimeGetCurrent()
      let store = RouteShapeStore(bases: bases.compactMap { try? Data(contentsOf: $0) }, overlays: overlays.compactMap { try? Data(contentsOf: $0) })
      let ms = Int((CFAbsoluteTimeGetCurrent() - t0) * 1000)
      DispatchQueue.main.async {
        guard let self else { return }
        NSLog("[tpbus] route shapes: %d patterns loaded off main in %d ms", store.count, ms)
        self.routeShapes = store
      }
    }
  }

  /**
   * Starts reading the road shapes of the keys' sources that ship a file and have not been asked for yet, one source per job on the
   * serial `shapeQueue`, so each lands on main after the launch read. Nothing waits for a read: until one lands, lines and bus paths on
   * that source go back to the page and come with their points. A source whose file cannot be read stays asked for, and is not read
   * again this session (it keeps the page's points).
   */
  private func requestShapeSources(of keys: [String]) {
    requestShapeSources(Set(keys.map(RouteShapeStore.source(ofKey:))))
  }

  private func requestShapeSources(_ sources: Set<String>) {
    let files = Self.routeShapeFiles
    for source in sources.sorted() where files.bases[source] != nil && !shapeSourcesRequested.contains(source) {
      shapeSourcesRequested.insert(source)
      let base = files.bases[source]!, overlay = files.overlays[source]
      shapeQueue.async { [weak self] in
        let t0 = CFAbsoluteTimeGetCurrent()
        let data = try? Data(contentsOf: base)
        let batch = RouteShapeStore.batch(bases: data.map { [$0] } ?? [], overlays: overlay.flatMap { try? Data(contentsOf: $0) }.map { [$0] } ?? [])
        let ms = Int((CFAbsoluteTimeGetCurrent() - t0) * 1000)
        DispatchQueue.main.async {
          guard let self else { return }
          guard batch.count > 0, let store = self.routeShapes else {
            NSLog("[tpbus] route shapes: %@ read found nothing usable", source)
            return
          }
          store.add(batch, onlySource: source)
          NSLog("[tpbus] route shapes: %@ added, %d patterns, off main in %d ms", source, batch.count, ms)
        }
      }
    }
  }

  /** Once the camera settles over a scheduled region, its sources' road shapes are read, so a route opened there draws from them at once. */
  private func prefetchShapeRegion() {
    guard routeShapes != nil, !Self.shapeRegions.isEmpty, mapView.zoomLevel >= 9 else { return }
    let c = mapView.centerCoordinate
    requestShapeSources(Set(Self.shapeRegions.sources(lon: c.longitude, lat: c.latitude)))
  }

  /** Map bearing the callouts' outward sides were last worked out for. */
  private var calloutBearing: Double = 0
  /** The zoom and the pills' sides at the last callout sync (syncCalloutLayer). */
  private var calloutZoom: Double = 0
  private var calloutDirs: [String: Int] = [:]

  /**
   * Callout features. A boarding side's outward side faces away from the middle of its place's callouts, as the user sees the map (the
   * geographic direction less the map's bearing); it is worked out again when the map turns past half an octant.
   */
  private func syncCalloutLayer(onlyIfSidesChanged: Bool = false) {
    guard let style = mapView.style else { return }
    let callouts = scene.context.callouts ?? []
    calloutBearing = mapView.direction
    calloutZoom = mapView.zoomLevel
    var groups: [String: [WireMapCallout]] = [:]
    for c in callouts where c.anchor.count == 2 {
      if let place = c.target?.placeId { groups[place, default: []].append(c) }
    }
    var dirs: [String: Int] = [:]
    /** Metres from the middle of its place's callouts: among equal priorities the most central (most hemmed in) pill is placed first. */
    var crowd: [String: Double] = [:]
    for members in groups.values where members.count > 1 {
      let lon = members.map { $0.anchor[0] }.reduce(0, +) / Double(members.count)
      let lat = members.map { $0.anchor[1] }.reduce(0, +) / Double(members.count)
      let k = cos(lat * .pi / 180)
      let turn = mapView.direction * .pi / 180 // map bearing b: geographic b points up
      for c in members {
        let e = (c.anchor[0] - lon) * k, n = c.anchor[1] - lat
        // to screen axes (x right, y down) after the map's rotation
        let x = e * cos(turn) - n * sin(turn), y = -(e * sin(turn) + n * cos(turn))
        dirs[c.id] = CalloutRing.outwardOctant(from: (0, 0), to: (x * 1e6, y * 1e6))
        crowd[c.id] = hypot(e, n) * 111_320
      }
    }
    // A pill on its own on a route opens where the line is not (CalloutRing.clearOctant): beside a north-south line, above an east-west
    // one, never first across it (owner, 2026-12-01). The route's lines, or while riding its road ahead (the route lines are not sent).
    let lineCoords: [[[Double]]] = scene.context.routes.map { routePoints($0) }
      + scene.context.highlights.filter { $0.kind == "approach" || $0.kind == "nextBus" }.map(\.points)
    if lineCoords.contains(where: { $0.count >= 2 }) {
      let reachM = Self.pillReachPt * LaneStyle.mppZ0 / pow(2, mapView.zoomLevel) // about a pill's width from its stop, at this zoom
      let samples = lineCoords.filter { $0.count >= 2 }.map { LaneStyle.densify($0, step: max(2, reachM / 15)) }
      let turn = mapView.direction * .pi / 180
      for c in callouts where c.anchor.count == 2 && dirs[c.id] == nil {
        let k = cos(c.anchor[1] * .pi / 180)
        var offsets: [(x: Double, y: Double)] = []
        for sm in samples {
          for i in 0 ..< sm.count {
            let e = (sm.lon[i] - c.anchor[0]) * k * LaneStyle.mPerDeg, n = (sm.lat[i] - c.anchor[1]) * LaneStyle.mPerDeg
            guard abs(e) <= reachM, abs(n) <= reachM, hypot(e, n) <= reachM else { continue }
            offsets.append((x: e * cos(turn) - n * sin(turn), y: -(e * sin(turn) + n * cos(turn))))
          }
        }
        let o = CalloutRing.clearOctant(lineOffsets: offsets, nearUnit: reachM / 10)
        if o != CalloutRing.noPreference { dirs[c.id] = o }
      }
    }
    if onlyIfSidesChanged, dirs == calloutDirs { return } // same pills, same sides: placement need not run again
    calloutDirs = dirs
    defer { overlay?.chevrons.invalidateMask() } // the pills move: re-test which lane samples they cover once placed
    let calloutFeatures: [MLNShape] = (scene.context.callouts ?? []).compactMap { c in
      guard c.anchor.count == 2 else { return nil }
      let f = MLNPointFeature()
      f.coordinate = CLLocationCoordinate2D(latitude: c.anchor[1], longitude: c.anchor[0])
      let colorKey = c.colorIndex.map { String((($0 % 5) + 5) % 5) } ?? "sel"
      let filled = c.emphasis == "selected"
      let hex = c.colorIndex.map { Self.paletteHex[(($0 % 5) + 5) % 5] } ?? Self.selectedHex
      f.attributes = [
        "id": c.id,
        "dir": dirs[c.id] ?? CalloutRing.noPreference,
        "text": c.secondaryText.map { "\(c.text)\n\($0)" } ?? c.text,
        "pill": "tpbus-pill-\(colorKey)-\(filled ? "f" : "o")",
        "filled": filled ? 1 : 0,
        "color": hex,
        "emphasis": c.emphasis,
        "sortKey": -c.priority + min(crowd[c.id] ?? 0, 900) / 1000,
      ]
      return f
    }
    writeSource(style, Src.callouts, calloutFeatures)
  }

  /** How far round its stop (pt) a pill on a route looks for the line it should keep off: about a pill's width. */
  private static let pillReachPt = 90.0

  /** Stretchable pill images: outline (white fill, coloured border) and filled, per palette colour and the selection orange. */
  private func registerCalloutImages(in style: MLNStyle) {
    let cap = CGFloat(CalloutStyle.pillCap)
    let keyed = Self.paletteHex.enumerated().map { (String($0.offset), $0.element) } + [("sel", Self.selectedHex)]
    for (key, hex) in keyed {
      let color = UIColor(hexString: hex)
      for filled in [false, true] {
        let name = "tpbus-pill-\(key)-\(filled ? "f" : "o")"
        if style.image(forName: name) != nil { continue }
        let size = CGSize(width: cap * 2 + 4, height: cap * 2 + 4)
        let img = UIGraphicsImageRenderer(size: size).image { _ in
          let path = UIBezierPath(roundedRect: CGRect(origin: .zero, size: size).insetBy(dx: 1, dy: 1), cornerRadius: cap)
          (filled ? color : UIColor.white).setFill()
          path.fill()
          color.setStroke()
          path.lineWidth = 1.75
          path.stroke()
        }
        style.setImage(img.resizableImage(withCapInsets: UIEdgeInsets(top: cap, left: cap, bottom: cap, right: cap), resizingMode: .stretch), forName: name)
      }
    }
  }

  /**
   * The zoom each route stop's name shows from (RouteStopLOD), by occurrence key. Always named: your stop, the selected stop, the stop
   * after each of them, the ride destination and each direction's first and last stop.
   */
  static func routeStopNameZooms(_ stops: [WireStopPresentation], weights: [String: Double]?) -> [String: Double] {
    var ends: [String: (first: Int, last: Int)] = [:]
    // The stop after your stop and after the selected one: the next a rider passes, the one they look for (a busier stop nearby would
    // otherwise take its place, and your stop's own spacing rules it out).
    var nextAfterFocus: Set<String> = []
    for s in stops {
      guard let o = s.routeOccurrence else { continue }
      let k = "\(o.routeId):\(o.direction)"
      let e = ends[k]
      ends[k] = (min(e?.first ?? o.occurrence, o.occurrence), max(e?.last ?? o.occurrence, o.occurrence))
      if (o.isContext ?? false) || (o.isSelected ?? false) {
        nextAfterFocus.insert(StopLabels.occurrenceKey(routeId: o.routeId, direction: o.direction, occurrence: o.occurrence + 1))
      }
    }
    let lod = stops.compactMap { s -> RouteStopLOD.Stop? in
      guard let o = s.routeOccurrence, s.coordinate.count == 2 else { return nil }
      let e = ends["\(o.routeId):\(o.direction)"]
      let key = StopLabels.occurrenceKey(routeId: o.routeId, direction: o.direction, occurrence: o.occurrence)
      let always = (o.isSelected ?? false) || (o.isContext ?? false) || (o.isRideDestination ?? false) || (o.isTerminal ?? false)
        || o.occurrence == e?.first || o.occurrence == e?.last || nextAfterFocus.contains(key)
      return RouteStopLOD.Stop(
        key: key,
        lon: s.coordinate[0], lat: s.coordinate[1], weight: weights?[s.locationId] ?? s.weight ?? 0, occurrence: o.occurrence, always: always)
    }
    return RouteStopLOD.nameZooms(lod)
  }

  /** A value interpolated linearly by zoom (MapLibre's interpolation expression; a format-string `mgl_interpolate` logs a Foundation fault). */
  private static func byZoom(_ stops: [Double: Double]) -> NSExpression {
    NSExpression(
      forMLNInterpolating: .zoomLevelVariable,
      curveType: .linear,
      parameters: nil,
      stops: NSExpression(forConstantValue: stops.mapValues { NSNumber(value: $0) } as [NSNumber: NSNumber])
    )
  }

  // MARK: - YouBike stations (contract §20)

  /** Shows or hides the stations, rings the tapped one and labels it; reads the catalog the first time they are shown. */
  private func syncBikeLayer() {
    guard styleLoaded, let style = mapView.style else { return }
    let state = scene.bikes ?? WireBikeStationsState(visible: false)
    if state.visible, bikeFeatures == nil { loadBikeCatalog() }
    let shapes = bikeFeatures ?? []
    let on = state.visible && !shapes.isEmpty
    if on, !bikeSourceFilled {
      writeSource(style, Src.bikes, shapes)
      bikeSourceFilled = true
    }
    // Dimmed (§20 `dim`, a stop or route open): plain, faint badges and no counts; the ring and label still draw.
    let dim = state.dim == true
    if let icon = style.layer(withIdentifier: Layer.bikeIcon) as? MLNSymbolStyleLayer {
      icon.isVisible = on
      if bikeDimmed != dim {
        bikeDimmed = dim
        icon.iconOpacity = Self.byZoom([Self.bikeMinZoom: 0, Self.bikeMinZoom + Self.bikeFadeZoom: dim ? Self.bikeDimOpacity : 1])
        // Dimmed there are no pills: the ring stays the badge's size at every zoom.
        (style.layer(withIdentifier: Layer.bikeRing) as? MLNCircleStyleLayer)?.circleRadius = dim
          ? Self.byZoom([Self.bikeMinZoom: 9, 16: 10.5, 18: 12.5])
          : Self.byZoom([Self.bikeMinZoom: 9, 16: 10.5, Self.bikeCountZoom - 0.01: 10.75, Self.bikeCountZoom: 23])
      }
    }
    if on, !bikeCountsWritten {
      writeSource(style, Src.bikeCounts, bikeCountShapes())
      bikeCountsWritten = true
    }
    style.layer(withIdentifier: Layer.bikeCountDot)?.isVisible = on && !dim
    style.layer(withIdentifier: Layer.bikeCount)?.isVisible = on && !dim
    if let ring = style.layer(withIdentifier: Layer.bikeRing) as? MLNCircleStyleLayer {
      ring.isVisible = on
      ring.predicate = NSPredicate(format: "id == %@", state.selectedId ?? "")
    }
    if let label = style.layer(withIdentifier: Layer.bikeLabel) as? MLNSymbolStyleLayer {
      let text = state.selectedId != nil ? (state.label ?? "") : ""
      label.isVisible = on && !text.isEmpty
      label.predicate = NSPredicate(format: "id == %@", state.selectedId ?? "")
      label.text = NSExpression(forConstantValue: text)
    }
  }

  /** The scene's live counts as features on the stations they name (a station this catalog lacks is skipped). */
  private func bikeCountShapes() -> [MLNShape] {
    guard let c = scene.bikeCounts else { return [] }
    var out: [MLNShape] = []
    out.reserveCapacity(c.ids.count)
    for (i, id) in c.ids.enumerated() {
      guard let at = bikeCoordinates[id], i < c.n.count, i < c.tone.count else { continue }
      let tone = WireBikeCountsState.tone(c.tone[i])
      let f = MLNPointFeature()
      f.coordinate = at
      f.attributes = [
        "id": id, "tone": tone, "t": WireBikeCountsState.text(c.n[i]),
        "dot": "tpbus-bike-dot\(tone)", "img": "tpbus-bike-pill\(tone)", "ink": Self.bikeToneLooks[tone].ink,
      ]
      out.append(f)
    }
    return out
  }

  /** `public/geo/youbike.json`'s stations as point features (`id` only: the page has the names and draws the card), off the main thread. */
  private func loadBikeCatalog() {
    guard let url = Self.bikeCatalogURL, !bikeCatalogLoading else { return }
    bikeCatalogLoading = true
    DispatchQueue.global(qos: .utility).async { [weak self] in
      let t0 = CFAbsoluteTimeGetCurrent()
      var shapes: [MLNShape] = []
      if let data = try? Data(contentsOf: url),
         let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
         let rows = obj["stations"] as? [[Any]]
      {
        shapes.reserveCapacity(rows.count)
        for r in rows {
          guard r.count >= 3, let id = r[0] as? String, let lon = (r[1] as? NSNumber)?.doubleValue, let lat = (r[2] as? NSNumber)?.doubleValue else { continue }
          let f = MLNPointFeature()
          f.coordinate = CLLocationCoordinate2D(latitude: lat, longitude: lon)
          f.attributes = ["id": id]
          shapes.append(f)
        }
      } else {
        NSLog("[tpbus] bike stations: unreadable; none are drawn")
      }
      let ms = Int((CFAbsoluteTimeGetCurrent() - t0) * 1000)
      DispatchQueue.main.async {
        guard let self else { return }
        NSLog("[tpbus] bike stations: %d read off main in %d ms", shapes.count, ms)
        self.bikeCatalogLoading = false
        if shapes.isEmpty { return } // unreadable: nothing drawn; the next scene update tries again
        self.bikeFeatures = shapes
        self.bikeCoordinates = Dictionary(
          shapes.compactMap { s in (s as? MLNPointFeature).flatMap { f in (f.attributes["id"] as? String).map { ($0, f.coordinate) } } },
          uniquingKeysWith: { a, _ in a }
        )
        self.bikeCountsWritten = false
        self.syncBikeLayer()
      }
    }
  }

  /** A badge's look by tone (renderer-api `BikeTone`; backends/gl-js/bike-layer.ts BIKE_TONE_LOOKS): fill, ring, bicycle and text. */
  private static let bikeToneLooks: [(fill: String, ring: String, ink: String)] = [
    (bikeHex, "#ffffff", "#ffffff"), // normal
    ("#ffffff", bikeHex, bikeHex), // empty: hollow
    ("#6b717a", "#ffffff", "#ffffff"), // out of service: grey
    (bikeHex, "#e8a33d", "#ffffff"), // warn (reserved)
  ]
  /** A count's pill (pt, without the shadow margin), and how far right of its centre the number sits (bike-layer.ts BIKE_PILL). */
  private static let bikePill = (w: CGFloat(40), h: CGFloat(20), margin: CGFloat(2), textDx: 8.0)

  /** A flat rounded badge (a disc when w = h) with a ring, and the bicycle at `bikeAt` (`bikeSize` across). No shadow: a secondary layer. */
  private static func bikeBadgeImage(canvas: CGSize, w: CGFloat, h: CGFloat, bikeAt: CGPoint, bikeSize: CGFloat, look: (fill: String, ring: String, ink: String)) -> UIImage {
    UIGraphicsImageRenderer(size: canvas).image { ctx in
      let body = UIBezierPath(roundedRect: CGRect(x: (canvas.width - w) / 2, y: (canvas.height - h) / 2, width: w, height: h), cornerRadius: h / 2)
      UIColor(hexString: look.fill).setFill()
      body.fill()
      UIColor(hexString: look.ring).setStroke()
      body.lineWidth = 2
      body.stroke()
      // The bicycle, in a 24-unit box.
      let u = bikeSize / 24
      func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: bikeAt.x + (x - 12) * u, y: bikeAt.y + (y - 12) * u) }
      let bike = UIBezierPath()
      bike.append(UIBezierPath(arcCenter: p(5.5, 16), radius: 4 * u, startAngle: 0, endAngle: .pi * 2, clockwise: true)) // back wheel
      bike.append(UIBezierPath(arcCenter: p(18.5, 16), radius: 4 * u, startAngle: 0, endAngle: .pi * 2, clockwise: true)) // front wheel
      bike.move(to: p(5.5, 16)) // frame: rear hub → crank → head → seat → rear hub
      bike.addLine(to: p(11, 16))
      bike.addLine(to: p(16, 8.5))
      bike.addLine(to: p(9, 8.5))
      bike.addLine(to: p(5.5, 16))
      bike.move(to: p(11, 16))
      bike.addLine(to: p(8, 6.5)) // seat tube up to the saddle
      bike.move(to: p(6.5, 6.5))
      bike.addLine(to: p(10, 6.5)) // saddle
      bike.move(to: p(18.5, 16))
      bike.addLine(to: p(15.5, 6)) // fork up to the bars
      bike.addLine(to: p(18, 6))
      UIColor(hexString: look.ink).setStroke()
      bike.lineWidth = 2 * u
      bike.lineCapStyle = .round
      bike.lineJoinStyle = .round
      bike.stroke()
    }
  }

  /**
   * The station badge (a white bicycle on a 24 pt blue disc with a white ring, on a 26 pt image), and per tone a disc
   * (`tpbus-bike-dot<tone>`) and a count's pill (`tpbus-bike-pill<tone>`), as the web map draws them (backends/gl-js/bike-layer.ts).
   */
  private func registerBikeImage(in style: MLNStyle) {
    guard style.image(forName: "tpbus-bike") == nil else { return }
    let disc = CGSize(width: 26, height: 26)
    func badge(_ look: (fill: String, ring: String, ink: String)) -> UIImage {
      Self.bikeBadgeImage(canvas: disc, w: 24, h: 24, bikeAt: CGPoint(x: 13, y: 13), bikeSize: 24 * 0.62, look: look)
    }
    style.setImage(badge(Self.bikeToneLooks[0]), forName: "tpbus-bike")
    let pill = Self.bikePill
    let canvas = CGSize(width: pill.w + pill.margin * 2, height: pill.h + pill.margin * 2)
    for (tone, look) in Self.bikeToneLooks.enumerated() {
      style.setImage(badge(look), forName: "tpbus-bike-dot\(tone)")
      let bikeAt = CGPoint(x: pill.margin + pill.h / 2 + 1, y: canvas.height / 2)
      style.setImage(Self.bikeBadgeImage(canvas: canvas, w: pill.w, h: pill.h, bikeAt: bikeAt, bikeSize: pill.h * 0.62, look: look), forName: "tpbus-bike-pill\(tone)")
    }
  }

  /** The stop marker's square (a template, so MapLibre tints it per stop) and the white bus drawn on it, both 20 pt at icon scale 1. */
  private func registerStopImages(in style: MLNStyle) {
    let size = CGSize(width: 20, height: 20)
    if style.image(forName: "tpbus-stop-sq") == nil {
      let sq = UIGraphicsImageRenderer(size: size).image { _ in
        UIColor.black.setFill()
        UIBezierPath(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 6).fill()
      }
      style.setImage(sq.withRenderingMode(.alwaysTemplate), forName: "tpbus-stop-sq")
    }
    if style.image(forName: "tpbus-stop-bus") == nil {
      let config = UIImage.SymbolConfiguration(pointSize: 11, weight: .bold)
      let glyph = UIImage(systemName: "bus.fill", withConfiguration: config)?.withTintColor(.white, renderingMode: .alwaysOriginal)
      let img = UIGraphicsImageRenderer(size: size).image { _ in
        guard let glyph else { return }
        let g = glyph.size
        glyph.draw(in: CGRect(x: (size.width - g.width) / 2, y: (size.height - g.height) / 2, width: g.width, height: g.height))
      }
      style.setImage(img, forName: "tpbus-stop-bus")
    }
  }

  /** Re-draws the heads when a ball or lamp window ends, so a head changes look on time between scene updates (no per-second work). */
  private var signalFlipTimer: Timer?

  private func syncSignalsLayer() {
    guard let style = mapView.style else { return }
    let now = clock.nowEpochMs()
    signalFlipTimer?.invalidate()
    signalFlipTimer = nil
    if let next = SignalClock.nextChange(scene.signals.heads, after: now) {
      let t = Timer(timeInterval: max(0.05, (next - now) / 1000 + 0.02), repeats: false) { [weak self] _ in self?.syncSignalsLayer() }
      RunLoop.main.add(t, forMode: .common)
      signalFlipTimer = t
    }
    let active = SignalClock.evaluate(scene.signals.heads, at: now)
    let features: [MLNShape] = active.map { s in
      let f = MLNPointFeature()
      f.coordinate = CLLocationCoordinate2D(latitude: s.lat, longitude: s.lon)
      f.attributes = ["id": s.id, "state": s.state, "look": s.lookKey, "kerb": s.kerbPost ? 1 : 0]
      if style.image(forName: s.lookKey) == nil {
        style.setImage(SignalHeadImage.render(s), forName: s.lookKey)
      }
      return f
    }
    writeSource(style, Src.signals, features)
  }

  /**
   * Basemap points of interest. `subdued` (route and ride) keeps them as orienting landmarks (Contract §6 priority order) but recedes
   * them behind transit; low power drops them, as GL JS's low-power ride does (core/ride-power.ts RIDE_HIDDEN_SYMBOLS).
   */
  private func syncBasemapPresentation() {
    guard let style = mapView.style else { return }
    syncCatalogStops()
    let subdued = scene.basemap.landmarkPriority == "subdued"
    let lowPower = scene.profile.power == "low" || ProcessInfo.processInfo.isLowPowerModeEnabled
    let opacity = NSExpression(forConstantValue: subdued ? 0.55 : 1.0)
    // The ranked POI layers only (core/ride-power.ts RIDE_HIDDEN_SYMBOLS): rail and airports (poi_transit) orient a ride and stay as they are.
    for layer in style.layers {
      guard ["poi_r20", "poi_r7", "poi_r1", "poi_shop"].contains(layer.identifier), let sym = layer as? MLNSymbolStyleLayer else { continue }
      sym.isVisible = !lowPower
      sym.iconOpacity = opacity
      sym.textOpacity = opacity
    }
  }

  // MARK: - Direct Native LocationService Rider Visualization

  private func syncLocationSubscription() {
    guard phase == "ready", scene.location.visibility == "visible", scene.location.source == "device" else {
      LocationService.shared.unregisterClient(id: locationClientId)
      return
    }
    var req = LocationClientRequirement.rendererDot
    req.wantsHeading = scene.location.showHeading ?? true
    LocationService.shared.registerClient(
      id: locationClientId,
      requirement: req,
      onFix: { [weak self] fixes in
        guard let self, let loc = fixes.last else { return }
        self.liveDeviceCoordinate = loc.coordinate
        self.liveDeviceAccuracy = max(0, loc.horizontalAccuracy)
        if self.styleLoaded { self.syncRiderLayer() }
      },
      onHeading: { [weak self] deg in
        guard let self else { return }
        self.liveDeviceHeadingDeg = deg
        if self.styleLoaded { self.syncRiderLayer() }
      }
    )
  }

  private func syncRiderLayer() {
    guard let style = mapView.style else { return }
    let empty = MLNShapeCollectionFeature(shapes: [])
    guard scene.location.visibility == "visible" else {
      writeSource(style, Src.riderDot, shape: empty)
      writeSource(style, Src.riderAccuracy, shape: empty)
      writeSource(style, Src.riderCone, shape: empty)
      return
    }

    let coord: CLLocationCoordinate2D?
    let accM: Double
    let headingDeg: Double?
    if scene.location.source == "estimatedJourney" {
      coord = (scene.location.coordinate?.count == 2)
        ? CLLocationCoordinate2D(latitude: scene.location.coordinate![1], longitude: scene.location.coordinate![0])
        : nil
      accM = scene.location.accuracyMetres ?? 0
      headingDeg = nil // Heading cone only applies to raw device source
    } else {
      if let live = liveDeviceCoordinate {
        coord = live
        accM = liveDeviceAccuracy
      } else if let c = scene.location.coordinate, c.count == 2 {
        coord = CLLocationCoordinate2D(latitude: c[1], longitude: c[0])
        accM = scene.location.accuracyMetres ?? 0
      } else {
        coord = nil
        accM = 0
      }
      headingDeg = (scene.location.showHeading ?? true) ? (liveDeviceHeadingDeg ?? scene.location.headingConeDeg) : nil
    }

    guard let c = coord else {
      writeSource(style, Src.riderDot, shape: empty)
      writeSource(style, Src.riderAccuracy, shape: empty)
      writeSource(style, Src.riderCone, shape: empty)
      return
    }

    let dot = MLNPointFeature()
    dot.coordinate = c
    writeSource(style, Src.riderDot, shape: dot)

    if accM >= 8 && accM <= 250 {
      var ring: [CLLocationCoordinate2D] = []
      for i in 0 ... 24 {
        let a = Double(i) * (2 * .pi / 24.0)
        let o = offsetCoordinate(lon: c.longitude, lat: c.latitude, east: cos(a) * accM, north: sin(a) * accM)
        ring.append(CLLocationCoordinate2D(latitude: o.lat, longitude: o.lon))
      }
      writeSource(style, Src.riderAccuracy, shape: MLNPolygonFeature(coordinates: ring, count: UInt(ring.count)))
    } else {
      writeSource(style, Src.riderAccuracy, shape: empty)
    }

    if let h = headingDeg {
      let coneLen = 42.0
      let halfAngle = 28.0 * .pi / 180.0
      let hRad = h * .pi / 180.0
      var pts = [c]
      for step in -3 ... 3 {
        let a = hRad + Double(step) / 3.0 * halfAngle
        let o = offsetCoordinate(lon: c.longitude, lat: c.latitude, east: sin(a) * coneLen, north: cos(a) * coneLen)
        pts.append(CLLocationCoordinate2D(latitude: o.lat, longitude: o.lon))
      }
      pts.append(c)
      writeSource(style, Src.riderCone, shape: MLNPolygonFeature(coordinates: pts, count: UInt(pts.count)))
    } else {
      writeSource(style, Src.riderCone, shape: empty)
    }
  }

  // MARK: - Local Touch-Time Semantic Hit Testing

  @objc private func handleTap(_ tap: UITapGestureRecognizer) {
    releasePress(after: 0.3) // the tap landed: the glow fades as the stop view takes over
    guard phase == "ready", scene.profile.visibility == "visible" else { return }
    let pt = tap.location(in: mapView)
    let coord = mapView.convert(pt, toCoordinateFrom: mapView)
    guard CLLocationCoordinate2DIsValid(coord) else { return }

    var candidates: [WireHitTarget] = []
    // 1. Live overlay vehicles
    candidates.append(contentsOf: overlay.hitTestVehicles(at: pt, maxRadiusPt: 24))

    // 2. Private MapLibre transit layers
    if styleLoaded {
      // Callout pills: a tap on the pill itself (the app acts on its target). Only placed pills are returned.
      for f in mapView.visibleFeatures(at: pt, styleLayerIdentifiers: [Layer.callout]) {
        if let cid = f.attribute(forKey: "id") as? String { candidates.append(.callout(id: cid, distance: 0)) }
      }
      let box = CGRect(x: pt.x - 22, y: pt.y - 22, width: 44, height: 44)
      let routeHits = mapView.visibleFeatures(in: box, styleLayerIdentifiers: [Layer.routeStop])
      for f in routeHits {
        if let rid = f.attribute(forKey: "routeId") as? String,
           let dir = (f.attribute(forKey: "direction") as? NSNumber)?.intValue,
           let occ = (f.attribute(forKey: "occurrence") as? NSNumber)?.intValue,
           let lid = f.attribute(forKey: "locationId") as? String
        {
          let anchor = mapView.convert(f.coordinate, toPointTo: mapView)
          candidates.append(.routeStop(routeId: rid, direction: dir, occurrence: occ, locationId: lid, distance: Double(hypot(pt.x - anchor.x, pt.y - anchor.y))))
        }
      }

      let stopHits = mapView.visibleFeatures(
        in: box,
        styleLayerIdentifiers: Set(Layer.stopLodDots + Layer.stopSideLabels + [Layer.stopDot, Layer.stopLabel, Layer.stopDotActive, Layer.stopLabelActive])
      )
      var seenStops = Set<String>()
      for f in stopHits {
        if let pid = f.attribute(forKey: "placeId") as? String,
           let lid = f.attribute(forKey: "locationId") as? String,
           seenStops.insert("\(pid):\(lid)").inserted
        {
          let anchor = mapView.convert(f.coordinate, toPointTo: mapView)
          candidates.append(.stop(placeId: pid, locationId: lid, distance: Double(hypot(pt.x - anchor.x, pt.y - anchor.y))))
        }
      }

      // Signal heads: the drawn head image (Taipei-style heads), or the plain dot of a head without one. In every build, as on Android:
      // the app acts on a signal only where it shows signal cards (debug builds, contract §7) and otherwise drops the candidate.
      let sigHits = mapView.visibleFeatures(in: box, styleLayerIdentifiers: [Layer.signalHead, Layer.signalDot])
      var seenSignals = Set<String>()
      for f in sigHits {
        if let sid = f.attribute(forKey: "id") as? String, seenSignals.insert(sid).inserted {
          let anchor = mapView.convert(f.coordinate, toPointTo: mapView)
          candidates.append(.signal(id: sid, distance: Double(hypot(pt.x - anchor.x, pt.y - anchor.y))))
        }
      }
    }

    // YouBike stations, once fully faded in (a badge still fading in is a tap on the map, as on GL JS).
    if styleLoaded, scene.bikes?.visible == true, mapView.zoomLevel >= Self.bikeMinZoom + Self.bikeFadeZoom {
      let box = CGRect(x: pt.x - 22, y: pt.y - 22, width: 44, height: 44)
      var seenBikes = Set<String>()
      // A count's pill is wider than the disc: a tap anywhere along it counts as on the badge (its length off the distance across).
      let counted = mapView.zoomLevel >= Self.bikeCountZoom && scene.bikes?.dim != true ? Set(scene.bikeCounts?.ids ?? []) : []
      let halfRun = (Self.bikePill.w - Self.bikePill.h) / 2
      for f in mapView.visibleFeatures(in: box, styleLayerIdentifiers: [Layer.bikeIcon]) {
        if let bid = f.attribute(forKey: "id") as? String, seenBikes.insert(bid).inserted {
          let anchor = mapView.convert(f.coordinate, toPointTo: mapView)
          let dx = counted.contains(bid) ? max(0, abs(pt.x - anchor.x) - halfRun) : pt.x - anchor.x
          candidates.append(.bikeStation(id: bid, distance: Double(hypot(dx, pt.y - anchor.y))))
        }
      }
    }

    candidates.append(.map(lon: coord.longitude, lat: coord.latitude))
    let sorted = HitCandidateSorter.sort(candidates)
    interactionSeq += 1
    send(.tap(
      interactionId: "tap-\(generation)-\(interactionSeq)",
      generation: generation,
      sceneRevision: revision,
      contextEpoch: scene.contextEpoch,
      coordinate: [coord.longitude, coord.latitude],
      candidates: sorted
    ))
  }

  func gestureRecognizer(_: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool { true }

  /**
   * Touch-down on the semantic tap: the first finger on a stop lights it at once, since the tap itself waits out the double-tap interval;
   * a second tap (double-tap or double-tap-drag zoom) or a second finger puts it out.
   */
  func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard g === semanticTap else { return true }
    if touch.tapCount >= 2 || g.numberOfTouches > 0 { releasePress() } else { pressStop(at: touch.location(in: mapView)) }
    return true
  }

  /** Light the stop or route stop nearest `pt` (the tap's 44 pt box), until the tap lands, a gesture takes the map, or 0.9 s pass. */
  private func pressStop(at pt: CGPoint) {
    guard phase == "ready", styleLoaded, scene.profile.visibility == "visible", let style = mapView.style else { return }
    let box = CGRect(x: pt.x - 22, y: pt.y - 22, width: 44, height: 44)
    let hits = mapView.visibleFeatures(in: box, styleLayerIdentifiers: Set(Layer.stopMarkers + [Layer.routeStop]))
    let nearest = hits.min { a, b in
      let pa = mapView.convert(a.coordinate, toPointTo: mapView), pb = mapView.convert(b.coordinate, toPointTo: mapView)
      return hypot(pa.x - pt.x, pa.y - pt.y) < hypot(pb.x - pt.x, pb.y - pt.y)
    }
    guard let stop = nearest else { return releasePress() }
    let point = MLNPointFeature()
    point.coordinate = stop.coordinate
    writeSource(style, Src.press, shape: point)
    (style.layer(withIdentifier: Layer.press) as? MLNCircleStyleLayer)?.circleOpacity = NSExpression(forConstantValue: 0.5)
    pressToken += 1
    releasePress(after: 0.9)
  }

  /** Fade the press glow out, now or after `delay` unless another press came first. */
  private func releasePress(after delay: TimeInterval = 0) {
    if delay <= 0 { pressToken += 1 }
    let token = pressToken
    let fade = { [weak self] in
      guard let self, token == self.pressToken else { return }
      (self.mapView.style?.layer(withIdentifier: Layer.press) as? MLNCircleStyleLayer)?.circleOpacity = NSExpression(forConstantValue: 0)
    }
    if delay <= 0 { fade() } else { DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: fade) }
  }

  // MARK: - MLNMapViewDelegate

  private func gestureAxes(from reason: MLNCameraChangeReason) -> [WireCameraAxis] {
    var out: [WireCameraAxis] = []
    if reason.contains(.gesturePan) { out.append(.center) }
    if !reason.intersection([.gesturePinch, .gestureZoomIn, .gestureZoomOut, .gestureOneFingerZoom]).isEmpty { out.append(.zoom) }
    if reason.contains(.gestureRotate) { out.append(.bearing) }
    if reason.contains(.gestureTilt) { out.append(.tilt) }
    return out
  }

  func mapView(_: MLNMapView, regionWillChangeWith reason: MLNCameraChangeReason, animated _: Bool) {
    guard !applyingProgrammaticCamera else { return }
    let axes = gestureAxes(from: reason)
    if !axes.isEmpty {
      releasePress() // a pan, pinch or zoom took the map: not a tap
      gestureSinceTiltSettle = true
      collapseAttributionText()
      activeCommandId = nil // Native gesture owns the camera immediately
      for ev in cameraMachine.gestureUpdate(axes: axes, camera: currentCameraAxes()) { send(ev) }
    }
  }

  func mapView(_: MLNMapView, regionIsChangingWith reason: MLNCameraChangeReason) {
    overlay.cameraDidChange()
    guard !applyingProgrammaticCamera else { return }
    let axes = gestureAxes(from: reason)
    if !axes.isEmpty {
      for ev in cameraMachine.gestureUpdate(axes: axes, camera: currentCameraAxes()) { send(ev) }
    }
  }

  func mapView(_: MLNMapView, regionDidChangeWith _: MLNCameraChangeReason, animated _: Bool) {
    if styleLoaded, !(scene.context.callouts ?? []).isEmpty {
      let turned = abs(((mapView.direction - calloutBearing + 540).truncatingRemainder(dividingBy: 360)) - 180)
      // A pill's side depends on how the user sees the map: again after half an octant of turn, or a whole zoom level (the stretch of
      // route a pill keeps off scales with it). The pills are only re-set if a side changed.
      if turned > 22.5 || abs(mapView.zoomLevel - calloutZoom) >= 1 { syncCalloutLayer(onlyIfSidesChanged: true) }
    }
    overlay.cameraDidChange()
    prefetchShapeRegion()
    guard !applyingProgrammaticCamera else { return }
    // Once per user gesture, not only on `.gestureTilt`: MapLibre does not tag every change that ends a two-finger tilt as one.
    if gestureSinceTiltSettle {
      gestureSinceTiltSettle = false
      settleTilt()
    }
    let wasGesture = cameraMachine.activeGestureId != nil
    for ev in cameraMachine.gestureEnded(camera: currentCameraAxes()) { send(ev) }
    if wasGesture { applyViewport(scene.viewport) } // a band that arrived during the gesture
  }

  /**
   * The contract has two tilt levels (flat and tilted, Contract §4): a two-finger tilt settles on the one `currentCameraAxes` reports, so
   * the camera the app reads back is the camera on screen.
   */
  private func settleTilt() {
    let pitch = mapView.camera.pitch
    let level: CGFloat = pitch > Self.tiltThresholdDeg ? Self.tiltedPitchDeg : 0
    guard abs(pitch - level) > 0.5 else { return }
    let cam = mapView.camera
    cam.pitch = level
    // Programmatic: MapLibre reports the change it interrupts synchronously, which must not read as the end of another gesture.
    applyingProgrammaticCamera = true
    mapView.setCamera(cam, withDuration: 0.26, animationTimingFunction: NativeRendererController.settleCurve)
    applyingProgrammaticCamera = false
  }

  func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
    guard !styleLoaded else { return }
    styleLoaded = true
    Self.dropBasemapBusStops(in: style)
    installPrivateLayers(in: style)
    applyBasemapPaints(in: style)
    syncTransitContextLayers()
    syncSignalsLayer()
    syncBikeLayer()
    syncBasemapPresentation()
    syncRiderLayer()
  }

  #if DEBUG
    func mapViewWillStartRenderingFrame(_: MLNMapView) { MapDrawProbe.shared.noteMapFrameStart() }
  #endif

  /** Nothing left to render or fade: label placement has settled. */
  func mapViewDidBecomeIdle(_: MLNMapView) {
    #if DEBUG
      MapDrawProbe.shared.noteIdle()
    #endif
    overlay?.chevrons.mapDidBecomeIdle()
  }

  func mapViewDidFinishRenderingFrame(_: MLNMapView, fullyRendered: Bool, frameEncodingTime _: Double, frameRenderingTime _: Double) {
    #if DEBUG
      InteractionProbe.shared.noteFrame()
      MapDrawProbe.shared.noteMapFrame()
    #endif
    basemapFrames += 1
    if fullyRendered { startAttributionClockIfShown() }
    if fullyRendered && basemapStatus != "usable" {
      basemapStatus = "usable"
      emitStatus()
    }
  }

  func mapViewDidFailLoadingMap(_: MLNMapView, withError error: Error) {
    #if DEBUG
      NSLog("[tpbus] MapLibre failed loading the map: %@", String(describing: error))
    #endif
    loadErrors += 1
    if basemapStatus == "loading" {
      basemapStatus = "unavailable"
      emitStatus()
    }
  }

  // MARK: - Helpers

  private func configureLogging() {
    MLNLoggingConfiguration.shared.loggingLevel = .error
    MLNLoggingConfiguration.shared.handler = { [weak self] level, _, _, message in
      guard level == .error || level == .fault else { return }
      #if DEBUG
        NSLog("[tpbus] MapLibre %@: %@", level == .fault ? "fault" : "error", message) // counted below, but say what it was in dev builds
      #endif
      DispatchQueue.main.async {
        guard let self else { return }
        self.loadErrors += 1
        if self.basemapStatus == "loading" && self.basemapFrames == 0 && self.loadErrors >= 3 {
          self.basemapStatus = "unavailable"
          self.emitStatus()
        }
      }
    }
  }

  private func configureLifecycleObservers() {
    let nc = NotificationCenter.default
    observers.append(nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
      self?.isBackgrounded = true
      self?.applyEffectiveFps()
    })
    observers.append(nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
      self?.isBackgrounded = false
      self?.applyEffectiveFps()
    })
    observers.append(nc.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
      self?.applyEffectiveFps()
    })
    observers.append(nc.addObserver(forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: .main) { [weak self] _ in
      guard let self else { return }
      self.applyRenderProfile(self.scene.profile)
    })
  }

  private func emitStatus() {
    send(.status(WireRendererStatus(generation: generation, phase: phase, basemap: basemapStatus)))
  }

  private func send(_ event: WireRendererEvent) {
    #if DEBUG
      InteractionProbe.shared.noteEvent(event.kind)
    #endif
    bridgeMessagesOut += 1
    if let cp = event.checkpoint {
      emit(event.with(checkpoint: framed(cp)))
    } else {
      emit(event)
    }
  }

  // MARK: - Framing (visible bounds and framing watches, from MapLibre Native's own projection)

  private var framingInsets: WireInsets { scene.viewport.framingInsets }

  /** A checkpoint with the ground visible in the framing band and every framing watch's state, evaluated now. */
  private func framed(_ cp: WireCameraCheckpoint) -> WireCameraCheckpoint {
    let watches = evaluateWatches()
    for w in watches { lastWatch[w.id] = w.inside }
    return WireCameraCheckpoint(contextEpoch: cp.contextEpoch, axes: cp.axes, visibleBounds: bandBounds(), watches: watches.isEmpty ? nil : watches)
  }

  private func bandBounds() -> WireGeoBounds? {
    let size = mapView.bounds.size
    guard size.width > 0, size.height > 0 else { return nil }
    let i = framingInsets
    let x0 = CGFloat(i.left), x1 = size.width - CGFloat(i.right), y0 = CGFloat(i.top), y1 = size.height - CGFloat(i.bottom)
    let corners = [CGPoint(x: x0, y: y0), CGPoint(x: x1, y: y0), CGPoint(x: x0, y: y1), CGPoint(x: x1, y: y1)]
      .map { mapView.convert($0, toCoordinateFrom: mapView) }
      .filter { CLLocationCoordinate2DIsValid($0) }
    guard !corners.isEmpty else { return nil }
    return WireGeoBounds(
      west: corners.map(\.longitude).min()!,
      south: corners.map(\.latitude).min()!,
      east: corners.map(\.longitude).max()!,
      north: corners.map(\.latitude).max()!
    )
  }

  private func evaluateWatches() -> [WireFramingWatchState] {
    guard let watches = scene.watches, !watches.isEmpty else { return [] }
    let size = mapView.bounds.size
    return watches.map { w in
      var pt: CGPoint?
      if w.target.kind == "vehicle", let id = w.target.id {
        pt = overlay.anchor(forVehicle: id)
      } else if let c = w.target.coordinate, c.count == 2 {
        pt = mapView.convert(CLLocationCoordinate2D(latitude: c[1], longitude: c[0]), toPointTo: mapView)
      }
      guard let p = pt else { return WireFramingWatchState(id: w.id, inside: false) }
      let inside = SceneValidation.insideBand(
        x: Double(p.x), y: Double(p.y), width: Double(size.width), height: Double(size.height), insets: framingInsets, marginPt: w.marginPt
      )
      return WireFramingWatchState(id: w.id, inside: inside)
    }
  }

  /** While no command or gesture moves the camera, report watch targets (moving vehicles) that crossed the band boundary. */
  private func checkWatchesAtRest() {
    guard phase == "ready", scene.watches?.isEmpty == false, activeCommandId == nil, cameraMachine.activeGestureId == nil else { return }
    for w in evaluateWatches() where lastWatch[w.id] != w.inside {
      lastWatch[w.id] = w.inside
      send(.framingWatchChanged(generation: generation, contextEpoch: scene.contextEpoch, watch: w))
    }
  }
}

/** Serves bundled OpenFreeMap glyph ranges locally so warm-offline and first render need fewer network fetches. */
private final class BundledMapGlyphsProtocol: URLProtocol {
  static let install: Void = {
    let network = MLNNetworkConfiguration.sharedManager
    let session = network.sessionConfiguration ?? .default
    session.protocolClasses = [BundledMapGlyphsProtocol.self] + (session.protocolClasses ?? [])
    network.sessionConfiguration = session
  }()

  private static let fonts: Set<String> = ["Noto Sans Regular", "Noto Sans Bold", "Noto Sans Italic"]
  private static let ranges: Set<String> = ["0-255", "256-511", "512-767", "768-1023", "8192-8447"]

  private static func resource(_ request: URLRequest) -> URL? {
    guard request.httpMethod == "GET", let url = request.url, url.scheme == "https", url.host == "tiles.openfreemap.org",
          url.pathComponents.count == 4, url.pathComponents[1] == "fonts" else { return nil }
    let font = url.pathComponents[2], range = url.deletingPathExtension().lastPathComponent
    guard url.pathExtension == "pbf", fonts.contains(font), ranges.contains(range) else { return nil }
    return Bundle.main.url(forResource: range, withExtension: "pbf", subdirectory: "public/map/fonts/\(font)")
  }

  override class func canInit(with request: URLRequest) -> Bool { resource(request) != nil }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    guard let url = request.url, let local = Self.resource(request), let bytes = try? Data(contentsOf: local),
          let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/x-protobuf"])
    else {
      client?.urlProtocol(self, didFailWithError: URLError(.fileDoesNotExist))
      return
    }
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: bytes)
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

// MARK: - Drawing helpers

extension UIColor {
  /** `#rrggbb` (anything else is mid grey). */
  convenience init(hexString: String) {
    let hex = hexString.hasPrefix("#") ? String(hexString.dropFirst()) : hexString
    guard hex.count == 6, let v = UInt32(hex, radix: 16) else {
      self.init(white: 0.5, alpha: 1)
      return
    }
    self.init(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
  }
}

/**
 * A Taipei-style signal head image, ported from the web drawing (src/backends/gl-js/signal-heads-draw.ts drawRealHead): red, amber and green
 * balls (one lit; a flashing ball is drawn as a ring), a row of arrow lamps for the movements the approach gets on an arrow, a white ring
 * on the selected route's movement, and a stem with its foot at the anchor (bottom centre, or bottom left on a kerb post).
 */
private enum SignalHeadImage {
  private static let body = UIColor(hexString: "#2B3138")

  static func render(_ s: ActiveSignalCountdown) -> UIImage {
    let arrows = ["L", "S", "R"].filter { m in s.lamps.contains { $0.move == m } }
    let cell: CGFloat = 8
    let w = CGFloat(max(3, arrows.count)) * cell + 8
    let bodyH: CGFloat = arrows.isEmpty ? 14.5 : 22.5
    let h = bodyH + 8
    return UIGraphicsImageRenderer(size: CGSize(width: w, height: h)).image { ctx in
      let g = ctx.cgContext
      // stem
      let sx: CGFloat = s.kerbPost ? 1.5 : w / 2 - 1
      body.setFill()
      g.fill(CGRect(x: sx, y: bodyH - 1, width: 2, height: h - bodyH + 0.5))
      // halo + body
      let halo = UIBezierPath(roundedRect: CGRect(x: 0.75, y: 0.75, width: w - 1.5, height: bodyH), cornerRadius: 5)
      UIColor.white.setFill()
      halo.fill()
      UIColor.black.withAlphaComponent(0.28).setStroke()
      halo.lineWidth = 1
      halo.stroke()
      body.setFill()
      UIBezierPath(roundedRect: CGRect(x: 2.25, y: 2.25, width: w - 4.5, height: bodyH - 3), cornerRadius: 3.8).fill()
      // balls
      let lit = s.state == "red" ? 0 : s.state == "amber" ? 1 : 2
      let balls: [(on: String, off: String)] = [("#FF4B45", "#4A2B2B"), ("#FFC21A", "#4A412B"), ("#2EE08F", "#1F4A38")]
      for (i, b) in balls.enumerated() {
        let c = CGPoint(x: w / 2 + CGFloat(i - 1) * cell, y: 8.3)
        let dot = UIBezierPath(arcCenter: c, radius: 3, startAngle: 0, endAngle: .pi * 2, clockwise: true)
        if i == lit && s.flashing {
          UIColor(hexString: b.off).setFill()
          dot.fill()
          UIColor(hexString: b.on).setStroke()
          dot.lineWidth = 1.2
          dot.stroke()
        } else {
          UIColor(hexString: i == lit ? b.on : b.off).setFill()
          dot.fill()
        }
      }
      // arrow lamps
      for (i, m) in arrows.enumerated() {
        let on = s.lamps.first { $0.move == m }?.on ?? false
        let c = CGPoint(x: w / 2 + (CGFloat(i) - CGFloat(arrows.count - 1) / 2) * cell, y: 16.3)
        UIColor(hexString: "#161a1e").setFill()
        UIBezierPath(arcCenter: c, radius: 3.3, startAngle: 0, endAngle: .pi * 2, clockwise: true).fill()
        UIColor(hexString: on ? "#2EE08F" : "#1F4A38").setFill()
        arrowPath(m, at: c, size: 5.4).fill()
        if s.emphasisMove == m { ring(at: c, radius: 4.3) }
      }
      if let em = s.emphasisMove, !arrows.contains(em) {
        ring(at: CGPoint(x: w / 2 + CGFloat(lit - 1) * cell, y: 8.3), radius: 3.9) // the route's movement runs on the balls
      }
    }
  }

  private static func ring(at c: CGPoint, radius: CGFloat) {
    let r = UIBezierPath(arcCenter: c, radius: radius, startAngle: 0, endAngle: .pi * 2, clockwise: true)
    r.lineWidth = 1.4
    UIColor.white.setStroke()
    r.stroke()
  }

  /** An arrow for movement m centred at c (up = ahead), as the web drawing's `arrow`. */
  private static func arrowPath(_ m: String, at c: CGPoint, size s: CGFloat) -> UIBezierPath {
    let p = UIBezierPath()
    p.move(to: CGPoint(x: 0, y: -s / 2))
    p.addLine(to: CGPoint(x: s * 0.42, y: -s * 0.05))
    p.addLine(to: CGPoint(x: s * 0.16, y: -s * 0.05))
    p.addLine(to: CGPoint(x: s * 0.16, y: s / 2))
    p.addLine(to: CGPoint(x: -s * 0.16, y: s / 2))
    p.addLine(to: CGPoint(x: -s * 0.16, y: -s * 0.05))
    p.addLine(to: CGPoint(x: -s * 0.42, y: -s * 0.05))
    p.close()
    p.apply(CGAffineTransform(rotationAngle: m == "L" ? -.pi / 2 : m == "R" ? .pi / 2 : 0))
    p.apply(CGAffineTransform(translationX: c.x, y: c.y))
    return p
  }
}
