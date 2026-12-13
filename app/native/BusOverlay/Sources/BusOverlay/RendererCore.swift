// Pure cross-platform Swift core for TPBusRenderer (tested on macOS via `swift test`, no UIKit/MapLibre dependency):
// - Generation-scoped FleetStore (immutable path IDs, bounded LRU with active-path pinning, off-route tracks,
//   per-track expiry, monotonic clock anchoring, Hermite + BusSmoother evaluation)
// - Atomic StyleConfigStore (validation, safety-limit clamping, LKG persistence)
// - CameraCommandMachine (lifecycle, idempotency, gesture interruption ordering, context fencing)
// - SignalClock (binary local phase & 1-Hz countdown stepping)
// - HitCandidateSorter (deterministic semantic hit priority ordering)
import Foundation

// MARK: - Monotonic Anchored Clock

public final class AnchoredClock {
  private let monotonicMs: () -> Double
  private var epochAnchorMs: Double
  private var monoAnchorMs: Double

  public init(wallEpochMs: Double = Date().timeIntervalSince1970 * 1000, monotonicMs: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime * 1000 }) {
    self.monotonicMs = monotonicMs
    self.epochAnchorMs = wallEpochMs
    self.monoAnchorMs = monotonicMs()
  }

  public func nowEpochMs() -> Double {
    epochAnchorMs + (monotonicMs() - monoAnchorMs)
  }

  public func reanchor(wallEpochMs: Double = Date().timeIntervalSince1970 * 1000) {
    epochAnchorMs = wallEpochMs
    monoAnchorMs = monotonicMs()
  }
}

// MARK: - StyleConfig Validation, Clamping & LKG

public struct StyleConfigSafetyLimits {
  public let focusedFleetHz: ClosedRange<Double> = 4 ... 30
  public let contextFleetHz: ClosedRange<Double> = 1 ... 20
  public let lowPowerFleetHz: ClosedRange<Double> = 1 ... 10
  public let normalMaxFps: ClosedRange<Int> = 20 ... 60
  public let lowPowerMaxFps: ClosedRange<Int> = 10 ... 30
  public let maxCachedPaths: ClosedRange<Int> = 32 ... 512

  public init() {}
}

public enum StyleConfigDefaults {
  public static let appearance = WireAppearanceTokens(
    schemaVersion: 1,
    approachColorHex: "#ad480f",
    selectedColorHex: "#c7703a",
    defaultVehicleColorHex: "#26598f",
    dotRadiusPt: WireDotRadiusPt(minZoom: 2.5, midZoom: 5, closeZoom: 7.5),
    vehicle3dMetres: WireVehicle3DMetres(length: 11.2, width: 2.5, height: 3.3),
    closeUpZoomThreshold: 15.8,
    minFleetZoom: 12,
    badgeFontSizePt: 11
  )

  public static let preferences = WireRenderingPreferences(
    schemaVersion: 1,
    focusedFleetHz: 20,
    contextFleetHz: 12,
    lowPowerFleetHz: 8,
    normalMaxFps: 60,
    lowPowerMaxFps: 30,
    maxCachedPaths: 160
  )

  public static let bundled = WireStyleConfig(
    schemaVersion: 1,
    configRevision: "bundled-v1",
    appearance: appearance,
    preferences: preferences
  )
}

public protocol StyleConfigStorage: AnyObject {
  func loadConfigData() -> Data?
  func saveConfigData(_ data: Data)
}

public final class UserDefaultsStyleConfigStorage: StyleConfigStorage {
  private let key = "tpbus.renderer.lkgStyleConfig.v1"
  private let defaults: UserDefaults

  public init(defaults: UserDefaults = .standard) { self.defaults = defaults }
  public func loadConfigData() -> Data? { defaults.data(forKey: key) }
  public func saveConfigData(_ data: Data) { defaults.set(data, forKey: key) }
}

public final class StyleConfigManager {
  public private(set) var active: WireStyleConfig
  private let limits: StyleConfigSafetyLimits
  private let storage: StyleConfigStorage?

