// Strict typed Codable schemas for the TPBusRenderer native bridge (Contract §§3, 6–9).
// Zero untyped string/unknown[] operations. Protocol mismatches fail explicitly.
import Foundation

/** 2 (contract §19): a transaction's context carries only the parts it replaces, and route stop occurrences are their own part. */
public let rendererProtocolVersion = 2

public enum WireTiltLevel: String, Codable, Equatable {
  case flat
  case tilted
}

public enum WireCameraAxis: String, Codable, Equatable {
  case center
  case zoom
  case bearing
  case tilt
}

public enum WireTransitRole: String, Codable, Equatable {
  case focused
  case relevant
  case context
}

public enum WireCameraOutcome: String, Codable, Equatable {
  case completed
  case interrupted
  case superseded
  case rejected
}

public struct WireInsets: Codable, Equatable {
  public let top: Double
  public let right: Double
  public let bottom: Double
  public let left: Double

  public init(top: Double, right: Double, bottom: Double, left: Double) {
    self.top = top
    self.right = right
    self.bottom = bottom
    self.left = left
  }
}

public struct WireRect: Codable, Equatable {
  public let x: Double
  public let y: Double
  public let width: Double
  public let height: Double

  public init(x: Double, y: Double, width: Double, height: Double) {
    self.x = x
    self.y = y
    self.width = width
    self.height = height
  }
}

public struct WireViewport: Codable, Equatable {
  public let widthPt: Double
  public let heightPt: Double
  public let framingInsets: WireInsets
  public let inputExclusionRects: [WireRect]
}

public struct WireCameraAxes: Codable, Equatable {
  public let center: [Double]
  public let zoom: Double
  public let bearingDeg: Double
  public let tilt: WireTiltLevel

  public init(center: [Double], zoom: Double, bearingDeg: Double, tilt: WireTiltLevel) {
    self.center = center
    self.zoom = zoom
    self.bearingDeg = bearingDeg
    self.tilt = tilt
  }

  public var isValid: Bool {
    center.count == 2 && center[0].isFinite && center[1].isFinite && abs(center[0]) <= 180 && abs(center[1]) <= 90 &&
      zoom.isFinite && bearingDeg.isFinite
  }
}

public struct WirePartialCameraAxes: Codable, Equatable {
  public let center: [Double]?
  public let zoom: Double?
  public let bearingDeg: Double?
  public let tilt: WireTiltLevel?
}

public struct WireFitTarget: Codable, Equatable {
  public let points: [[Double]]
  public let priority: String // "required" | "preferred"
}

public struct WireZoomRange: Codable, Equatable {
  public let min: Double
  public let max: Double
}

public struct WireFitConstraints: Codable, Equatable {
  public let mutableAxes: [WireCameraAxis]
  public let preferredZoom: Double?
  public let zoomRange: WireZoomRange
  public let maxAutoZoomOut: Double?
  public let bearingDeg: Double?
  public let tilt: WireTiltLevel?
  /** Clear margin (pt) between fitted targets and the framing band's edges; clamped to a quarter of the band. */
  public var marginPt: Double? = nil
}

public struct WireCameraTarget: Codable, Equatable {
  public let kind: String // "axes" | "fit"
  public let axes: WirePartialCameraAxes?
  public let targets: [WireFitTarget]?
  public let constraints: WireFitConstraints?
}

public struct WireCameraTransition: Codable, Equatable {
  public let kind: String // "instant" | "animate"
  public let durationMs: Double?
}

public struct WireCameraCommand: Codable, Equatable {
  public let id: String
  public let generation: Int
  public let contextEpoch: Int
  public let source: String
  public let target: WireCameraTarget
  public let framingInsets: WireInsets?
  public let transition: WireCameraTransition
}

public struct WireGeoBounds: Codable, Equatable {
  public let west: Double
  public let south: Double
  public let east: Double
  public let north: Double

  public init(west: Double, south: Double, east: Double, north: Double) {
    self.west = west
    self.south = south
    self.east = east
    self.north = north
  }
}

public struct WireFramingWatchState: Codable, Equatable {
  public let id: String
  public let inside: Bool

  public init(id: String, inside: Bool) {
    self.id = id
    self.inside = inside
  }
}

public struct WireCameraCheckpoint: Codable, Equatable {
  public let contextEpoch: Int
  public let axes: WireCameraAxes
  /** Ground visible in the framing band (the renderer's own projection). */
  public var visibleBounds: WireGeoBounds? = nil
  /** Every framing watch of the applied scene at this checkpoint. */
  public var watches: [WireFramingWatchState]? = nil

  public init(contextEpoch: Int, axes: WireCameraAxes, visibleBounds: WireGeoBounds? = nil, watches: [WireFramingWatchState]? = nil) {
    self.contextEpoch = contextEpoch
    self.axes = axes
    self.visibleBounds = visibleBounds
    self.watches = watches
  }
}

public struct WireBasemapState: Codable, Equatable {
  public let theme: String
  public let stopTheme: String?
  public let stylized: Double?
  public let language: String
  public let landmarkPriority: String
}

/** A stretch of one of the app's road shapes (RouteShapeStore, contract §17): pattern key, geometry token, inclusive vertex range. */
public struct WireRouteShapeRef: Codable, Equatable, Hashable {
  public let key: String
  public let token: String
  public let fromVertex: Int
  public let toVertex: Int

  public init(key: String, token: String, fromVertex: Int, toVertex: Int) {
    self.key = key
    self.token = token
    self.fromVertex = fromVertex
    self.toVertex = toVertex
  }
}

