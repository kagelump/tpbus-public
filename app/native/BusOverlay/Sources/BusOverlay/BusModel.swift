// The close-up bus as a few stacked boxes, and their faces on screen: a port of the web canvas bus (src/core/bus-box.ts) for the native
// TransitOverlay. Pure (no UIKit or MapLibre): the caller supplies a local screen projection for each bus.
import Foundation

public enum BusPaint: Equatable {
  case body, skirt, glass, roof
}

/** One box in the bus's own frame: forward f0..f1 and half-width hw (metres), from base b to top h (metres above the road). */
public struct BusPart: Equatable {
  public let f0, f1, hw, b, h: Double
  public let paint: BusPaint
}

/** A visible face on screen: a polygon (pt), a brightness factor (1 = unshaded) and what it is painted as. */
public struct BusFace: Equatable {
  public let points: [(x: Double, y: Double)]
  public let shade: Double
  public let paint: BusPaint

  public init(points: [(x: Double, y: Double)], shade: Double, paint: BusPaint) {
    self.points = points
    self.shade = shade
    self.paint = paint
  }

  public static func == (a: BusFace, b: BusFace) -> Bool {
    a.shade == b.shade && a.paint == b.paint && a.points.count == b.points.count
      && zip(a.points, b.points).allSatisfy { $0.x == $1.x && $0.y == $1.y }
  }
}

/**
 * The screen projection around one bus, linearised: where its ground anchor lands, and how one metre east, north and up moves on screen.
 * Exact enough across a bus (tens of metres) and three projections per bus per frame instead of one per corner.
 */
public struct LocalProjection {
  public let origin: (x: Double, y: Double)
  public let east: (x: Double, y: Double)
  public let north: (x: Double, y: Double)
  public let up: (x: Double, y: Double)

  public init(origin: (x: Double, y: Double), east: (x: Double, y: Double), north: (x: Double, y: Double), up: (x: Double, y: Double)) {
    self.origin = origin
    self.east = east
    self.north = north
    self.up = up
  }

  /**
   * From the screen points of the anchor and of points one metre east and north of it, under a camera pitched `pitchDeg`. A vertical
   * metre spans the ground scale across the line of sight (the east/north basis's larger singular value) times sin(pitch), straight up.
   */
  public static func from(anchor a: (x: Double, y: Double), eastPoint e: (x: Double, y: Double), northPoint n: (x: Double, y: Double), pitchDeg: Double) -> LocalProjection {
    let ex = (x: e.x - a.x, y: e.y - a.y), nx = (x: n.x - a.x, y: n.y - a.y)
    // Largest singular value of [ex nx]: the scale along the axis the pitch does not foreshorten.
    let p = ex.x * ex.x + ex.y * ex.y + nx.x * nx.x + nx.y * nx.y
    let det = ex.x * nx.y - ex.y * nx.x
    let k = sqrt(max(0, (p + sqrt(max(0, p * p - 4 * det * det))) / 2))
    let rise = k * sin(pitchDeg * .pi / 180)
    return LocalProjection(origin: a, east: ex, north: nx, up: (x: 0, y: -rise))
  }

  /** Screen point of a spot `e` metres east, `n` north and `h` up from the anchor. */
  @inline(__always) public func point(e: Double, n: Double, h: Double) -> (x: Double, y: Double) {
    (origin.x + east.x * e + north.x * n + up.x * h, origin.y + east.y * e + north.y * n + up.y * h)
  }

  /** Screen points per ground metre (the larger axis), for sizing labels and hit areas to the drawn bus. */
  public var pointsPerMetre: Double {
    max(hypot(east.x, east.y), hypot(north.x, north.y))
  }
}

public enum BusModel {
  public static let lengthM = 12.0, widthM = 2.55, heightM = 3.45
  /** Buses are drawn at twice life size close in, as the web canvas does (src/backends/gl-js/bus-bands.ts BUS_SCALE): a life-size bus at the stop
   *  view's zoom is a few points long and reads as a dot with a flag. */
  public static let closeUpScale = 2.0