  public init(storage: StyleConfigStorage? = nil, limits: StyleConfigSafetyLimits = StyleConfigSafetyLimits(), bundled: WireStyleConfig = StyleConfigDefaults.bundled) {
    self.storage = storage
    self.limits = limits
    if let data = storage?.loadConfigData(),
       let decoded = try? JSONDecoder().decode(WireStyleConfig.self, from: data),
       case let .success((validated, _)) = Self.validate(decoded, limits: limits)
    {
      self.active = validated
    } else {
      self.active = bundled
    }
  }

  public static func isValidHex(_ s: String) -> Bool {
    guard s.count == 7, s.first == "#" else { return false }
    return s.dropFirst().allSatisfy { $0.isHexDigit }
  }

  public static func validate(_ c: WireStyleConfig, limits: StyleConfigSafetyLimits = StyleConfigSafetyLimits()) -> Result<(WireStyleConfig, Bool), Error> {
    enum Err: Error { case invalid(String) }
    guard c.schemaVersion == 1, !c.configRevision.trimmingCharacters(in: .whitespaces).isEmpty else {
      return .failure(Err.invalid("bad schemaVersion or configRevision"))
    }
    let a = c.appearance
    guard a.schemaVersion == 1, isValidHex(a.approachColorHex), isValidHex(a.selectedColorHex), isValidHex(a.defaultVehicleColorHex),
          a.dotRadiusPt.minZoom > 0, a.dotRadiusPt.midZoom > 0, a.dotRadiusPt.closeZoom > 0,
          a.vehicle3dMetres.length > 0, a.vehicle3dMetres.width > 0, a.vehicle3dMetres.height > 0,
          a.closeUpZoomThreshold > 0, a.minFleetZoom > 0, a.badgeFontSizePt > 0
    else { return .failure(Err.invalid("bad appearance")) }

    let p = c.preferences
    guard p.schemaVersion == 1, p.focusedFleetHz > 0, p.contextFleetHz > 0, p.lowPowerFleetHz > 0,
          p.normalMaxFps > 0, p.lowPowerMaxFps > 0, p.maxCachedPaths > 0
    else { return .failure(Err.invalid("bad preferences")) }

    func clampD(_ v: Double, _ r: ClosedRange<Double>) -> (Double, Bool) {
      if v < r.lowerBound { return (r.lowerBound, true) }
      if v > r.upperBound { return (r.upperBound, true) }
      return (v, false)
    }
    func clampI(_ v: Int, _ r: ClosedRange<Int>) -> (Int, Bool) {
      if v < r.lowerBound { return (r.lowerBound, true) }
      if v > r.upperBound { return (r.upperBound, true) }
      return (v, false)
    }

    let (fHz, c1) = clampD(p.focusedFleetHz, limits.focusedFleetHz)
    let (ctxHz, c2) = clampD(p.contextFleetHz, limits.contextFleetHz)
    let (lpHz, c3) = clampD(p.lowPowerFleetHz, limits.lowPowerFleetHz)
    let (nFps, c4) = clampI(p.normalMaxFps, limits.normalMaxFps)
    let (lpFps, c5) = clampI(p.lowPowerMaxFps, limits.lowPowerMaxFps)
    let (maxP, c6) = clampI(p.maxCachedPaths, limits.maxCachedPaths)
    let clamped = c1 || c2 || c3 || c4 || c5 || c6

    let clean = WireStyleConfig(
      schemaVersion: 1,
      configRevision: c.configRevision.trimmingCharacters(in: .whitespaces),
      appearance: a,
      preferences: WireRenderingPreferences(
        schemaVersion: 1,
        focusedFleetHz: fHz,
        contextFleetHz: ctxHz,
        lowPowerFleetHz: lpHz,
        normalMaxFps: nFps,
        lowPowerMaxFps: lpFps,
        maxCachedPaths: maxP
      )
    )
    return .success((clean, clamped))
  }