public struct WireRouteGeometry: Codable, Equatable {
  public let id: String
  public let routeId: String
  public let direction: Int
  /** Empty when the line comes by `shape` reference. */
  public let points: [[Double]]
  public let approximate: Bool
  public let branch: Bool?
  public let opacity: Double?
  public let shape: WireRouteShapeRef?
}

public struct WireRouteStopOccurrence: Codable, Equatable {
  public let routeId: String
  public let direction: Int
  public let occurrence: Int
  public let isContext: Bool?
  public let isSelected: Bool?
  public let isLoop: Bool?
  public let isTerminal: Bool?
  public let isRideDestination: Bool?
}

public struct WireStopPresentation: Codable, Equatable {
  public let placeId: String
  public let locationId: String
  public let coordinate: [Double]
  public let label: String
  public let secondaryLabel: String?
  public let role: WireTransitRole
  public let weight: Double?
  public let bearingDeg: Double?
  public let colorIndex: Int?
  public let selected: Bool?
  public let routeOccurrence: WireRouteStopOccurrence?
  /** The free map's side for the carousel card in view: a soft glow under its marker. Absent from older apps. */
  public var glow: Bool? = nil
}

public struct WireSemanticHighlight: Codable, Equatable {
  public let id: String
  public let kind: String
  public let points: [[Double]]
  public let polygon: [[Double]]?
  public let colorIndex: Int?
  public let selected: Bool?
  /** A lane whose buses travel towards its first point (an approach): chevrons point back along `points`. */
  public var towardStart: Bool? = nil
  /** A lane or bay as wide as its road, in metres; nil uses the lane width. */
  public var widthMetres: Double? = nil
  /** `planLeg` and `planStop`: a train ride's official line colour (`#RRGGBB`), drawn over `colorIndex`'s slot. */
  public var colour: String? = nil
  /** `planStop` only: the stop's name as drawn. */
  public var label: String? = nil

  /** `colour` when it is a well-formed `#RRGGBB`, else nil (the slot colour is used). */
  public var lineHex: String? {
    guard let c = colour, c.count == 7, c.first == "#", c.dropFirst().allSatisfy({ $0.isHexDigit }) else { return nil }
    return c
  }
}

public struct WireCalloutTarget: Codable, Equatable {
  public let kind: String // "stop" | "routeStop"
  public var placeId: String? = nil
  public let locationId: String
  public var routeId: String? = nil
  public var direction: Int? = nil
  public var occurrence: Int? = nil
}

/** A map-anchored pill drawn and collision-placed natively (boarding side, selected stop, route stop, terminus). */
public struct WireMapCallout: Codable, Equatable {
  public let id: String
  public let kind: String
  public let anchor: [Double]
  public let text: String
  public var secondaryText: String? = nil
  public var colorIndex: Int? = nil
  public let emphasis: String // "selected" | "normal" | "muted"
  public let priority: Double
  public let leader: Bool
  public var target: WireCalloutTarget? = nil
}

/** A whole context (a snapshot's, or the one a renderer holds). `routeStops` and `callouts` absent mean none. */
public struct WireTransitContext: Codable, Equatable {
  public let routes: [WireRouteGeometry]
  /** Stop state: the sides whose look depends on what is open. No route occurrences (contract §19 C2). */
  public let stops: [WireStopPresentation]
  /** Route stop occurrences, each with `routeOccurrence`. */
  public var routeStops: [WireStopPresentation]? = nil
  public let highlights: [WireSemanticHighlight]
  public var callouts: [WireMapCallout]? = nil

  /** Every stop the map draws: the stop state, then the route's stops. */
  public var allStops: [WireStopPresentation] {
    guard let r = routeStops, !r.isEmpty else { return stops }
    return stops + r
  }

  /**
   * Whether a route is open: the map then draws the route's own stops and none of the city's. Following a bus sends the route without its
   * lines (the road ahead is drawn instead) but with its stops, so the lines alone do not say so: the city's stops came back during a
   * ride, and each stop of the route was named twice.
   */
  public var routeOpen: Bool { !routes.isEmpty || !(routeStops ?? []).isEmpty }
}

/**
 * A transaction's context (contract §19 C1): a part present replaces that part whole, a part left out is unchanged, an empty array clears
 * it. A part sent as null is refused (one way to clear).
 */
public struct WireContextReplace: Codable, Equatable {
  public var routes: [WireRouteGeometry]? = nil
  public var stops: [WireStopPresentation]? = nil
  public var routeStops: [WireStopPresentation]? = nil
  public var highlights: [WireSemanticHighlight]? = nil
  public var callouts: [WireMapCallout]? = nil

  enum CodingKeys: String, CodingKey { case routes, stops, routeStops, highlights, callouts }

  public init(
    routes: [WireRouteGeometry]? = nil, stops: [WireStopPresentation]? = nil, routeStops: [WireStopPresentation]? = nil,
    highlights: [WireSemanticHighlight]? = nil, callouts: [WireMapCallout]? = nil
  ) {
    self.routes = routes
    self.stops = stops
    self.routeStops = routeStops
    self.highlights = highlights
    self.callouts = callouts
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    for key in c.allKeys {
      if try c.decodeNil(forKey: key) {
        throw DecodingError.valueNotFound(
          Array<Any>.self, .init(codingPath: c.codingPath + [key], debugDescription: "a context part is null; clear it with []"))
      }
    }
    routes = try c.decodeIfPresent([WireRouteGeometry].self, forKey: .routes)
    stops = try c.decodeIfPresent([WireStopPresentation].self, forKey: .stops)
    routeStops = try c.decodeIfPresent([WireStopPresentation].self, forKey: .routeStops)
    highlights = try c.decodeIfPresent([WireSemanticHighlight].self, forKey: .highlights)
    callouts = try c.decodeIfPresent([WireMapCallout].self, forKey: .callouts)
  }