  /** The parts, bottom to top and inner to outer, so painting them in order covers what each sits on. `s` scales everything. */
  public static func parts(scale s: Double) -> [BusPart] {
    let L = lengthM * s / 2, W = widthM * s / 2
    return [
      BusPart(f0: -L + 0.8 * s, f1: L - 0.8 * s, hw: W - 0.1 * s, b: 0.3 * s, h: 1 * s, paint: .skirt),
      BusPart(f0: -L, f1: L, hw: W, b: 1 * s, h: 3.2 * s, paint: .body),
      BusPart(f0: -L + 0.4 * s, f1: L - 0.3 * s, hw: W + 0.04 * s, b: 1.75 * s, h: 2.65 * s, paint: .glass),
      BusPart(f0: L - 0.55 * s, f1: L + 0.03 * s, hw: W + 0.04 * s, b: 1.3 * s, h: 2.9 * s, paint: .glass),
      BusPart(f0: -L + 1.2 * s, f1: 0.2 * s, hw: W * 0.55, b: 3.2 * s, h: 3.45 * s, paint: .roof),
    ]
  }

  /** The flat bus (low power): its footprint on the road and the front `frontM` metres drawn as the windscreen, so travel reads. */
  public static func flatParts(scale s: Double, frontM: Double = 2) -> [BusPart] {
    let L = lengthM * s / 2, W = widthM * s / 2
    return [
      BusPart(f0: -L, f1: L, hw: W, b: 0, h: 0, paint: .body),
      BusPart(f0: L - frontM * s, f1: L - 0.4 * s, hw: W * 0.75, b: 0, h: 0, paint: .glass),
    ]
  }

  private static func area(_ pts: [(x: Double, y: Double)]) -> Double {
    var a = 0.0
    for i in 0 ..< pts.count {
      let j = (i + 1) % pts.count
      a += pts[i].x * pts[j].y - pts[j].x * pts[i].y
    }
    return a
  }

  /**
   * Every visible face of the bus, back to front: for each part its camera-facing sides then its top. Sides are shaded by how much they
   * face a light from the screen's upper left (whichever way the map is turned); tops are brightest. A flat part yields its top only.
   */
  public static func faces(parts: [BusPart], headingDeg: Double, mapBearingDeg: Double, projection pr: LocalProjection) -> [BusFace] {
    let a = headingDeg * .pi / 180
    let fwd = (e: sin(a), n: cos(a)), right = (e: cos(a), n: -sin(a))
    var out: [BusFace] = []
    out.reserveCapacity(parts.count * 3)
    // Outward normal of side i (corner i -> i+1), as a compass bearing relative to the heading: right side, front, left side, rear.
    let normal: [Double] = [90, 0, -90, 180]
    for p in parts {
      // Footprint corners counter-clockwise seen from above: rear-right, front-right, front-left, rear-left.
      let corners: [(f: Double, w: Double)] = [(p.f0, p.hw), (p.f1, p.hw), (p.f1, -p.hw), (p.f0, -p.hw)]
      let ground = corners.map { fwd.e * $0.f + right.e * $0.w }
      let groundN = corners.map { fwd.n * $0.f + right.n * $0.w }
      let lo = (0 ..< 4).map { pr.point(e: ground[$0], n: groundN[$0], h: p.b) }
      let hi = (0 ..< 4).map { pr.point(e: ground[$0], n: groundN[$0], h: p.h) }
      let roofSign = area(hi).sign
      if p.h > p.b {
        for i in 0 ..< 4 {
          let j = (i + 1) % 4
          let quad = [lo[i], lo[j], hi[j], hi[i]]
          let qa = area(quad)
          guard qa != 0, qa.sign == roofSign else { continue }
          let toLight = (headingDeg + normal[i] - (mapBearingDeg - 45)) * .pi / 180
          out.append(BusFace(points: quad, shade: 0.72 + 0.2 * cos(toLight), paint: p.paint))
        }
      }
      out.append(BusFace(points: hi, shade: p.h > p.b ? 1.08 : 1, paint: p.paint))
    }
    return out
  }

  /** The topmost screen y of the faces (where a label sits above the bus), or nil for none. */
  public static func top(of faces: [BusFace]) -> Double? {
    faces.flatMap { $0.points.map(\.y) }.min()
  }
}