  @discardableResult
  public func activate(_ candidate: WireStyleConfig) -> (accepted: Bool, clamped: Bool, effective: WireStyleConfig) {
    switch Self.validate(candidate, limits: limits) {
    case .failure:
      return (false, false, active)
    case let .success((validated, clamped)):
      active = validated
      if let data = try? JSONEncoder().encode(validated) { storage?.saveConfigData(data) }
      return (true, clamped, active)
    }
  }
}

// MARK: - Generation-Scoped FleetStore

public enum FleetCommitResult: Equatable {
  case applied
  case rejectedInvalidPayload
  case rejectedMissingPaths([WirePathRef])
}

public struct EvaluatedVehicle: Equatable {
  public let id: String
  public let label: String
  public let role: WireTransitRole
  public let colorRGB: UInt32
  public let chipText: String?
  public let passed: Bool
  public let lon: Double
  public let lat: Double
  public let headingDeg: Double
  public let fade: Double
  public let isOffRoute: Bool
  /**
   * The road from the bus to its track's `approachToMetres` (`[lon, lat]`, the bus first): the moving end of the route view's next-bus
   * line, whose rest the map draws. Nil when the track has none or the bus is already past it.
   */
  public var approachLink: [[Double]]? = nil
  /** When the bus last reported (device clock, epoch ms), if the track says. */
  public var lastReportEpochMs: Double? = nil
  /** The track's `muted`: drawn faint and without its route label. */
  public var muted = false
}

public final class FleetStore {
  public let generation: Int
  public var maxCachedPaths: Int
  private var paths: [String: (wire: WireMotionPath, parsed: BusPath)] = [:]
  private var pathLRU: [String] = []
  private var tracks: [String: ActiveTrack] = [:]
  private var order: [String] = []
  private var lastStepEpochMs: Double?

  private final class ActiveTrack {
    var wire: WireVehicleTrack
    var pathId: String?
    var parsedTrack: BusTrack?
    var smoother = BusSmoother()
    var leaving = false
    var lon = 0.0
    var lat = 0.0
    var headingDeg = 0.0
    var placed = false
    var approachLink: [[Double]]?
    /** Metres along its path at the last step (displayed, smoothed). */
    var s = 0.0

    init(wire: WireVehicleTrack, pathId: String?, parsedTrack: BusTrack?) {
      self.wire = wire
      self.pathId = pathId
      self.parsedTrack = parsedTrack
    }
  }

  public init(generation: Int, maxCachedPaths: Int = 160) {
    self.generation = generation
    self.maxCachedPaths = max(1, maxCachedPaths)
  }

  public var cachedPathCount: Int { paths.count }
  public var cachedPathIds: [String] { Array(paths.keys) }
  public var totalTrackCount: Int { tracks.count }

  public var pinnedPathIds: Set<String> {
    var set = Set<String>()
    for t in tracks.values where !t.leaving {
      if let pid = t.pathId { set.insert(pid) }
    }
    return set
  }

  public func reanchorClock() {
    lastStepEpochMs = nil
    for t in tracks.values { t.smoother.reanchor() }
  }

