// Which side of its mark a planned trip's stop name takes (contract §22): one where the whole name is on the visible map, above the sheet,
// and clear of the destination's pin and of the names before it. MapLibre keeps names apart, but lets one run off the screen or under the
// sheet. Pure: points in, sides out; the app's Renderer/TripNames.swift asks once the camera rests. The web map's rule is the same
// (backends/gl-js/plan-name-sides.ts): keep the two alike.
import Foundation

public enum TripNameSides {
  /** The names' size in points and the width they wrap at in ems. */
  public static let nameSize = 13.0, nameMaxEm = 9.0
  /** The destination's pin in points, its tip on the point: the head's radius, its white edge, and the image's size. */
  public static let pinRadius = 11.0, pinEdge = 2.0
  public static let pinWidth = (pinRadius + pinEdge) * 2, pinHeight = (pinEdge + pinRadius * (1 + 2.0.squareRoot())).rounded(.up)
  /** The room MapLibre keeps around a name (the layer's text padding) and around the pin (the default icon padding). */
  public static let namePad = 3.0
  private static let pinPad = 2.0
  /** What a name keeps to the edge of the screen: its halo. */
  private static let edge = 2.0
  /** A stop's ring and the rider's own dot, near enough, from the middle: a name over the rim still reads. */
  private static let dotRadius = 5.0

  /** A mark, or the rider's dot, on the screen. */
  public struct Point: Equatable {
    public let x, y: Double
    public init(x: Double, y: Double) {
      self.x = x
      self.y = y
    }
  }

  public struct Rect: Equatable {
    public let x0, y0, x1, y1: Double
    public init(x0: Double, y0: Double, x1: Double, y1: Double) {
      self.x0 = x0
      self.y0 = y0
      self.x1 = x1
      self.y1 = y1
    }

    fileprivate func grown(_ by: Double) -> Rect { Rect(x0: x0 - by, y0: y0 - by, x1: x1 + by, y1: y1 + by) }
    fileprivate func meets(_ o: Rect) -> Bool { x0 < o.x1 && x1 > o.x0 && y0 < o.y1 && y1 > o.y0 }
    fileprivate func gap(to p: Point) -> Double { hypot(max(x0 - p.x, 0, p.x - x1), max(y0 - p.y, 0, p.y - y1)) }
  }

  public struct Mark {
    public let at: Point
    public let name: String
    public init(at: Point, name: String) {
      self.at = at
      self.name = name
    }
  }

  /** The part of a name that is nearest its mark (MapLibre's anchor; "top": the name hangs below) and where that is from the mark, in ems. */
  public struct Side: Equatable {
    public let anchor: String
    public let dx, dy: Double

    /** The box a name of this size fills on this side. */
    func box(at p: Point, width w: Double, height h: Double) -> Rect {
      let x0 = p.x + dx * nameSize - (anchor.hasSuffix("left") ? 0 : anchor.hasSuffix("right") ? w : w / 2)
      let y0 = p.y + dy * nameSize - (anchor.hasPrefix("top") ? 0 : anchor.hasPrefix("bottom") ? h : h / 2)
      return Rect(x0: x0, y0: y0, x1: x0 + w, y1: y0 + h)
    }
  }

  /**
   * First choice first. `gap` is the web map's distance in ems (its variable anchor offsets). MapLibre draws those 7/24 em nearer above and
   * below, and further out by the name's padding; these are plain text offsets, taken as they are, so that is worked in.
   */
  private static func sides(gap: Double) -> [Side] {
    let pad = namePad / nameSize, out = gap + pad, up = out - 7.0 / 24, aside = 0.4 - pad
    return [
      Side(anchor: "top", dx: 0, dy: up),
      Side(anchor: "bottom", dx: 0, dy: -up),
      Side(anchor: "top-left", dx: -aside, dy: up),
      Side(anchor: "top-right", dx: aside, dy: up),
      Side(anchor: "left", dx: out, dy: 0),
      Side(anchor: "right", dx: -out, dy: 0),
      Side(anchor: "bottom-left", dx: -aside, dy: -up),
      Side(anchor: "bottom-right", dx: aside, dy: -up),
    ]
  }

