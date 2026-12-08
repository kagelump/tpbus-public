// The selected side's marching lane chevrons, drawn above the map (below the buses) instead of as a map symbol layer, as the web map does
// (backends/gl-js/chevron-overlay.ts): a march step re-lays a few shape layers, and the map itself never redraws for it. The other sides' chevrons
// stand still, so the map draws them (NativeRendererController, `tpbus-lane-chev-still`). Positions come from the lane
// samples projected once per camera change; between camera changes a march step only re-interpolates them. Geometry is LaneStyle
// (BusOverlay), a port of src/core/chevrons.ts.
import BusOverlay
import MapLibre
import QuartzCore
import UIKit

final class LaneChevronView: UIView {
  struct LaneInput: Equatable {
    let colorIndex: Int
    let selected: Bool
    let towardStart: Bool
    let points: [[Double]]
  }

  private struct Lane {
    let input: LaneInput
    let samples: LaneStyle.Samples
    var cx: [Double], cy: [Double], lx: [Double], ly: [Double], rx: [Double], ry: [Double]
    /** Samples a map label covers (a pill, a stop name or marker): no chevron is drawn there. Geographic, so it holds while panning. */
    var covered: [Bool]
  }

  /** The lanes are resampled this often (metres): the straight screen-space lerp between samples matches projecting each point. */
  private static let stepM = 4.0
  private static let marchInterval = LaneStyle.marchIntervalS

  private weak var map: MLNMapView?
  private let palette: [UIColor]
  private var inputs: [LaneInput] = []
  private var lanes: [Lane] = []
  private var phase = 0.0
  private var stale = true
  private var wingM = -1.0
  /** Labels may have moved since the mask was taken: re-test when the map is next idle. */
  private var maskDirty = false
  private var timer: Timer?
  private var lastTick: CFTimeInterval = 0
  /** One group per (colour, opacity step): a container fading its casing and colour fills as one shape. */
  private var groups: [String: (root: CALayer, casing: CAShapeLayer, color: CAShapeLayer)] = [:]

  /** TransitOverlayView turns the march off in low power, with Reduce Motion, while obscured, suspended or in the background. */
  var marchAllowed = true {
    didSet { if marchAllowed != oldValue { updateMarch() } }
  }

  init(map: MLNMapView, paletteHex: [String]) {
    self.map = map
    palette = paletteHex.map { UIColor(hexString: $0) }
    super.init(frame: map.bounds)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    autoresizingMask = [.flexibleWidth, .flexibleHeight]
  }

  @available(*, unavailable)
  required init?(coder _: NSCoder) { fatalError("init(coder:) not supported") }

  deinit { timer?.invalidate() }

  override func layoutSubviews() {
    super.layoutSubviews()
    stale = true
    draw()
  }

  /** The stop view's lanes (from the stop outwards); only the selected side's are drawn here. An empty list clears the chevrons. */
  func setLanes(_ all: [LaneInput]) {
    let next = all.filter(\.selected)
    guard next != inputs else { return }
    inputs = next
    lanes = next.filter { $0.points.count >= 2 }.map { input in
      let s = LaneStyle.densify(input.points, step: Self.stepM), z = [Double](repeating: .nan, count: s.count)
      return Lane(input: input, samples: s, cx: z, cy: z, lx: z, ly: z, rx: z, ry: z, covered: [Bool](repeating: false, count: s.count))
    }
    stale = true
    maskDirty = true
    draw()
    updateMarch()
  }

  /**
   * Whether a map label covers a screen rect (the renderer asks MapLibre where it placed its pills, stop names and markers). The
   * chevrons sit above the map, so without this they would draw over the labels; with it they stop short of them, as the web map's
   * chevrons stopped under its HTML pills.
   */
  var isCovered: ((CGRect) -> Bool)?

  /** The pills or labels may have moved (a callout change): re-test which samples they cover when the map is next idle. */
  func invalidateMask() {
    maskDirty = true
  }

  /**
   * MapLibre finished rendering with nothing left to animate, so label placement (and its fade) has settled: re-test which lane
   * samples labels cover, if anything could have moved them since the last test.
   */
  func mapDidBecomeIdle() {
    guard maskDirty else { return }
    refreshMask()
  }

  private func refreshMask() {
    guard let map, let isCovered, !lanes.isEmpty, window != nil else { return }
    maskDirty = false
    let t0 = CACurrentMediaTime()
    let dim = LaneStyle.shape(zoom: map.zoomLevel)
    if needsReprojection(dim) { reproject(half: dim.half) }
    let area = bounds.insetBy(dx: -20, dy: -20)
    var queries = 0
    for li in lanes.indices {
      let l = lanes[li]
      for i in 0 ..< l.samples.count {
        let p = CGPoint(x: l.cx[i], y: l.cy[i]), r = hypot(l.rx[i] - l.lx[i], l.ry[i] - l.ly[i]) / 2
        guard p.x.isFinite, p.y.isFinite, area.contains(p) else { lanes[li].covered[i] = false; continue }
        queries += 1
        lanes[li].covered[i] = isCovered(CGRect(x: p.x - r, y: p.y - r, width: 2 * r, height: 2 * r))
      }
    }
    #if DEBUG
      MapDrawProbe.shared.noteLaneMask(ms: (CACurrentMediaTime() - t0) * 1000, queries: queries)
    #endif
    draw()
  }

  /** The camera moved: re-project the lanes and redraw in this frame (zoom or rotation can move labels: re-test the mask at rest). */
  func cameraDidChange() {
    guard !lanes.isEmpty else { return }
    stale = true
    maskDirty = true
    draw()
  }