  /** Atomic validation & commit. Retains prior state on any error or missingPath. */
  public func commit(_ fleet: WireFleetState) -> FleetCommitResult {
    var stagedPaths = paths
    var newPathIds: [String] = []

    // 1. Validate & stage incoming paths (immutable within generation)
    for mp in fleet.paths ?? [] {
      guard mp.ref.generation == generation, !mp.ref.id.isEmpty,
            mp.points.count >= 2, mp.points.count == mp.cumulativeMetres.count
      else { return .rejectedInvalidPayload }
      var lon: [Double] = [], lat: [Double] = []
      lon.reserveCapacity(mp.points.count)
      lat.reserveCapacity(mp.points.count)
      for i in 0 ..< mp.points.count {
        let pt = mp.points[i]
        let cm = mp.cumulativeMetres[i]
        guard pt.count == 2, pt[0].isFinite, pt[1].isFinite, abs(pt[0]) <= 180, abs(pt[1]) <= 90,
              cm.isFinite, cm >= 0, (i == 0 || cm >= mp.cumulativeMetres[i - 1])
        else { return .rejectedInvalidPayload }
        lon.append(pt[0])
        lat.append(pt[1])
      }
      if let existing = stagedPaths[mp.ref.id] {
        // The same road shape, built here or sent with its (rounded) points: the same path (contract §18).
        if let shape = mp.shape, shape == existing.wire.shape { continue }
        if existing.wire.points != mp.points || existing.wire.cumulativeMetres != mp.cumulativeMetres {
          return .rejectedInvalidPayload
        }
        continue
      }
      guard let parsed = try? BusPath(BusPathWire(id: mp.ref.id, lon: lon, lat: lat, cum: mp.cumulativeMetres)) else {
        return .rejectedInvalidPayload
      }
      stagedPaths[mp.ref.id] = (mp, parsed)
      newPathIds.append(mp.ref.id)
    }

    // 2. Validate every track and check path dependencies atomically
    var missingSet = Set<WirePathRef>()
    var missingOrdered: [WirePathRef] = []
    var parsedTracks: [String: (WireVehicleTrack, String?, BusTrack?)] = [:]

    for tr in fleet.tracks {
      guard !tr.id.isEmpty, tr.validUntilEpochMs.isFinite else { return .rejectedInvalidPayload }
      if let ref = tr.pathRef {
        guard let knots = tr.knots ?? tr.motion?.knots, !knots.isEmpty else { return .rejectedInvalidPayload }
        var tArr: [Double] = [], sArr: [Double] = [], vArr: [Double] = [], brk: [Int] = []
        let baseAt = knots[0].atEpochMs
        guard baseAt.isFinite else { return .rejectedInvalidPayload }
        for (idx, k) in knots.enumerated() {
          guard k.atEpochMs.isFinite, k.distanceMetres.isFinite, k.speedMetresPerSecond.isFinite else { return .rejectedInvalidPayload }
          if idx > 0 && k.atEpochMs < knots[idx - 1].atEpochMs { return .rejectedInvalidPayload }
          tArr.append(k.atEpochMs - baseAt)
          sArr.append(k.distanceMetres)
          vArr.append(k.speedMetresPerSecond)
          if k.breakBefore == true { brk.append(idx) }
        }
        if ref.generation != generation || stagedPaths[ref.id] == nil {
          if missingSet.insert(ref).inserted { missingOrdered.append(ref) }
          continue
        }
        guard let bt = try? BusTrack(at: baseAt, t: tArr, s: sArr, v: vArr, brk: brk) else { return .rejectedInvalidPayload }
        parsedTracks[tr.id] = (tr, ref.id, bt)
      } else if let ptPos = tr.pointPosition {
        guard ptPos.coordinate.count == 2, ptPos.coordinate[0].isFinite, ptPos.coordinate[1].isFinite,
              abs(ptPos.coordinate[0]) <= 180, abs(ptPos.coordinate[1]) <= 90
        else { return .rejectedInvalidPayload }
        parsedTracks[tr.id] = (tr, nil, nil)
      } else {
        return .rejectedInvalidPayload
      }
    }

    if !missingOrdered.isEmpty {
      return .rejectedMissingPaths(missingOrdered)
    }

    // 3. Commit staged paths + tracks
    paths = stagedPaths
    for id in newPathIds { pathLRU.append(id) }

    var seen = Set<String>()
    var activePinned = Set<String>()
    for (id, (wire, pid, bt)) in parsedTracks {
      seen.insert(id)
      if let pid { activePinned.insert(pid) }
      if let existing = tracks[id] {
        if existing.pathId != pid || wire.correction == "snap" {
          existing.smoother.reanchor()
        }
        existing.wire = wire
        existing.pathId = pid
        existing.parsedTrack = bt
        existing.smoother.newTrack()
        existing.leaving = false
      } else {
        tracks[id] = ActiveTrack(wire: wire, pathId: pid, parsedTrack: bt)
      }
    }
    for (id, tr) in tracks where !seen.contains(id) {
      tr.leaving = true
    }
    order = tracks.keys.sorted()

    // Touch pinned paths in LRU and evict oldest unpinned paths above capacity
    for pid in activePinned {
      if let idx = pathLRU.firstIndex(of: pid) {
        pathLRU.remove(at: idx)
        pathLRU.append(pid)
      }
    }
    var scan = 0
    while paths.count > maxCachedPaths && scan < pathLRU.count {
      let candidate = pathLRU[scan]
      if activePinned.contains(candidate) {
        scan += 1
        continue
      }
      pathLRU.remove(at: scan)
      paths.removeValue(forKey: candidate)
    }

    return .applied
  }