  private static let near = sides(gap: 0.9)
  /** With the pin on the stop or beside it, only a name further off is clear of it. */
  private static let all = near + sides(gap: 1.7)
  /** Where a name goes until the camera has rested. */
  public static let first = near[0]

  // MARK: - A name's size

  /** Noto Sans Bold's advances, by the characters that share about one, in 105ths of an em. */
  private static let advances: [Unicode.Scalar: Double] = {
    let widths: [(Double, String)] = [
      (27, " .,'’"), (31, "ijl:;-"), (34, "()IJ/"), (40, "ft"), (46, "r"), (50, "csz"), (56, "vxyELFSZ"), (61, "aeokCPTY"),
      (67, "hnuABKRVX"), (74, "DGU&"), (80, "HNOQ"), (86, "w"), (97, "mMW"),
    ]
    var out: [Unicode.Scalar: Double] = [:]
    for (w, chars) in widths { for c in chars.unicodeScalars { out[c] = w / 105 } }
    return out
  }()

  private static func advance(_ c: Unicode.Scalar) -> Double { advances[c] ?? (c.value >= 0x2E80 ? 1 : 0.6) }

  /**
   * About how large a name is drawn, in points, a touch generous. The lines are broken as MapLibre breaks them (`determineLineBreaks`):
   * evenly, so one can be wider than `nameMaxEm`.
   */
  public static func size(of name: String) -> (width: Double, height: Double) {
    let chars = Array(name.unicodeScalars)
    guard !chars.isEmpty else { return (0, 0) }
    let widthOf = { (from: Int, to: Int) in chars[from ..< to].reduce(0.0) { $0 + advance($1) } }
    let ink = { (from: Int, to: Int) in chars[from ..< to].reduce(0.0) { $0 + ($1 == " " ? 0 : advance($1)) } }
    let total = widthOf(0, chars.count)
    let target = total / max(1, (total / nameMaxEm).rounded(.up))
    /** A place a line may end, with the best way to get there: the break before it (an index in `breaks`, or none). */
    struct Break {
      let at: Int
      let prior: Int?
      let badness: Double
    }
    var breaks: [Break] = []
    func best(_ at: Int) -> Break {
      func badness(_ from: Int) -> Double {
        let off = ink(from, at) - target
        return off * off * (at < chars.count ? 1 : off < 0 ? 0.5 : 2)
      }
      var found = Break(at: at, prior: nil, badness: badness(0))
      for (i, b) in breaks.enumerated() {
        let sum = badness(b.at) + b.badness
        if sum <= found.badness { found = Break(at: at, prior: i, badness: sum) }
      }
      return found
    }
    let after = Set(" &)+-/".unicodeScalars)
    for i in 1 ..< max(1, chars.count) {
      let wide = advance(chars[i - 1]) == 1 && advance(chars[i]) == 1
      if after.contains(chars[i - 1]) || chars[i] == "(" || wide { breaks.append(best(i)) }
    }
    var lines = 0.0, widest = 0.0
    var line: Break? = best(chars.count)
    while let b = line {
      let prior = b.prior.map { breaks[$0] }
      lines += 1
      widest = max(widest, widthOf(prior?.at ?? 0, b.at) - (chars[b.at - 1] == " " ? advance(" ") : 0))
      line = prior
    }
    return (widest * 1.03 * nameSize, lines * 1.2 * nameSize)
  }

  // MARK: - The sides

  /** What the names have to share the map with. */
  public struct Around {
    /** The whole map: a name must not leave it. */
    public var screen: Rect
    /** The sheet over the map: along the bottom, or a column at the side on a short wide screen. */
    public var sheet: Rect?
    /** Below what floats at the top of the map (the ⋯ button, a trip's pill). */
    public var top: Double
    /** The destination's pins. */
    public var pins: [Point]
    /** The rings of the trip's stops, named or not, and of its start. */
    public var rings: [Point]
    /** The rider's own dot, which is drawn over names. */
    public var you: Point?

    public init(screen: Rect, sheet: Rect? = nil, top: Double = 0, pins: [Point] = [], rings: [Point] = [], you: Point? = nil) {
      self.screen = screen
      self.sheet = sheet
      self.top = top
      self.pins = pins
      self.rings = rings
      self.you = you
    }
  }

