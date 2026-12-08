// The pure half of the bus overlay: the wire messages (src/core/bus-track.ts is the reference), track and path evaluation, the View's
// display smoothing (src/core/prediction/view.ts, live mode), and the web bus layer's sizes and cadences (src/backends/gl-js/bus-layer.ts,
// src/backends/gl-js/bus-bands.ts). No UIKit: `swift test` runs it on the Mac.
import Foundation

// MARK: - Wire messages (JSON from JS)

public struct BusPathWire: Decodable, Equatable {
  public let id: String
  public let lon: [Double]
  public let lat: [Double]
  public let cum: [Double]
}

public struct BusPathsMessage: Decodable, Equatable {
  public let v: Int
  public let kind: String
  public let paths: [BusPathWire]
}

public struct BusBands: Decodable, Equatable {
  /** Below this zoom no bus is drawn. */
  public let min: Double
  /** Below this zoom the dots refresh on the far interval (`BusStyle.dotInterval`). */
  public let mid: Double
  public static let `default` = BusBands(min: 12, mid: 15.5)
  public init(min: Double, mid: Double) {
    self.min = min
    self.mid = mid
  }
}

public struct BusTrackWire: Decodable, Equatable {
  public let id: String
  public let path: String
  public let colour: String
  public let fixT: Double
  public let role: String?
  public let off: [Double]?
  public let t: [Double]
  public let s: [Double]
  public let v: [Double]
  public let brk: [Int]?
}

public struct BusTracksMessage: Decodable, Equatable {
  public let v: Int
  public let kind: String
  /** Device-clock epoch ms the knot times count from. */
  public var at: Double
  public let bands: BusBands?
  public let buses: [BusTrackWire]
}

public enum BusWireError: Error, Equatable {
  case version(Int)
  case kind(String)
  case shape(String)
}

public let busTrackVersion = 1

// MARK: - Tracks

/** A bus's motion: knots (ms after `at`, metres, m/s) joined by cubic Hermite curves; held outside them; re-placed at a break. */
public struct BusTrack: Equatable {
  public let at: Double
  public let t: [Double]
  public let s: [Double]
  public let v: [Double]
  /** Sorted knot indices that start a re-placement. */
  public let brk: [Int]

  public init(at: Double, t: [Double], s: [Double], v: [Double], brk: [Int] = []) throws {
    guard t.count == s.count, t.count == v.count else { throw BusWireError.shape("t, s and v differ in length") }
    for i in 1 ..< max(1, t.count) where t[i] < t[i - 1] { throw BusWireError.shape("knot times go backwards") }
    self.at = at
    self.t = t
    self.s = s
    self.v = v
    self.brk = brk.sorted()
  }

  /**
   * Metres along the path and speed at device time `tMs`, plus how many breaks the bus has passed (`epoch`): a change of epoch between two
   * frames is a re-placement. The reference is `trackAt` in src/core/bus-track.ts.
   */
  public func at(_ tMs: Double) -> (s: Double, v: Double, epoch: Int) {
    let n = t.count
    if n == 0 { return (0, 0, 0) }
    let u = tMs - at
    if u <= t[0] { return (s[0], 0, 0) }
    if u >= t[n - 1] { return (s[n - 1], 0, brk.count) }
    var lo = 0, hi = n - 1
    while hi - lo > 1 {
      let mid = (lo + hi) >> 1
      if t[mid] <= u { lo = mid } else { hi = mid }
    }
    let epoch = brk.reduce(0) { $0 + ($1 <= lo ? 1 : 0) }
    if brk.contains(hi) { return (s[lo], 0, epoch) }
    let h = (t[hi] - t[lo]) / 1000
    if !(h > 0) { return (s[hi], v[hi], epoch) }
    let x = (u - t[lo]) / 1000 / h, x2 = x * x, x3 = x2 * x
    let p0 = s[lo], p1 = s[hi], m0 = v[lo] * h, m1 = v[hi] * h
    let pos = (2 * x3 - 3 * x2 + 1) * p0 + (x3 - 2 * x2 + x) * m0 + (-2 * x3 + 3 * x2) * p1 + (x3 - x2) * m1
    let der = (6 * x2 - 6 * x) * p0 + (3 * x2 - 4 * x + 1) * m0 + (-6 * x2 + 6 * x) * p1 + (3 * x2 - 2 * x) * m1
    return (pos, der / h, epoch)
  }
}

// MARK: - Paths

/** A polyline with cumulative metres; `point(at:)` is `pathPoint` in src/core/synthetic-fleet.ts. */
public struct BusPath: Equatable {
  public let lon: [Double]
  public let lat: [Double]
  public let cum: [Double]

  public init(_ w: BusPathWire) throws {
    guard !w.cum.isEmpty, w.lon.count == w.cum.count, w.lat.count == w.cum.count else { throw BusWireError.shape("path \(w.id)") }
    lon = w.lon
    lat = w.lat
    cum = w.cum
  }

  /** The point `s` metres along (clamped to the ends), and the heading of its segment in degrees from north. */
  public func point(at s: Double) -> (lon: Double, lat: Double, heading: Double) {
    let n = cum.count
    let t = Swift.max(0, Swift.min(cum[n - 1], s))
    var lo = 0, hi = n - 1
    while hi - lo > 1 {
      let mid = (lo + hi) >> 1
      if cum[mid] <= t { lo = mid } else { hi = mid }
    }
    let lo0 = lon[lo], la0 = lat[lo], dLon = lon[hi] - lo0, dLat = lat[hi] - la0, len = cum[hi] - cum[lo]
    let u = len > 0 ? (t - cum[lo]) / len : 0
    let kx = cos(la0 * .pi / 180)
    var heading = (atan2(dLon * kx, dLat) * 180 / .pi + 360).truncatingRemainder(dividingBy: 360)
    if !heading.isFinite { heading = 0 }
    return (lo0 + dLon * u, la0 + dLat * u, heading)
  }
}