  /**
   * The road each placed, on-path bus of `roles` is about to drive: its path from `behindM` metres behind where it was drawn at the last
   * step to `aheadM` ahead, as `[lon, lat]` points (the two cut points and the path's vertices between). Buses leaving, off their path
   * or not yet placed have none. `s` is where the bus is along that path, so a caller can tell how far it moved since.
   */
  public func stretchesAhead(roles: Set<WireTransitRole>, behindM: Double, aheadM: Double) -> [(id: String, s: Double, points: [[Double]])] {
    var out: [(id: String, s: Double, points: [[Double]])] = []
    for id in order {
      guard let tr = tracks[id], tr.placed, !tr.leaving, roles.contains(tr.wire.role), let pid = tr.pathId, let path = paths[pid]?.parsed,
            let pts = Self.stretch(path, from: tr.s - behindM, to: tr.s + aheadM) else { continue }
      out.append((id, tr.s, pts))
    }
    return out
  }

  /** `path` from `from` to `to` metres as `[lon, lat]` points (both cut points and the vertices between), or nil when `to` is not ahead. */
  static func stretch(_ path: BusPath, from: Double, to: Double) -> [[Double]]? {
    guard let end = path.cum.last else { return nil }
    let s0 = Swift.max(0, from), s1 = Swift.min(end, to)
    guard s1 > s0 + 0.5 else { return nil }
    let a = path.point(at: s0), b = path.point(at: s1)
    var pts: [[Double]] = [[a.lon, a.lat]]
    var lo = 0, hi = path.cum.count // the first vertex past s0 (cum is non-decreasing)
    while lo < hi {
      let mid = (lo + hi) / 2
      if path.cum[mid] <= s0 { lo = mid + 1 } else { hi = mid }
    }
    var i = lo
    while i < path.cum.count, path.cum[i] < s1 {
      pts.append([path.lon[i], path.lat[i]])
      i += 1
    }
    pts.append([b.lon, b.lat])
    return pts
  }

  /** Step motion and return all currently valid, non-expired vehicles at `nowEpochMs`. */
  public func step(nowEpochMs: Double, defaultColorHex: String = "#26598f") -> [EvaluatedVehicle] {
    var dt = lastStepEpochMs.map { nowEpochMs - $0 } ?? 0
    if dt > BusSmoothing.gapMs || dt < 0 {
      for t in tracks.values { t.smoother.reanchor() }
      dt = 0
    }
    lastStepEpochMs = nowEpochMs

    var gone: [String] = []
    var out: [EvaluatedVehicle] = []
    let fallbackRGB = BusStyle.rgb(defaultColorHex)

    for id in order {
      guard let tr = tracks[id] else { continue }
      // Contract §7: enforce per-track validUntilEpochMs locally even if bridge stalls.
      if tr.wire.validUntilEpochMs <= nowEpochMs {
        gone.append(id)
        continue
      }
      if tr.leaving {
        if !tr.smoother.leave(dtMs: dt) {
          gone.append(id)
          continue
        }
      } else if let pid = tr.pathId, let path = paths[pid]?.parsed, let bt = tr.parsedTrack {
        let p = bt.at(nowEpochMs)
        let s = tr.smoother.step(s: p.s, v: p.v, epoch: p.epoch, dtMs: dt)
        tr.s = s
        tr.approachLink = tr.wire.approachToMetres.flatMap { Self.stretch(path, from: s, to: $0) }
        var pt = path.point(at: s)
        if let off = tr.wire.offsetMetres, off.count == 2 {
          (pt.lon, pt.lat) = offsetCoordinate(lon: pt.lon, lat: pt.lat, east: off[0], north: off[1])
        }
        tr.lon = pt.lon
        tr.lat = pt.lat
        tr.headingDeg = pt.heading
        tr.placed = true
      } else if let ptPos = tr.wire.pointPosition {
        tr.approachLink = nil
        _ = tr.smoother.step(s: 0, v: 0, epoch: 0, dtMs: dt)
        tr.lon = ptPos.coordinate[0]
        tr.lat = ptPos.coordinate[1]
        tr.headingDeg = ptPos.headingDeg ?? 0
        tr.placed = true
      }

      guard tr.placed else { continue }
      let rgb = tr.wire.colorHex.map { BusStyle.rgb($0) } ?? fallbackRGB
      out.append(EvaluatedVehicle(
        id: id,
        label: tr.wire.label,
        role: tr.wire.role,
        colorRGB: rgb,
        chipText: tr.wire.chipText,
        passed: tr.wire.passed ?? false,
        lon: tr.lon,
        lat: tr.lat,
        headingDeg: tr.headingDeg,
        fade: Swift.min(1, Swift.max(0, tr.smoother.fade)),
        isOffRoute: tr.pathId == nil,
        approachLink: tr.leaving ? nil : tr.approachLink,
        lastReportEpochMs: tr.wire.lastReportEpochMs,
        muted: tr.wire.muted ?? false
      ))
    }

    if !gone.isEmpty {
      for id in gone { tracks.removeValue(forKey: id) }
      order = tracks.keys.sorted()
    }
    return out
  }
}