  private func needsReprojection(_ dim: LaneStyle.Shape) -> Bool {
    stale || abs(dim.half - wingM) > 1e-6
  }

  private func updateMarch() {
    let want = marchAllowed && !lanes.isEmpty
    if want, timer == nil {
      lastTick = CACurrentMediaTime()
      let t = Timer(timeInterval: Self.marchInterval, repeats: true) { [weak self] _ in self?.marchStep() }
      RunLoop.main.add(t, forMode: .common)
      timer = t
    } else if !want, let t = timer {
      t.invalidate()
      timer = nil
      phase = 0
      draw()
    }
  }

  private func marchStep() {
    guard let map else { return }
    let now = CACurrentMediaTime(), dt = min(2 * Self.marchInterval, now - lastTick)
    lastTick = now
    phase += dt * LaneStyle.marchMetresPerSecond(zoom: map.zoomLevel)
    draw()
  }

  private func reproject(half: Double) {
    guard let map else { return }
    func project(_ lon: Double, _ lat: Double) -> CGPoint {
      map.convert(CLLocationCoordinate2D(latitude: lat, longitude: lon), toPointTo: self)
    }
    for li in lanes.indices {
      let s = lanes[li].samples
      for i in 0 ..< s.count {
        let dl = s.nLon[i] * half, dt = s.nLat[i] * half
        let c = project(s.lon[i], s.lat[i]), l = project(s.lon[i] + dl, s.lat[i] + dt), r = project(s.lon[i] - dl, s.lat[i] - dt)
        lanes[li].cx[i] = Double(c.x); lanes[li].cy[i] = Double(c.y)
        lanes[li].lx[i] = Double(l.x); lanes[li].ly[i] = Double(l.y)
        lanes[li].rx[i] = Double(r.x); lanes[li].ry[i] = Double(r.y)
      }
    }
    wingM = half
    stale = false
  }

  private func draw() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    guard let map, !lanes.isEmpty else {
      for g in groups.values { g.root.isHidden = true }
      return
    }
    let zoom = map.zoomLevel, dim = LaneStyle.shape(zoom: zoom)
    if needsReprojection(dim) { reproject(half: dim.half) }
    let base = LaneStyle.opacity * LaneStyle.zoomStrength(zoom)
    var casing: [String: CGMutablePath] = [:], color: [String: CGMutablePath] = [:]
    for l in lanes {
      let s = l.samples, fwd = l.input.towardStart ? -1.0 : 1.0
      for slot in LaneStyle.slots(lengthM: s.length, phase: phase, towardStart: l.input.towardStart, selected: l.input.selected) {
        let a = slot.fade * base
        guard a >= 0.02 else { continue }
        let sTip = slot.s + fwd * dim.tip, sWing = slot.s - fwd * dim.back
        func at(_ xs: [Double], _ m: Double) -> Double? { LaneStyle.sample(xs, step: s.step, length: s.length, at: m) }
        guard let tx = at(l.cx, sTip), let ty = at(l.cy, sTip), let lx = at(l.lx, sWing), let ly = at(l.ly, sWing),
              let rx = at(l.rx, sWing), let ry = at(l.ry, sWing), tx.isFinite, lx.isFinite, rx.isFinite else { continue }
        let covered = { (m: Double) in l.covered[min(l.covered.count - 1, max(0, Int((m / s.step).rounded())))] }
        if covered(slot.s) || covered(sTip) || covered(sWing) { continue }
        let ptPerM = hypot(rx - lx, ry - ly) / (2 * dim.half)
        guard ptPerM > 0 else { continue }
        let chevron = CGMutablePath()
        chevron.move(to: CGPoint(x: lx, y: ly))
        chevron.addLine(to: CGPoint(x: tx, y: ty))
        chevron.addLine(to: CGPoint(x: rx, y: ry))
        // Opacity in tenths: one group per step, each faded as a whole (casing and colour together, so they never mix).
        let key = "\(l.input.colorIndex)/\(Int((a * 10).rounded()))"
        // CGMutablePath is a class: a `[key, default:]` read would add to a throwaway path, so store the group's paths first.
        let cp = casing[key] ?? CGMutablePath(), kp = color[key] ?? CGMutablePath()
        casing[key] = cp
        color[key] = kp
        cp.addPath(chevron.copy(strokingWithWidth: dim.casing * ptPerM, lineCap: .round, lineJoin: .round, miterLimit: 4))
        kp.addPath(chevron.copy(strokingWithWidth: dim.stroke * ptPerM, lineCap: .round, lineJoin: .round, miterLimit: 4))
      }
    }
    for (key, g) in groups where casing[key] == nil { g.root.isHidden = true }
    for (key, path) in casing {
      let parts = key.split(separator: "/"), ci = Int(parts[0]) ?? 0, step = Double(parts[1]) ?? 0
      let g = groups[key] ?? {
        let root = CALayer(), cs = CAShapeLayer(), cl = CAShapeLayer()
        cs.fillColor = UIColor(white: 1, alpha: LaneStyle.casingAlpha).cgColor
        cl.fillColor = palette[((ci % 5) + 5) % 5].cgColor
        root.addSublayer(cs)
        root.addSublayer(cl)
        root.frame = bounds
        layer.addSublayer(root)
        let made = (root: root, casing: cs, color: cl)
        groups[key] = made
        return made
      }()
      g.root.frame = bounds
      g.root.opacity = Float(step / 10)
      g.casing.path = path
      g.color.path = color[key]
      g.root.isHidden = false
    }
  }
}
