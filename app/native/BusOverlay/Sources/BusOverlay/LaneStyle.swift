// Lane highlights in the stop view: where chevrons sit along each lane, how they fade, how big they are, and the lane samples the screen
// overlay interpolates. A port of src/core/chevrons.ts (the web map's lanes, backends/gl-js/chevron-overlay.ts) so both maps look the same. Pure: the
// app's overlay projects and draws.
import Foundation

public enum LaneStyle {
  // The web map's tuned defaults (src/ui/tune.ts), for the lanes (MapLibre line layers) and their chevrons (the app's overlay).

  /** Lanes run this far from the stop, fading out along it (`fadeLen`). The app cuts them to it: native-map-host.ts `LANE_FADE_M`. */
  public static let fadeLenM = 180.0
  /** The selected lane's wash width in metres (`washWidth`), unless its road carries its own. */
  public static let washWidthM = 12.5
  /** Alpha along the lane from the stop (`line-progress`): (position, alpha) knees (`fadeStartA`, `fadeMid*`, `fadeTail*`, `fadeEndA`). */
  public static let fade: [(at: Double, alpha: Double)] = [(0, 0.95), (0.25, 0.75), (0.6, 0.3), (1, 0)]
  /** The wash: the side's colour lightened towards paper (`washLighten`), its edge blur in points and its opacity at zoom 19. */
  public static let washLighten = 0.15
  public static let washBlurPt = 0.6
  public static let washOpacity = 0.9
  /** The edges in the side's deep colour (`edgeWidth` at zoom 18, `edgeOpacity`). */
  public static let edgeWidthPt = 1.6
  public static let edgeOpacity = 0.9
  /** The boarding bay: a share of the wash width (`bayLen` is the app's), at `bayOpacity`. */
  public static let bayWidthShare = 0.62
  public static let bayOpacity = 0.7
  /** Unselected sides: their colour greyed towards the road by this much, as a thin line. */
  public static let ghostGrey = 0.55
  public static let spacingM = 14.0
  /**
   * Chevron size, opacity and white casing alpha: bolder than the web map's tuned 1, 0.85 and 0.75 on purpose (owner, 2026-12-01: "more
   * visible, like before"). The stop view opens about half a zoom further out than the web map's did, where the zoom ramp (`scale`) makes
   * a chevron much smaller; and the native mask clears them from under the pills, which the web map's HTML pills simply covered.
   */
  public static let size = 1.3
  public static let opacity = 0.95
  public static let casingAlpha = 0.9
  /** Opacity at zoom 15 relative to 19. */
  public static let lowZoomStrength = 0.8
  /** Unselected sides, relative to the selected one. */
  public static let unselectedDim = 0.45
  /** The unselected sides' still chevrons at full strength (zoom 16.5 on): the web map's `opacity * unselectedDim * 0.4`, about 0.15, raised
   *  with the selected side's (see `size`). */
  public static let stillOpacity = 0.25
  /** March speed on screen, points per second. */
  public static let marchPtPerS = 14.0
  /**
   * Seconds between march steps: a step of `FleetCadence.maxStepPt`, as the buses at rest (about 7 steps a second, was 20; the march is
   * what keeps the stop view's screen busy at rest).
   */
  public static let marchIntervalS = FleetCadence.maxStepPt / marchPtPerS

  /** Metres per point at zoom 0 (512 pt tiles) at Taipei's latitude, as src/core/theme.ts `metresToPx`. */
  public static let mppZ0 = 78271.517 * cos(25.03 * Double.pi / 180)
  public static func metresToPt(_ m: Double, zoom: Double) -> Double { m * pow(2, zoom) / mppZ0 }

  /**
   * Chevron slots along one lane: (s metres from the stop, fade 0...1). An outbound lane marches away from the stop and an approach
   * (`towardStart`) towards it, so the same phase moves them opposite ways along their points. Unselected lanes stand still, offset by
   * half a spacing. Fade: along the lane over `fadeLen`, eased in and out at both ends so a chevron never pops in or out as it marches.
   */
  public static func slots(lengthM len: Double, spacing: Double = spacingM, phase: Double, towardStart: Bool, selected: Bool,
                           fadeLen: Double = fadeLenM) -> [(s: Double, fade: Double)] {
    let d = max(1, spacing)
    let ph = selected ? (phase.truncatingRemainder(dividingBy: d) + d).truncatingRemainder(dividingBy: d) : 0
    let start = (towardStart ? (d - ph).truncatingRemainder(dividingBy: d) : ph) + (selected ? 0 : d * 0.5)
    var out: [(s: Double, fade: Double)] = []
    var s = start
    while s <= len - 2, out.count < 400 {
      let f = pow(max(0, 1 - s / fadeLen), 0.8), ease = min(1, s / d, (len - s) / d)
      out.append((s, f * ease))
      s += d
    }
    return out
  }

  /** The chevron's size in points of its own 32 pt box: the web symbol layer's zoom ramp, times `size`. */
  public static func scale(zoom: Double, size: Double = size) -> Double {
    let z = min(19, max(15, zoom))
    return (z <= 17 ? 0.35 + (z - 15) / 2 * 0.2 : 0.55 + (z - 17) / 2 * 0.55) * size
  }