// MARK: - Signal Clock

public struct ActiveSignalCountdown: Equatable {
  public let id: String
  public let lon: Double
  public let lat: Double
  public let bearingDeg: Double
  public let state: String // "red" | "amber" | "green"
  public let remainingSeconds: Int
  public let showCountdown: Bool
  public var flashing: Bool = false
  /** Arrow lamps in head order with their state now (an expired lamp timeline reads dark). */
  public var lamps: [(move: String, on: Bool)] = []
  public var emphasisMove: String? = nil
  public var kerbPost: Bool = false

  public static func == (a: ActiveSignalCountdown, b: ActiveSignalCountdown) -> Bool {
    a.id == b.id && a.lon == b.lon && a.lat == b.lat && a.bearingDeg == b.bearingDeg && a.state == b.state
      && a.remainingSeconds == b.remainingSeconds && a.showCountdown == b.showCountdown && a.flashing == b.flashing
      && a.lamps.map(\.move) == b.lamps.map(\.move) && a.lamps.map(\.on) == b.lamps.map(\.on)
      && a.emphasisMove == b.emphasisMove && a.kerbPost == b.kerbPost
  }

  /** A stable key for the head's look (balls, flashing, lamps, emphasis, post): one rendered image per key. */
  public var lookKey: String {
    let lampCode = ["L", "S", "R"].map { m in lamps.first(where: { $0.move == m }).map { $0.on ? "A" : "o" } ?? "-" }.joined()
    let ball = flashing ? (state == "red" ? "F" : "f") : (state == "red" ? "r" : state == "amber" ? "y" : "g")
    return "head-\(lampCode)-\(ball)\(emphasisMove.map { "-m\($0)" } ?? "")\(kerbPost ? "-k" : "")"
  }
}

public enum SignalClock {
  public static func evaluate(_ heads: [WireSignalHead], at nowEpochMs: Double) -> [ActiveSignalCountdown] {
    var out: [ActiveSignalCountdown] = []
    out.reserveCapacity(heads.count)
    for h in heads {
      guard h.coordinate.count == 2,
            let win = h.phases.first(where: { $0.validUntilEpochMs > nowEpochMs })
      else { continue }
      let rem = max(1, Int(ceil((win.validUntilEpochMs - nowEpochMs) / 1000.0)))
      var active = ActiveSignalCountdown(
        id: h.id,
        lon: h.coordinate[0],
        lat: h.coordinate[1],
        bearingDeg: h.bearingDeg,
        state: win.state,
        remainingSeconds: rem,
        showCountdown: h.showCountdown ?? false
      )
      active.flashing = win.flashing ?? false
      active.lamps = (h.arrowLamps ?? []).map { lamp in
        (move: lamp.move, on: lamp.windows.first(where: { $0.validUntilEpochMs > nowEpochMs })?.on ?? false)
      }
      active.emphasisMove = h.emphasisMove
      active.kerbPost = h.placement == "kerbPost"
      out.append(active)
    }
    return out
  }