  /**
   * The sheet among the page's touch areas (`WireViewport.inputExclusionRects`): the first that reaches the bottom of the screen and is not
   * a mere button. While the sheet moves, its whole path follows it in the list and is passed over.
   */
  public static func sheet(among rects: [Rect], screen: Rect) -> Rect? {
    rects.first { $0.y1 >= screen.y1 - 1 && $0.x1 - $0.x0 > (screen.x1 - screen.x0) / 3 }
  }

  /** A name on a side: the box it fills there, and what speaks against it. */
  private struct Spot {
    let side: Side
    let box: Rect
    let cost: Double
  }

  /**
   * The sides for a mark's name that are clear of `taken` and leave it whole on the screen, first choice first. Better where no button
   * floats, off the rider's dot, not as near another ring as its own, where it would read as that stop's name, and near its own.
   */
  private static func spots(_ m: Mark, _ around: Around, _ taken: [Rect]) -> [Spot] {
    let (w, h) = size(of: m.name)
    let others = around.rings.filter { hypot($0.x - m.at.x, $0.y - m.at.y) > dotRadius * 2 }
    let you = around.you.map { Rect(x0: $0.x, y0: $0.y, x1: $0.x, y1: $0.y).grown(dotRadius) }
    let s = around.screen
    return all.enumerated().compactMap { k, side in
      let box = side.box(at: m.at, width: w, height: h)
      guard box.x0 >= s.x0 + edge, box.x1 <= s.x1 - edge, box.y0 >= s.y0 + edge, box.y1 <= s.y1 - edge else { return nil }
      let padded = box.grown(namePad)
      guard !taken.contains(where: padded.meets) else { return nil }
      let own = box.gap(to: m.at)
      var cost = max(0, around.top - box.y0)
      if let you, box.meets(you) { cost += 8 }
      cost += Double(others.filter { box.gap(to: $0) <= own }.count * 10)
      if k >= near.count { cost += 4 }
      return Spot(side: side, box: box, cost: cost)
    }
  }

  /**
   * A side for each name, clear of the sheet, the pins and the other names; nil (the name is not drawn) where it has none. Names are placed
   * with the trip's first and last stops first, and again with the fewest sides to choose from first, so one at the edge is not shut in by
   * a neighbour that could go anywhere: the order that names those two wins, then the one that names more, then the one with the better
   * sides.
   */
  public static func place(_ marks: [Mark], _ around: Around) -> [Side?] {
    let pins = around.pins.map { Rect(x0: $0.x - pinWidth / 2, y0: $0.y - pinHeight, x1: $0.x + pinWidth / 2, y1: $0.y).grown(pinPad) }
    let fixed = pins + (around.sheet.map { [$0] } ?? [])
    let isEnd = { (i: Int) in i == 0 || i == marks.count - 1 }
    let order = marks.indices.filter(isEnd) + marks.indices.filter { !isEnd($0) }

    func run(_ indices: [Int]) -> (sides: [Side?], named: Int, cost: Double) {
      var taken = fixed, sides = [Side?](repeating: nil, count: marks.count), named = 0, cost = 0.0
      for i in indices {
        var best: Spot?
        for s in spots(marks[i], around, taken) where s.cost < best?.cost ?? .infinity { best = s }
        guard let best else { continue }
        taken.append(best.box.grown(namePad))
        sides[i] = best.side
        named += isEnd(i) ? marks.count : 1 // an end counts for more than all between
        cost += best.cost
      }
      return (sides, named, cost)
    }

    let inOrder = run(order)
    if inOrder.cost == 0, !inOrder.sides.contains(where: { $0 == nil }) { return inOrder.sides }
    let choices = marks.map { spots($0, around, fixed).count }
    let tight = run(order.enumerated().sorted { (choices[$0.element], $0.offset) < (choices[$1.element], $1.offset) }.map(\.element))
    return tight.named > inOrder.named || (tight.named == inOrder.named && tight.cost < inOrder.cost) ? tight.sides : inOrder.sides
  }
}