  /** One chevron's shape in metres at a zoom: tip ahead of its slot, wings behind and to either side, casing and stroke widths. */
  public struct Shape: Equatable {
    public let tip: Double, back: Double, half: Double, casing: Double, stroke: Double
  }

  public static func shape(zoom: Double, size: Double = size) -> Shape {
    let m = scale(zoom: zoom, size: size) / metresToPt(1, zoom: zoom)
    return Shape(tip: 6 * m, back: 5 * m, half: 9 * m, casing: 5.5 * m, stroke: 3.5 * m)
  }

  /** Opacity multiplier by zoom: `low` at zoom 15 to full at 19. */
  public static func zoomStrength(_ zoom: Double, low: Double = lowZoomStrength) -> Double {
    low + (1 - low) * min(1, max(0, (zoom - 15) / 4))
  }

  /** The march speed as metres per second along the lane at this zoom (the same speed on screen at any zoom). */
  public static func marchMetresPerSecond(zoom: Double, ptPerS: Double = marchPtPerS) -> Double { ptPerS / metresToPt(1, zoom: zoom) }

  /** A lane resampled every `step` metres: positions and the unit-metre left normal (in degrees) at each sample, ends included. */
  public struct Samples: Equatable {
    public let step: Double
    public let length: Double
    public let lon: [Double], lat: [Double], nLon: [Double], nLat: [Double]
    public var count: Int { lon.count }
  }

  public static let mPerDeg = 111_195.0

  public static func densify(_ coords: [[Double]], step: Double) -> Samples {
    var cum = [0.0]
    for i in 1 ..< max(1, coords.count) {
      let a = coords[i - 1], b = coords[i], k = cos(a[1] * .pi / 180)
      cum.append(cum[i - 1] + hypot((b[0] - a[0]) * k * mPerDeg, (b[1] - a[1]) * mPerDeg))
    }
    let len = cum.last ?? 0, count = max(2, Int(ceil(len / step)) + 1)
    var lon = [Double](repeating: 0, count: count), lat = lon, nLon = lon, nLat = lon
    guard coords.count >= 2 else { return Samples(step: step, length: 0, lon: lon, lat: lat, nLon: nLon, nLat: nLat) }
    var seg = 1
    for i in 0 ..< count {
      let s = min(len, Double(i) * step)
      while seg < cum.count - 1, cum[seg] < s { seg += 1 }
      let a = coords[seg - 1], b = coords[seg], d = cum[seg] - cum[seg - 1], t = d > 0 ? (s - cum[seg - 1]) / d : 0
      lon[i] = a[0] + (b[0] - a[0]) * t
      lat[i] = a[1] + (b[1] - a[1]) * t
      let k = cos(a[1] * .pi / 180), dx = (b[0] - a[0]) * k * mPerDeg, dy = (b[1] - a[1]) * mPerDeg, l = hypot(dx, dy) > 0 ? hypot(dx, dy) : 1
      nLon[i] = -dy / l / (k * mPerDeg)
      nLat[i] = dx / l / mPerDeg
    }
    return Samples(step: step, length: len, lon: lon, lat: lat, nLon: nLon, nLat: nLat)
  }

  /** A still chevron of an unselected side, for a map symbol layer: where it sits, the way buses travel there (compass), its fade. */
  public struct StillChevron: Equatable {
    public let lon: Double, lat: Double, bearingDeg: Double, fade: Double
  }

  /**
   * The still chevrons along an unselected side's lane (points from the stop outwards): the slots `slots` gives a lane that is not
   * selected, each pointing the way buses travel (towards the stop for an approach). They never move, so the map draws them.
   */
  public static func stillChevrons(_ points: [[Double]], towardStart: Bool) -> [StillChevron] {
    guard points.count >= 2 else { return [] }
    var cum = [0.0]
    for i in 1 ..< points.count {
      let a = points[i - 1], b = points[i], k = cos(a[1] * .pi / 180)
      cum.append(cum[i - 1] + hypot((b[0] - a[0]) * k * mPerDeg, (b[1] - a[1]) * mPerDeg))
    }
    var out: [StillChevron] = []
    var seg = 1
    for slot in slots(lengthM: cum.last!, phase: 0, towardStart: towardStart, selected: false) {
      while seg < cum.count - 1, cum[seg] < slot.s { seg += 1 }
      let a = points[seg - 1], b = points[seg], d = cum[seg] - cum[seg - 1], t = d > 0 ? (slot.s - cum[seg - 1]) / d : 0
      let k = cos(a[1] * .pi / 180)
      var deg = atan2((b[0] - a[0]) * k, b[1] - a[1]) * 180 / .pi
      if towardStart { deg += 180 }
      out.append(StillChevron(lon: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t,
                              bearingDeg: (deg.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360), fade: slot.fade))
    }
    return out
  }

  /** Linear interpolation at `s` metres along a lane of a value stored per sample (a projected coordinate); nil outside the lane. */
  public static func sample(_ xs: [Double], step: Double, length: Double, at s: Double) -> Double? {
    guard s >= 0, s <= length, xs.count >= 2 else { return nil }
    let i = min(Int(s / step), xs.count - 2), s0 = Double(i) * step, s1 = min(length, Double(i + 1) * step)
    let t = s1 > s0 ? (s - s0) / (s1 - s0) : 0
    return xs[i] + (xs[i + 1] - xs[i]) * t
  }
}