  /** The earliest window end (ball or arrow lamp) after `nowEpochMs`, when a head next changes how it looks; nil when none is pending. */
  public static func nextChange(_ heads: [WireSignalHead], after nowEpochMs: Double) -> Double? {
    var next: Double?
    func consider(_ t: Double) {
      if t > nowEpochMs, t < (next ?? .infinity) { next = t }
    }
    for h in heads {
      h.phases.first(where: { $0.validUntilEpochMs > nowEpochMs }).map { consider($0.validUntilEpochMs) }
      for lamp in h.arrowLamps ?? [] {
        lamp.windows.first(where: { $0.validUntilEpochMs > nowEpochMs }).map { consider($0.validUntilEpochMs) }
      }
    }
    return next
  }
}

// MARK: - Deterministic Hit Candidate Sorting

public enum HitCandidateSorter {
  private static func priority(_ kind: String) -> Int {
    switch kind {
    // Ratified v1: stops win over buses (mirrors src/renderer-api/interaction.ts).
    case "stop", "routeStop", "callout": return 0
    case "vehicle": return 1
    case "signal", "bikeStation": return 2
    default: return 3
    }
  }

  private static func stableId(_ t: WireHitTarget) -> String {
    switch t.kind {
    case "vehicle": return t.id ?? ""
    case "stop": return "\(t.placeId ?? ""):\(t.locationId ?? "")"
    case "routeStop": return "\(t.routeId ?? ""):\(t.direction ?? 0):\(t.occurrence ?? 0):\(t.locationId ?? "")"
    case "signal", "bikeStation", "callout": return t.id ?? ""
    default: return ""
    }
  }

  /** A tap on a bike badge itself (within its drawn radius) ranks with the stops, by distance (§20; interaction.ts BIKE_DIRECT_PT). */
  public static let bikeDirectPt = 10.0

  private static func priority(_ t: WireHitTarget) -> Int {
    if t.kind == "bikeStation", let d = t.screenDistancePt, d <= bikeDirectPt { return 0 }
    return priority(t.kind)
  }

  public static func sort(_ candidates: [WireHitTarget]) -> [WireHitTarget] {
    candidates.sorted { a, b in
      let pa = priority(a), pb = priority(b)
      if pa != pb { return pa < pb }
      let da = a.screenDistancePt ?? Double.infinity
      let db = b.screenDistancePt ?? Double.infinity
      if abs(da - db) > 1e-6 { return da < db }
      return stableId(a) < stableId(b)
    }
  }
}

// MARK: - Camera Command & Gesture Lifecycle State Machine

public final class CameraCommandMachine {
  public let generation: Int
  public private(set) var contextEpoch: Int
  public private(set) var phase: String = "ready"
  public private(set) var pending: WireCameraCommand?
  public private(set) var activeGestureId: String?
  public private(set) var activeGestureAxes: [WireCameraAxis] = []
  private var seenCommandIds = Set<String>()
  private var gestureSeq = 0

  public init(generation: Int, contextEpoch: Int) {
    self.generation = generation
    self.contextEpoch = contextEpoch
  }

  public func setPhase(_ next: String) { phase = next }

  /** Advance contextEpoch on an accepted scene transaction; returns terminal event for any superseded previous-context command. */
  public func advanceContextEpoch(_ next: Int, currentCamera: WireCameraAxes) -> [WireRendererEvent] {
    guard next > contextEpoch else { return [] }
    contextEpoch = next
    if let p = pending, p.contextEpoch != next {
      pending = nil
      return [.cameraCommandEnded(
        generation: generation,
        contextEpoch: p.contextEpoch,
        commandId: p.id,
        outcome: .superseded,
        checkpoint: WireCameraCheckpoint(contextEpoch: p.contextEpoch, axes: currentCamera)
      )]
    }
    return []
  }