  /** The context a renderer holds after this replace is applied over `held`. */
  public func merged(over held: WireTransitContext) -> WireTransitContext {
    WireTransitContext(
      routes: routes ?? held.routes,
      stops: stops ?? held.stops,
      routeStops: routeStops ?? held.routeStops,
      highlights: highlights ?? held.highlights,
      callouts: callouts ?? held.callouts
    )
  }
}

public struct WirePathRef: Codable, Equatable, Hashable {
  public let generation: Int
  public let id: String

  public init(generation: Int, id: String) {
    self.generation = generation
    self.id = id
  }
}

public struct WireMotionPath: Codable, Equatable {
  public let ref: WirePathRef
  public let points: [[Double]]
  public let cumulativeMetres: [Double]
  /** The road shape the points are (MotionPath.shape). Sent without points to a renderer with the road shapes (contract §18). */
  public var shape: WireRoadShapeKey? = nil

  public init(ref: WirePathRef, points: [[Double]], cumulativeMetres: [Double], shape: WireRoadShapeKey? = nil) {
    self.ref = ref
    self.points = points
    self.cumulativeMetres = cumulativeMetres
    self.shape = shape
  }
}

/** A whole road shape: pattern key and geometry token (RoadShapeKey). */
public struct WireRoadShapeKey: Codable, Equatable, Hashable {
  public let key: String
  public let token: String

  public init(key: String, token: String) {
    self.key = key
    self.token = token
  }
}

public struct WireMotionKnot: Codable, Equatable {
  public let atEpochMs: Double
  public let distanceMetres: Double
  public let speedMetresPerSecond: Double
  public let breakBefore: Bool?

  public init(atEpochMs: Double, distanceMetres: Double, speedMetresPerSecond: Double, breakBefore: Bool? = nil) {
    self.atEpochMs = atEpochMs
    self.distanceMetres = distanceMetres
    self.speedMetresPerSecond = speedMetresPerSecond
    self.breakBefore = breakBefore
  }
}

public struct WirePointPosition: Codable, Equatable {
  public let coordinate: [Double]
  public let headingDeg: Double?

  public init(coordinate: [Double], headingDeg: Double? = nil) {
    self.coordinate = coordinate
    self.headingDeg = headingDeg
  }
}

public struct WireVehicleTrack: Codable, Equatable {
  public let id: String
  public let label: String
  public let role: WireTransitRole
  public let colorHex: String?
  public let chipText: String?
  public let passed: Bool?
  public let feedId: String?
  public let validUntilEpochMs: Double
  public let correction: String // "continuous" | "snap"
  public let pathRef: WirePathRef?
  public let knots: [WireMotionKnot]?
  public let offsetMetres: [Double]?
  public let pointPosition: WirePointPosition?
  /** `knots` in columns, as a client sends them to a renderer that reports `compactMotion` (NativeRendererClient). Used when `knots` is absent. */
  public var motion: WireCompactMotion? = nil
  /** Metres along its path where the route view's `nextBus` line starts: the road from the bus to there is drawn with the bus. */
  public var approachToMetres: Double? = nil
  /** When the bus last reported (device clock, epoch ms): a debug build shows its age beside the bus. */
  public var lastReportEpochMs: Double? = nil
  /** A bus that does not matter to what is open (the stop view: not heading for the open stop's selected side): faint, without its label. */
  public var muted: Bool? = nil
}

/**
 * Motion knots as columns: device-clock `at`, then per knot whole ms after `at`, metres and m/s, and the knot indices with `breakBefore`.
 * The same knots as `WireMotionKnot`s, without a key per value (a bus's 30 s of motion was about 2.7 KB as objects).
 */
public struct WireCompactMotion: Codable, Equatable {
  public let at: Double
  public let t: [Double]
  public let s: [Double]
  public let v: [Double]
  public let brk: [Int]?

  public init(at: Double, t: [Double], s: [Double], v: [Double], brk: [Int]? = nil) {
    self.at = at
    self.t = t
    self.s = s
    self.v = v
    self.brk = brk
  }

  /** The knots, or nil when the columns differ in length or a break index is out of range. */
  public var knots: [WireMotionKnot]? {
    guard t.count == s.count, t.count == v.count else { return nil }
    let breaks = Set(brk ?? [])
    guard breaks.allSatisfy({ $0 > 0 && $0 < t.count }) else { return nil }
    return t.indices.map { i in
      WireMotionKnot(atEpochMs: at + t[i], distanceMetres: s[i], speedMetresPerSecond: v[i], breakBefore: breaks.contains(i) ? true : nil)
    }
  }
}

public struct WireFleetState: Codable, Equatable {
  public let paths: [WireMotionPath]?
  public let tracks: [WireVehicleTrack]

  public init(paths: [WireMotionPath]? = nil, tracks: [WireVehicleTrack]) {
    self.paths = paths
    self.tracks = tracks
  }
}

public struct WireSignalPhaseWindow: Codable, Equatable {
  public let state: String // "red" | "amber" | "green"
  public let validUntilEpochMs: Double
  public var flashing: Bool? = nil
}