/** An east/north offset in metres added to a coordinate (the predictor's sideways offset; flat earth, as its local frame). */
public func offsetCoordinate(lon: Double, lat: Double, east: Double, north: Double) -> (lon: Double, lat: Double) {
  let m = 111_320.0
  return (lon + east / (m * cos(lat * .pi / 180)), lat + north / m)
}

// MARK: - Display smoothing

/** The View's constants (src/core/prediction/view.ts VIEW). */
public enum BusSmoothing {
  public static let tauMs = 1500.0
  public static let snapM = 150.0
  public static let fadeMs = 600.0
  public static let gapMs = 2000.0
  public static let catchUpMps = 12.0
}

/**
 * One bus's drawn position along its path, smoothed as the View draws a live bus (delay 0): steady motion is carried forward, a correction
 * from a new track is eased out at a bounded speed and never moves the bus backwards, and one too big to glide (or a break) re-places it
 * with a fade.
 */
public struct BusSmoother: Equatable {
  public private(set) var dispS: Double?
  public private(set) var fade: Double = 0
  private var epoch: Int?

  public init() {}

  /** Forget the position (the app was in the background): the next step places the bus where its track says, without a fade. */
  public mutating func reanchor() {
    dispS = nil
    epoch = nil
  }

  /** A new track replaced the old one: its break count starts again. */
  public mutating func newTrack() { epoch = nil }

  /** Advance by `dtMs` to the track's position `s` (speed `v`, break count `epoch`). Returns the drawn metres along the path. */
  @discardableResult
  public mutating func step(s: Double, v: Double, epoch e: Int, dtMs: Double) -> Double {
    fade = Swift.min(1, fade + dtMs / BusSmoothing.fadeMs)
    let rePlaced = epoch != nil && e != epoch
    epoch = e
    guard let d = dispS, abs(d - s) <= BusSmoothing.snapM, !rePlaced else {
      if dispS != nil { fade = 0 }
      dispS = s
      return s
    }
    let carried = Swift.min(s, d + v * dtMs / 1000)
    let delta = (carried - s) * exp(-dtMs / BusSmoothing.tauMs)
    let want = Swift.max(d, s + delta)
    let next = Swift.min(want, d + (v + BusSmoothing.catchUpMps) * dtMs / 1000)
    dispS = next
    return next
  }

  /** The bus left the message: fade it out where it is. Returns false once it is gone. */
  public mutating func leave(dtMs: Double) -> Bool {
    fade -= dtMs / BusSmoothing.fadeMs
    return fade > 0
  }
}

// MARK: - Style and cadence (the web bus layer's)

public enum BusStyle {
  /** Frame interval near in, ms (bus-layer.ts OVERLAY_MS, 12 Hz). */
  public static let overlayMs = 1000.0 / 12
  /** While following a bus on a touch phone (RIDE_MS, about 30 Hz). */
  public static let rideMs = 1000.0 / 30
  /** A bus whose newest report is older than this is grey (STALE_S). */
  public static let staleS = 60.0
  public static let staleGrey: UInt32 = 0x8d939b
  /** The next bus for the open stop (APPROACH_COLOUR). */
  public static let approach: UInt32 = 0xad480f
  public static let strokeWidth = 1.25
  public static let strokeAlpha = 0.92
  /** A bus already past the selected stop (PASSED_ALPHA, PASSED_SCALE). */
  public static let passedAlpha = 0.5
  public static let passedScale = 0.8
  /** The next bus's dot, scaled up from the others' (no counterpart in the web layer's dot mode; its stop view draws rectangles). */
  public static let nextScale = 1.4

  /** Dot radius in points at a zoom (bus-layer.ts dotRadius). */
  public static func dotRadius(_ z: Double) -> Double {
    func c(_ v: Double) -> Double { Swift.min(1, Swift.max(0, v)) }
    return 2.5 + 2.5 * c((z - 11) / 4.5) + 2.5 * c((z - 17) / 2)
  }

  /** Ground metres per point at a zoom and latitude (bus-bands.ts metersPerPixel). */
  public static func metersPerPoint(_ z: Double, _ lat: Double) -> Double { 156_543.03392 * cos(lat * .pi / 180) / pow(2, z) }

  /** The far-zoom refresh interval, ms (bus-bands.ts dotInterval): a 12 m/s bus moves 1.5 points between refreshes; 250 to 1000 ms. */
  public static func dotInterval(_ z: Double, _ lat: Double) -> Double {
    (Swift.min(1000, Swift.max(250, 1.5 * metersPerPoint(z, lat) / 12 * 1000))).rounded()
  }

  /** How often the buses move at this camera, ms; nil: not drawn at all. */
  public static func interval(zoom z: Double, lat: Double, bands: BusBands, riding: Bool) -> Double? {
    if riding { return rideMs }
    if z < bands.min { return nil }
    return z < bands.mid ? dotInterval(z, lat) : overlayMs
  }

  /** `#rrggbb` as 0xRRGGBB; anything else is the stale grey. */
  public static func rgb(_ hex: String) -> UInt32 {
    guard hex.count == 7, hex.first == "#", let n = UInt32(hex.dropFirst(), radix: 16) else { return staleGrey }
    return n
  }
}