  /** Accept or reject a camera command. Returns (shouldExecute, immediateEvents). */
  public func enqueue(_ cmd: WireCameraCommand, currentCamera: WireCameraAxes) -> (execute: Bool, events: [WireRendererEvent]) {
    guard cmd.generation == generation, !seenCommandIds.contains(cmd.id) else { return (false, []) }
    seenCommandIds.insert(cmd.id)
    guard phase == "ready", cmd.contextEpoch == contextEpoch else {
      return (false, [.cameraCommandEnded(generation: generation, contextEpoch: cmd.contextEpoch, commandId: cmd.id, outcome: .rejected, checkpoint: nil)])
    }
    var out: [WireRendererEvent] = []
    if let prev = pending {
      pending = nil
      out.append(.cameraCommandEnded(
        generation: generation,
        contextEpoch: prev.contextEpoch,
        commandId: prev.id,
        outcome: .superseded,
        checkpoint: WireCameraCheckpoint(contextEpoch: prev.contextEpoch, axes: currentCamera)
      ))
    }
    pending = cmd
    return (true, out)
  }

  public func completePending(commandId: String, outcome: WireCameraOutcome, camera: WireCameraAxes) -> [WireRendererEvent] {
    guard let p = pending, p.id == commandId else { return [] }
    pending = nil
    return [.cameraCommandEnded(
      generation: generation,
      contextEpoch: p.contextEpoch,
      commandId: p.id,
      outcome: outcome,
      checkpoint: WireCameraCheckpoint(contextEpoch: p.contextEpoch, axes: camera)
    )]
  }

  public func cancel(commandId: String, camera: WireCameraAxes) -> [WireRendererEvent] {
    completePending(commandId: commandId, outcome: .interrupted, camera: camera)
  }

  public func interruptAnyPending(camera: WireCameraAxes) -> [WireRendererEvent] {
    guard let p = pending else { return [] }
    pending = nil
    return [.cameraCommandEnded(
      generation: generation,
      contextEpoch: p.contextEpoch,
      commandId: p.id,
      outcome: .interrupted,
      checkpoint: WireCameraCheckpoint(contextEpoch: p.contextEpoch, axes: camera)
    )]
  }

  /** Gesture starts or adds axes. Emits gesture event BEFORE interrupting any pending command. */
  public func gestureUpdate(axes: [WireCameraAxis], camera: WireCameraAxes) -> [WireRendererEvent] {
    guard !axes.isEmpty else { return [] }
    var out: [WireRendererEvent] = []
    let cp = WireCameraCheckpoint(contextEpoch: contextEpoch, axes: camera)
    if activeGestureId == nil {
      gestureSeq += 1
      let gid = "g-\(generation)-\(gestureSeq)"
      activeGestureId = gid
      activeGestureAxes = axes
      out.append(.cameraGesture(kind: "cameraGestureStarted", generation: generation, contextEpoch: contextEpoch, gestureId: gid, axes: axes, checkpoint: cp))
      out.append(contentsOf: interruptAnyPending(camera: camera))
    } else if let gid = activeGestureId {
      let merged = Array(Set(activeGestureAxes + axes)).sorted { $0.rawValue < $1.rawValue }
      if merged != activeGestureAxes {
        activeGestureAxes = merged
        out.append(.cameraGesture(kind: "cameraGestureAxesChanged", generation: generation, contextEpoch: contextEpoch, gestureId: gid, axes: merged, checkpoint: cp))
      }
    }
    return out
  }

  public func gestureEnded(camera: WireCameraAxes) -> [WireRendererEvent] {
    guard let gid = activeGestureId else { return [] }
    let axes = activeGestureAxes
    activeGestureId = nil
    activeGestureAxes = []
    return [.cameraGesture(
      kind: "cameraGestureEnded",
      generation: generation,
      contextEpoch: contextEpoch,
      gestureId: gid,
      axes: axes,
      checkpoint: WireCameraCheckpoint(contextEpoch: contextEpoch, axes: camera)
    )]
  }
}