public struct WireSignalLampWindow: Codable, Equatable {
  public let on: Bool
  public let validUntilEpochMs: Double
}

public struct WireSignalArrowLamp: Codable, Equatable {
  public let move: String // "L" | "S" | "R"
  public let windows: [WireSignalLampWindow]
}

public struct WireSignalHead: Codable, Equatable {
  public let id: String
  public let coordinate: [Double]
  public let bearingDeg: Double
  public let phases: [WireSignalPhaseWindow]
  public let showCountdown: Bool?
  public var arrowLamps: [WireSignalArrowLamp]? = nil
  public var emphasisMove: String? = nil
  public var placement: String? = nil // "junction" | "kerbPost"
}

public struct WireSignalState: Codable, Equatable {
  public let heads: [WireSignalHead]
}

public struct WireLocationPresentation: Codable, Equatable {
  public let source: String // "device" | "estimatedJourney"
  public let visibility: String // "visible" | "hidden"
  public let coordinate: [Double]?
  public let accuracyMetres: Double?
  public let headingConeDeg: Double?
  public let showHeading: Bool?
}

public struct WireInteractionPolicy: Codable, Equatable {
  public let pan: Bool
  public let zoom: Bool
  public let rotate: Bool
  public let pitch: Bool
  public let doubleTapZoom: Bool
  public let anchorGesturesToCenter: Bool?
}

public struct WireRenderProfile: Codable, Equatable {
  public let power: String // "normal" | "low"
  public let visibility: String // "visible" | "obscured"
  public let detail: String // "adaptive" | "simplified"
  public let motion: String // "standard" | "reduced"
  /** Debug experiment: "near" or "all" bus roads are label obstacles; nil off. */
  public var labelsAvoidBusPaths: String? = nil
}

public struct WireDotRadiusPt: Codable, Equatable {
  public let minZoom: Double
  public let midZoom: Double
  public let closeZoom: Double
}

public struct WireVehicle3DMetres: Codable, Equatable {
  public let length: Double
  public let width: Double
  public let height: Double
}

public struct WireAppearanceTokens: Codable, Equatable {
  public let schemaVersion: Int
  public let approachColorHex: String
  public let selectedColorHex: String
  public let defaultVehicleColorHex: String
  public let dotRadiusPt: WireDotRadiusPt
  public let vehicle3dMetres: WireVehicle3DMetres
  public let closeUpZoomThreshold: Double
  public let minFleetZoom: Double
  public let badgeFontSizePt: Double
}

public struct WireRenderingPreferences: Codable, Equatable {
  public let schemaVersion: Int
  public let focusedFleetHz: Double
  public let contextFleetHz: Double
  public let lowPowerFleetHz: Double
  public let normalMaxFps: Int
  public let lowPowerMaxFps: Int
  public let maxCachedPaths: Int
}

public struct WireStyleConfig: Codable, Equatable {
  public let schemaVersion: Int
  public let configRevision: String
  public let appearance: WireAppearanceTokens
  public let preferences: WireRenderingPreferences
}

public struct WireFramingWatchTarget: Codable, Equatable {
  public let kind: String // "vehicle" | "point"
  public var id: String? = nil
  public var coordinate: [Double]? = nil
}

/** Report whether a target lies inside the framing band shrunk by `marginPt` (checkpoints and framingWatchChanged). */
public struct WireFramingWatch: Codable, Equatable {
  public let id: String
  public let target: WireFramingWatchTarget
  public let marginPt: Double
}

/** The YouBike station layer (contract §20): drawn from the renderer's own catalog while `visible`, `selectedId`'s station ringed and
 *  `label` (the page's text, already in the UI language) beside it. */
public struct WireBikeStationsState: Codable, Equatable {
  public let visible: Bool
  public var selectedId: String? = nil
  public var label: String? = nil
  /** A stop or route is open: plain, faint badges, no counts (the tapped station's ring and label still draw). */
  public var dim: Bool? = nil

  public init(visible: Bool, selectedId: String? = nil, label: String? = nil, dim: Bool? = nil) {
    self.visible = visible
    self.selectedId = selectedId
    self.label = label
    self.dim = dim
  }
}

/** Live counts on the bike badges (contract §20 `bikeCounts`): parallel arrays by station id; the renderer draws `n` (above 99 as
 *  "99+") in `tone` (0 normal, 1 empty, 2 out of service, 3 warn; anything else normal). Which number and when it is stale are the page's. */
public struct WireBikeCountsState: Codable, Equatable {
  public let ids: [String]
  public let n: [Int]
  public let tone: [Int]

  public init(ids: [String], n: [Int], tone: [Int]) {
    self.ids = ids
    self.n = n
    self.tone = tone
  }

  /** The pill's text for a count. */
  public static func text(_ n: Int) -> String { n > 99 ? "99+" : String(max(0, n)) }
  /** A tone the renderer draws (0...3), unknown ones as normal. */
  public static func tone(_ t: Int) -> Int { (0 ... 3).contains(t) ? t : 0 }
}

/** The MRT layer (contract §21): its style layers come in the base style the page compiles (ids `metro-…`, the faint set `metro-dim-…`,
 *  and `metro-base-…`, the base map's own subway drawing in Greater Taipei); the renderer only switches which set shows: none unless
 *  `visible`, the faint one when `dim`, and the base map's stand-ins only while neither shows. */
