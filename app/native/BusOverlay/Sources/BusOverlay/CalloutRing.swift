// Candidate positions for map callouts in MapLibre's own label placement (Contract §14 MapCallout: the renderer owns placement and
// dropping). One collision system: pills compete with stop, route-stop and basemap labels, highest priority first, and MapLibre takes the
// first candidate that is free. Pure.
import Foundation

public enum CalloutRing {
  public struct Candidate: Equatable {
    /** The text anchor MapLibre puts at the point (`bottom`: the pill sits above it). */
    public let anchor: String
    /** Offset of that anchor from the point, in ems of the callout's text size (right and down positive). */
    public let dx: Double
    public let dy: Double
  }

  /** Screen octants clockwise from straight up: 0 up, 1 up-right, 2 right, … 7 up-left. */
  public static let octants = 8
  /** The ring order for a pill with no preferred side: above, below, right, left, then the diagonals. */
  public static let noPreference = -1

  /** The text anchor that puts the pill in octant `o` of its point (the pill's opposite edge or corner sits at the point). */
  static func anchor(octant o: Int) -> String {
    ["bottom", "bottom-left", "left", "top-left", "top", "top-right", "right", "bottom-right"][((o % 8) + 8) % 8]
  }

  /** The candidate in octant `o`, its edge `gapPt` clear of a marker of radius `markerRadiusPt` (padding is the pill's caps). */
  static func candidate(octant o: Int, gapPt: Double, textSizePt: Double, markerRadiusPt: Double, padX: Double, padY: Double) -> Candidate {
    let k = ((o % 8) + 8) % 8
    let v = (markerRadiusPt + padY + gapPt) / textSizePt // to the pill text's top or bottom edge
    let h = (markerRadiusPt + padX + gapPt) / textSizePt // to its left or right edge
    // Diagonal: the pill's rounded corner sits against the marker's rounded corner (both cut about 0.3 of their radius off the box corner).
    let d = (markerRadiusPt * 0.55 + gapPt) / textSizePt
    let dx: Double, dy: Double
    switch k {
    case 0: (dx, dy) = (0, -v)
    case 2: (dx, dy) = (h, 0)
    case 4: (dx, dy) = (0, v)
    case 6: (dx, dy) = (-h, 0)
    default:
      let right = k == 1 || k == 3, down = k == 3 || k == 5
      (dx, dy) = ((right ? 1 : -1) * (d + padX / textSizePt), (down ? 1 : -1) * (d + padY / textSizePt))
    }
    return Candidate(anchor: anchor(octant: k), dx: dx, dy: dy)
  }

  /**
   * Without a leader line, a pill shows which stop it belongs to by touching that stop's marker. `outward` is the octant facing away from
   * the stop's other callouts (a boarding side's pill opens away from the junction, so it never sits nearer a sibling's marker than its
   * own): the near ring is tried from that octant round to the opposite one, then a far ring at `farGapPt` on the outward half (never across towards its siblings).
   * With no preference: above, below, right, left, the diagonals, then the far ring above, below and beside. `outerGapPt` adds a last
   * ring that far out, every octant, outward first: a pill whose marker is hemmed in (a bus's road kept clear, other labels) settles
   * a little away from it rather than not being placed at all.
   */
  public static func candidates(
    outward: Int = noPreference,
    textSizePt: Double,
    markerRadiusPt: Double,
    padX: Double,
    padY: Double,
    gapPt: Double = 2,
    farGapPt: Double = 14,
    outerGapPt: Double? = nil
  ) -> [Candidate] {
    let near: [Int], far: [Int]
    if outward == noPreference {
      near = [0, 4, 2, 6, 1, 7, 3, 5]
      far = [0, 4, 2, 6]
    } else {
      near = [0, 1, -1, 2, -2, 3, -3, 4].map { outward + $0 }
      far = [0, 1, -1, 2, -2].map { outward + $0 }
    }
    func make(_ os: [Int], _ gap: Double) -> [Candidate] {
      os.map { candidate(octant: $0, gapPt: gap, textSizePt: textSizePt, markerRadiusPt: markerRadiusPt, padX: padX, padY: padY) }
    }
    let outer = outerGapPt.map { make(outward == noPreference ? [0, 4, 2, 6, 1, 7, 3, 5] : [0, 1, -1, 2, -2, 3, -3, 4].map { outward + $0 }, $0) } ?? []
    return make(near, gapPt) + make(far, farGapPt) + outer
  }

  /**
   * The octant facing from `center` to `point` on screen (y down), or `noPreference` when they coincide. Screen points let the caller fold
   * in the map's rotation: a pill opens away from its siblings as the user sees them.
   */
  public static func outwardOctant(from center: (x: Double, y: Double), to point: (x: Double, y: Double)) -> Int {
    let dx = point.x - center.x, dy = point.y - center.y
    guard hypot(dx, dy) > 0.5 else { return noPreference }
    let clockwiseFromUp = atan2(dx, -dy) // 0 up, π/2 right
    return Int((clockwiseFromUp / (.pi / 4)).rounded()) & 7
  }

  /**
   * The octant round a point with the least of a line in it, for a pill on a route (owner, 2026-12-01: route-view pills sat across the
   * route line): `lineOffsets` are the line's samples near the point, as offsets on screen (any unit, x right, y down). Nearer samples
   * weigh more, and each also counts half in the octants either side (a pill there reaches over it). Ties go right, left, above, below,
   * then the diagonals. `noPreference` with no samples.
   */
  public static func clearOctant(lineOffsets: [(x: Double, y: Double)], nearUnit: Double = 1) -> Int {
    var load = [Double](repeating: 0, count: octants)
    var any = false
    for p in lineOffsets {
      let d = hypot(p.x, p.y)
      guard d > 1e-9 else { continue }
      any = true
      let o = Int((atan2(p.x, -p.y) / (.pi / 4)).rounded()) & 7, w = 1 / max(d, nearUnit)
      load[o] += w
      load[(o + 1) & 7] += w / 2
      load[(o + 7) & 7] += w / 2
    }
    guard any else { return noPreference }
    var best = 2
    for o in [2, 6, 0, 4, 1, 7, 3, 5] where load[o] < load[best] - 1e-12 { best = o }
    return best
  }

  /** The style-spec value for `text-variable-anchor-offset`: [anchor, [dx, dy], …]. */
  public static func styleArray(_ cs: [Candidate]) -> [Any] {
    cs.flatMap { [$0.anchor, [round($0.dx * 1000) / 1000, round($0.dy * 1000) / 1000]] as [Any] }
  }
}