public struct WireMetroLayerState: Codable, Equatable {
  public let visible: Bool
  public var dim: Bool? = nil
  /** The open station: ringed, with its exits (the style's `metro-sel` source and `metro-sel-…` layers). */
  public var selected: WireMetroSelection? = nil

  public init(visible: Bool, dim: Bool? = nil, selected: WireMetroSelection? = nil) {
    self.visible = visible
    self.dim = dim
    self.selected = selected
  }

  /** Whether the style layer `id` (one of the MRT layer's) shows in this state. */
  public func shows(layer id: String) -> Bool {
    if id.hasPrefix("metro-base-") { return !visible }
    guard visible else { return false }
    if id.hasPrefix("metro-sel-") { return true } // empty unless a station is open
    return id.hasPrefix("metro-dim-") == (dim == true)
  }

  /** The free map's name layers and the station rank each draws (core/metro-style.ts): interchanges, termini, the rest. */
  public static let freeNameRanks = ["metro-name-xfer": 0, "metro-name-end": 1, "metro-name": 2]
}

/** The open MRT station (§21): the ring's point (`at`, [lon, lat]) and its exits. The renderer writes them as points into the style's
 *  `metro-sel` source (attributes `k` ring/exit, `label`, `near`); the page's style layers draw them. */
public struct WireMetroSelection: Codable, Equatable {
  public let at: [Double]
  /** The station's name, drawn beside the ring; absent: a page from before it. */
  public var name: String? = nil
  public let exits: [WireMetroExit]

  public init(at: [Double], name: String? = nil, exits: [WireMetroExit]) {
    self.at = at
    self.name = name
    self.exits = exits
  }
}

public struct WireMetroExit: Codable, Equatable {
  public let at: [Double]
  public let label: String
  public var near: Bool? = nil

  public init(at: [Double], label: String, near: Bool? = nil) {
    self.at = at
    self.label = label
    self.near = near
  }
}

public struct WireSceneSnapshot: Codable, Equatable {
  public let contextEpoch: Int
  public let viewport: WireViewport
  public let basemap: WireBasemapState
  public let context: WireTransitContext
  public let fleet: WireFleetState
  public let signals: WireSignalState
  public let location: WireLocationPresentation
  public let interaction: WireInteractionPolicy
  public let profile: WireRenderProfile
  public var watches: [WireFramingWatch]? = nil
  /** Absent: hidden (a page that never sends it, or an older one). */
  public var bikes: WireBikeStationsState? = nil
  public var bikeCounts: WireBikeCountsState? = nil
  /** Absent: the style's own visibility (the free map's set on, the faint one off). */
  public var metro: WireMetroLayerState? = nil

  public init(
    contextEpoch: Int,
    viewport: WireViewport,
    basemap: WireBasemapState,
    context: WireTransitContext,
    fleet: WireFleetState,
    signals: WireSignalState,
    location: WireLocationPresentation,
    interaction: WireInteractionPolicy,
    profile: WireRenderProfile,
    watches: [WireFramingWatch]? = nil,
    bikes: WireBikeStationsState? = nil,
    bikeCounts: WireBikeCountsState? = nil,
    metro: WireMetroLayerState? = nil
  ) {
    self.contextEpoch = contextEpoch
    self.viewport = viewport
    self.basemap = basemap
    self.context = context
    self.fleet = fleet
    self.signals = signals
    self.location = location
    self.interaction = interaction
    self.profile = profile
    self.watches = watches
    self.bikes = bikes
    self.bikeCounts = bikeCounts
    self.metro = metro
  }
}

public struct WireSceneReplace: Codable, Equatable {
  public let viewport: WireViewport?
  public let basemap: WireBasemapState?
  /** Only the context parts this transaction replaces (WireContextReplace). */
  public let context: WireContextReplace?
  public let fleet: WireFleetState?
  public let signals: WireSignalState?
  public let location: WireLocationPresentation?
  public let interaction: WireInteractionPolicy?
  public let profile: WireRenderProfile?
  public var watches: [WireFramingWatch]? = nil
  public var bikes: WireBikeStationsState? = nil
  public var bikeCounts: WireBikeCountsState? = nil
  public var metro: WireMetroLayerState? = nil
}

extension WireSceneReplace {
  /** The parts this transaction replaces (diagnostics). */
  public var partNames: [String] {
    var out: [String] = []
    if viewport != nil { out.append("viewport") }
    if basemap != nil { out.append("basemap") }
    if context != nil { out.append("context") }
    if fleet != nil { out.append("fleet") }
    if signals != nil { out.append("signals") }
    if location != nil { out.append("location") }
    if interaction != nil { out.append("interaction") }
    if profile != nil { out.append("profile") }
    if watches != nil { out.append("watches") }
    if bikes != nil { out.append("bikes") }
    if bikeCounts != nil { out.append("bikeCounts") }
    if metro != nil { out.append("metro") }
    return out
  }
}

public struct WireSceneTransaction: Codable, Equatable {
  public let generation: Int
  public let revision: Int
  public let contextEpoch: Int?
  public let replace: WireSceneReplace
}

public struct WireSceneReplay: Codable, Equatable {
  public let revision: Int
  public let snapshot: WireSceneSnapshot
}

public struct WireInitializeRequest: Codable, Equatable {
  public let protocolVersion: Int?
  public let generation: Int
  public let initialCamera: WireCameraAxes
  public let initialScene: WireSceneSnapshot
  public let styleConfig: WireStyleConfig?
  /** Compiled MapLibre base style JSON string (renderer-private). */
  public let baseStyleJSON: String?
}

public struct WireBridgeMessage: Codable, Equatable {
  public let protocolVersion: Int
  public let kind: String // "update" | "requestCamera" | "cancelCamera" | "basemapPaints"
  public let transaction: WireSceneTransaction?
  public let command: WireCameraCommand?
  public let cancelCommandId: String?
  public let generation: Int?
  /** `basemapPaints`: the map theme's colours for the style's own layers (src/renderers/native-theme-paints.ts). */
  public let paints: [WireLayerPaint]?
}

/**
 * One paint colour on one layer of the base style, as the page computes it from the map theme: `[layer id, style-spec property, red,
 * green, blue, alpha]`, components 0–1. The page owns the themes (core/theme.ts); the renderer only sets what it is sent.
 */
public struct WireLayerPaint: Codable, Equatable {
  public let layer: String
  public let prop: String
  public let rgba: [Double]

  public init(layer: String, prop: String, rgba: [Double]) {
    self.layer = layer
    self.prop = prop
    self.rgba = rgba
  }

  public init(from decoder: Decoder) throws {
    var c = try decoder.unkeyedContainer()
    layer = try c.decode(String.self)
    prop = try c.decode(String.self)
    var rgba: [Double] = []
    while !c.isAtEnd { rgba.append(try c.decode(Double.self)) }
    guard rgba.count == 4, rgba.allSatisfy({ $0.isFinite && $0 >= 0 && $0 <= 1 }) else {
      throw DecodingError.dataCorruptedError(in: c, debugDescription: "rgba must be four components in 0–1")
    }
    self.rgba = rgba
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.unkeyedContainer()
    try c.encode(layer)
    try c.encode(prop)
    for v in rgba { try c.encode(v) }
  }

  /** The MapLibre Darwin key path of a colour property the themes set; nil for any other property, which is ignored. */
  public var keyPath: String? {
    switch prop {
    case "background-color": "backgroundColor"
    case "fill-color": "fillColor"
    case "fill-extrusion-color": "fillExtrusionColor"
    case "line-color": "lineColor"
    default: nil
    }
  }
}

// MARK: - Outbound Renderer Events

public struct WireRendererStatus: Codable, Equatable {
  public let generation: Int
  public let phase: String // initializing | ready | suspended | recovering | failed | disposed
  public let basemap: String // loading | usable | unavailable

  public init(generation: Int, phase: String, basemap: String) {
    self.generation = generation
    self.phase = phase
    self.basemap = basemap
  }
}

public struct WireHitTarget: Codable, Equatable {
  public let kind: String // stop | routeStop | vehicle | signal | bikeStation | callout | map
  public let placeId: String?
  public let locationId: String?
  public let routeId: String?
  public let direction: Int?
  public let occurrence: Int?
  public let id: String?
  public let screenDistancePt: Double?
  public let coordinate: [Double]?

  public static func vehicle(id: String, distance: Double) -> WireHitTarget {
    WireHitTarget(kind: "vehicle", placeId: nil, locationId: nil, routeId: nil, direction: nil, occurrence: nil, id: id, screenDistancePt: distance, coordinate: nil)
  }

  public static func stop(placeId: String, locationId: String, distance: Double) -> WireHitTarget {
    WireHitTarget(kind: "stop", placeId: placeId, locationId: locationId, routeId: nil, direction: nil, occurrence: nil, id: nil, screenDistancePt: distance, coordinate: nil)
  }

  public static func routeStop(routeId: String, direction: Int, occurrence: Int, locationId: String, distance: Double) -> WireHitTarget {
    WireHitTarget(kind: "routeStop", placeId: nil, locationId: locationId, routeId: routeId, direction: direction, occurrence: occurrence, id: nil, screenDistancePt: distance, coordinate: nil)
  }

  public static func callout(id: String, distance: Double) -> WireHitTarget {
    WireHitTarget(kind: "callout", placeId: nil, locationId: nil, routeId: nil, direction: nil, occurrence: nil, id: id, screenDistancePt: distance, coordinate: nil)
  }

  public static func signal(id: String, distance: Double) -> WireHitTarget {
    WireHitTarget(kind: "signal", placeId: nil, locationId: nil, routeId: nil, direction: nil, occurrence: nil, id: id, screenDistancePt: distance, coordinate: nil)
  }

  public static func bikeStation(id: String, distance: Double) -> WireHitTarget {
    WireHitTarget(kind: "bikeStation", placeId: nil, locationId: nil, routeId: nil, direction: nil, occurrence: nil, id: id, screenDistancePt: distance, coordinate: nil)
  }

  public static func map(lon: Double, lat: Double) -> WireHitTarget {
    WireHitTarget(kind: "map", placeId: nil, locationId: nil, routeId: nil, direction: nil, occurrence: nil, id: nil, screenDistancePt: nil, coordinate: [lon, lat])
  }
}

public struct WireRendererEvent: Encodable, Equatable {
  public let kind: String
  public let generation: Int?
  public let revision: Int?
  public let sceneRevision: Int?
  public let contextEpoch: Int?
  public let commandId: String?
  public let outcome: WireCameraOutcome?
  public let gestureId: String?
  public let axes: [WireCameraAxis]?
  public let checkpoint: WireCameraCheckpoint?
  public let interactionId: String?
  public let coordinate: [Double]?
  public let candidates: [WireHitTarget]?
  public let status: WireRendererStatus?
  public let reason: String?
  public let missingPaths: [WirePathRef]?
  public let recoverable: Bool?
  public var watch: WireFramingWatchState? = nil
  /** `missingRouteShape`: the shape keys this renderer could not resolve. */
  public var missingRouteShapes: [String]? = nil

  /** The same event carrying a different checkpoint (the renderer adds framing data to every checkpoint it sends). */
  public func with(checkpoint next: WireCameraCheckpoint?) -> WireRendererEvent {
    WireRendererEvent(kind: kind, generation: generation, revision: revision, sceneRevision: sceneRevision, contextEpoch: contextEpoch, commandId: commandId, outcome: outcome, gestureId: gestureId, axes: axes, checkpoint: next, interactionId: interactionId, coordinate: coordinate, candidates: candidates, status: status, reason: reason, missingPaths: missingPaths, recoverable: recoverable, watch: watch, missingRouteShapes: missingRouteShapes)
  }

  public static func framingWatchChanged(generation: Int, contextEpoch: Int, watch: WireFramingWatchState) -> WireRendererEvent {
    WireRendererEvent(kind: "framingWatchChanged", generation: generation, revision: nil, sceneRevision: nil, contextEpoch: contextEpoch, commandId: nil, outcome: nil, gestureId: nil, axes: nil, checkpoint: nil, interactionId: nil, coordinate: nil, candidates: nil, status: nil, reason: nil, missingPaths: nil, recoverable: nil, watch: watch)
  }

  public static func status(_ s: WireRendererStatus) -> WireRendererEvent {
    WireRendererEvent(kind: "status", generation: nil, revision: nil, sceneRevision: nil, contextEpoch: nil, commandId: nil, outcome: nil, gestureId: nil, axes: nil, checkpoint: nil, interactionId: nil, coordinate: nil, candidates: nil, status: s, reason: nil, missingPaths: nil, recoverable: nil)
  }

  public static func sceneApplied(generation: Int, revision: Int) -> WireRendererEvent {
    WireRendererEvent(kind: "sceneApplied", generation: generation, revision: revision, sceneRevision: nil, contextEpoch: nil, commandId: nil, outcome: nil, gestureId: nil, axes: nil, checkpoint: nil, interactionId: nil, coordinate: nil, candidates: nil, status: nil, reason: nil, missingPaths: nil, recoverable: nil)
  }

  /** Route lines whose shape reference this renderer cannot resolve: the page sends them again with their points (contract §17). */
  public static func missingRouteShapes(generation: Int, revision: Int, keys: [String]) -> WireRendererEvent {
    var ev = sceneRejected(generation: generation, revision: revision, reason: "missingRouteShape", recoverable: true)
    ev.missingRouteShapes = keys
    return ev
  }

  public static func sceneRejected(generation: Int, revision: Int, reason: String, missingPaths: [WirePathRef]? = nil, recoverable: Bool) -> WireRendererEvent {
    WireRendererEvent(kind: "sceneRejected", generation: generation, revision: revision, sceneRevision: nil, contextEpoch: nil, commandId: nil, outcome: nil, gestureId: nil, axes: nil, checkpoint: nil, interactionId: nil, coordinate: nil, candidates: nil, status: nil, reason: reason, missingPaths: missingPaths, recoverable: recoverable)
  }

  public static func cameraCommandEnded(generation: Int, contextEpoch: Int, commandId: String, outcome: WireCameraOutcome, checkpoint: WireCameraCheckpoint?) -> WireRendererEvent {
    WireRendererEvent(kind: "cameraCommandEnded", generation: generation, revision: nil, sceneRevision: nil, contextEpoch: contextEpoch, commandId: commandId, outcome: outcome, gestureId: nil, axes: nil, checkpoint: checkpoint, interactionId: nil, coordinate: nil, candidates: nil, status: nil, reason: nil, missingPaths: nil, recoverable: nil)
  }

  public static func cameraGesture(kind: String, generation: Int, contextEpoch: Int, gestureId: String, axes: [WireCameraAxis], checkpoint: WireCameraCheckpoint) -> WireRendererEvent {
    WireRendererEvent(kind: kind, generation: generation, revision: nil, sceneRevision: nil, contextEpoch: contextEpoch, commandId: nil, outcome: nil, gestureId: gestureId, axes: axes, checkpoint: checkpoint, interactionId: nil, coordinate: nil, candidates: nil, status: nil, reason: nil, missingPaths: nil, recoverable: nil)
  }

  public static func tap(interactionId: String, generation: Int, sceneRevision: Int, contextEpoch: Int, coordinate: [Double], candidates: [WireHitTarget]) -> WireRendererEvent {
    WireRendererEvent(kind: "tap", generation: generation, revision: nil, sceneRevision: sceneRevision, contextEpoch: contextEpoch, commandId: nil, outcome: nil, gestureId: nil, axes: nil, checkpoint: nil, interactionId: interactionId, coordinate: coordinate, candidates: candidates, status: nil, reason: nil, missingPaths: nil, recoverable: nil)
  }
}

public struct WireDiagnosticsSnapshot: Codable, Equatable {
  public let generation: Int
  public let presentedRevision: Int
  public let basemapFrames: Int
  public let overlayFrames: Int
  public let overlayMotionTicks: Int
  public let overlayVehiclesVisible: Int
  public let overlayVehiclesTotal: Int
  public let bridgeMessagesIn: Int
  public let bridgeMessagesOut: Int
  public let effectivePreferences: WireRenderingPreferences
  public let thermalState: String
  public let lowPowerMode: Bool
  public let pinnedPathCount: Int
  public let cachedPathCount: Int
  /** Writes per map source since the last reset (SourceWrites), as Android reports them. */
  public var transitSourceWrites: [String: Int]? = nil
  /** Features in each map source's last write. */
  public var transitSourceFeatures: [String: Int]? = nil

  public init(
    generation: Int,
    presentedRevision: Int,
    basemapFrames: Int,
    overlayFrames: Int,
    overlayMotionTicks: Int,
    overlayVehiclesVisible: Int,
    overlayVehiclesTotal: Int,
    bridgeMessagesIn: Int,
    bridgeMessagesOut: Int,
    effectivePreferences: WireRenderingPreferences,
    thermalState: String,
    lowPowerMode: Bool,
    pinnedPathCount: Int,
    cachedPathCount: Int,
    transitSourceWrites: [String: Int]? = nil,
    transitSourceFeatures: [String: Int]? = nil
  ) {
    self.generation = generation
    self.presentedRevision = presentedRevision
    self.basemapFrames = basemapFrames
    self.overlayFrames = overlayFrames
    self.overlayMotionTicks = overlayMotionTicks
    self.overlayVehiclesVisible = overlayVehiclesVisible
    self.overlayVehiclesTotal = overlayVehiclesTotal
    self.bridgeMessagesIn = bridgeMessagesIn
    self.bridgeMessagesOut = bridgeMessagesOut
    self.effectivePreferences = effectivePreferences
    self.thermalState = thermalState
    self.lowPowerMode = lowPowerMode
    self.pinnedPathCount = pinnedPathCount
    self.cachedPathCount = cachedPathCount
    self.transitSourceWrites = transitSourceWrites
    self.transitSourceFeatures = transitSourceFeatures
  }
}

// MARK: - Shared Scene Validation (mirrors src/renderer-api/scene-validation.ts)

public enum SceneValidation {
  public static func validLonLat(_ p: [Double]?) -> Bool {
    guard let p, p.count == 2, p[0].isFinite, p[1].isFinite else { return false }
    return p[0] >= -180 && p[0] <= 180 && p[1] >= -90 && p[1] <= 90
  }

  public static func validCallout(_ c: WireMapCallout) -> Bool {
    guard !c.id.isEmpty, !c.text.isEmpty, validLonLat(c.anchor), c.priority.isFinite else { return false }
    if let ci = c.colorIndex, !(0...4).contains(ci) { return false }
    return true
  }

  private static func ascending(_ times: [Double]) -> Bool {
    for (i, t) in times.enumerated() {
      if !t.isFinite { return false }
      if i > 0 && t < times[i - 1] { return false }
    }
    return true
  }

  public static func validSignalHead(_ h: WireSignalHead) -> Bool {
    guard !h.id.isEmpty, validLonLat(h.coordinate), h.bearingDeg.isFinite, ascending(h.phases.map(\.validUntilEpochMs)) else { return false }
    var seen = Set<String>()
    for lamp in h.arrowLamps ?? [] {
      guard ["L", "S", "R"].contains(lamp.move), !seen.contains(lamp.move), ascending(lamp.windows.map(\.validUntilEpochMs)) else { return false }
      seen.insert(lamp.move)
    }
    if let em = h.emphasisMove, !["L", "S", "R"].contains(em) { return false }
    return true
  }

  public static func validWatch(_ w: WireFramingWatch) -> Bool {
    guard !w.id.isEmpty, w.marginPt.isFinite, w.marginPt >= 0 else { return false }
    return w.target.kind == "vehicle" ? !(w.target.id ?? "").isEmpty : validLonLat(w.target.coordinate)
  }

  /** Malformed non-fleet parts reject the whole transaction with invalidPayload (fleet dependencies are validated separately). */
  public static func invalidParts(_ r: WireSceneReplace) -> Bool {
    if let vp = r.viewport, vp.widthPt < 0 || vp.heightPt < 0 { return true }
    if let cs = r.context?.callouts {
      var ids = Set<String>()
      for c in cs {
        if !validCallout(c) || ids.contains(c.id) { return true }
        ids.insert(c.id)
      }
    }
    if let heads = r.signals?.heads, !heads.allSatisfy(validSignalHead) { return true }
    if let b = r.bikes, let sel = b.selectedId, sel.isEmpty { return true }
    if let b = r.bikes, b.label != nil, b.selectedId == nil { return true }
    if let c = r.bikeCounts {
      if c.n.count != c.ids.count || c.tone.count != c.ids.count { return true }
      if c.ids.contains(where: \.isEmpty) || c.n.contains(where: { $0 < 0 || $0 > 999 }) { return true }
    }
    if let ws = r.watches {
      var ids = Set<String>()
      for w in ws {
        if !validWatch(w) || ids.contains(w.id) { return true }
        ids.insert(w.id)
      }
    }
    return false
  }

  /** Whether a point (pt from the map's top-left) is inside the framing band shrunk by a margin clamped to a quarter of the band. */
  public static func insideBand(x: Double, y: Double, width: Double, height: Double, insets: WireInsets, marginPt: Double) -> Bool {
    let bandW = width - insets.left - insets.right
    let bandH = height - insets.top - insets.bottom
    let mx = min(marginPt, bandW / 4)
    let my = min(marginPt, bandH / 4)
    return x >= insets.left + mx && x <= width - insets.right - mx && y >= insets.top + my && y <= height - insets.bottom - my
  }
}

