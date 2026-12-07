// Debug-only: what drawing the map and its buses costs, one `MAPDRAW` line every 5 s while anything moved (NSLog and the page console, so a
// device's line reaches the dev server log). Read with the bridge trace and InteractionProbe's NATIVE WINDOW: those cover one interaction,
// this the steady state (a still map with moving buses, a long pan). Process CPU covers every thread in the app (MapLibre's included) but
// not the system compositor, where the overlay's layers are composited.
#if DEBUG
  import Foundation
  import QuartzCore

  final class MapDrawProbe {
    static let shared = MapDrawProbe()
    /** Where the line also goes (the plugin: the page console). */
    var sink: ((String) -> Void)?
    /** Pills placed on screen and pills sent with an anchor on screen, sampled at each line. */
    var pills: (() -> (shown: Int, sent: Int))?
    private var timer: Timer?
    private var t0: CFTimeInterval = 0
    private var ru0 = rusage()
    private var ticks = 0, bodyRedraws = 0, busSum = 0, idles = 0
    private var project: [Double] = []
    private var frame: [Double] = []
    private var frameTimes: [CFTimeInterval] = []
    private var frameStart: CFTimeInterval = 0
    private var maskMs: [Double] = [], maskQueries = 0
    private var obstacleMs: [Double] = []
    private var obstacleLines = 0, obstaclePoints = 0

    func start() {
      reset()
      timer?.invalidate()
      let t = Timer(timeInterval: 5, repeats: true) { [weak self] _ in self?.flush() }
      RunLoop.main.add(t, forMode: .common)
      timer = t
    }

    /** The overlay advanced bus motion. */
    func noteTick() { ticks += 1 }
    /** A close-up bus body was re-rasterised (its shape on screen changed). */
    func noteBodyRedraw() { bodyRedraws += 1 }
    /** The overlay projected every bus (`ms` on the main thread). */
    func noteProject(ms: Double, buses: Int) {
      project.append(ms)
      busSum += buses
    }

    /** The stop view's lane chevrons re-tested which samples labels cover (`queries` rect queries). */
    func noteLaneMask(ms: Double, queries: Int) {
      maskMs.append(ms)
      maskQueries = queries
    }

    /** The path obstacles were rebuilt (labels avoid bus paths, prototype). */
    func noteObstacles(ms: Double, lines: Int, points: Int) {
      obstacleMs.append(ms)
      obstacleLines = lines
      obstaclePoints = points
    }

    /** MapLibre is about to render a frame on the main thread. */
    func noteMapFrameStart() { frameStart = CACurrentMediaTime() }
    /** It finished: main-thread time for the whole frame (placement, every layer's encoding). */
    func noteMapFrame() {
      let now = CACurrentMediaTime()
      if frameStart > 0 { frame.append((now - frameStart) * 1000) }
      frameStart = 0
      frameTimes.append(now)
    }

    /** MapLibre rendered a frame that needed no follow-up (no label fade or transition pending). */
    func noteIdle() { idles += 1 }

    private func reset() {
      t0 = CACurrentMediaTime()
      getrusage(RUSAGE_SELF, &ru0)
      ticks = 0; bodyRedraws = 0; busSum = 0; idles = 0
      project = []; frame = []; frameTimes = []; maskMs = []; obstacleMs = []
    }

    private static func q(_ xs: [Double], _ p: Double) -> Double {
      guard !xs.isEmpty else { return 0 }
      let s = xs.sorted()
      return s[min(s.count - 1, Int(p * Double(s.count)))]
    }

    private static func secs(_ t: timeval) -> Double { Double(t.tv_sec) + Double(t.tv_usec) / 1e6 }

    private func flush() {
      let wall = CACurrentMediaTime() - t0
      var ru = rusage()
      getrusage(RUSAGE_SELF, &ru)
      let cpu = (Self.secs(ru.ru_utime) - Self.secs(ru0.ru_utime) + Self.secs(ru.ru_stime) - Self.secs(ru0.ru_stime)) / max(wall, 0.001) * 100
      defer { reset() }
      guard ticks > 0 || !frame.isEmpty || !maskMs.isEmpty else { return }
      let pillCount: (shown: Int, sent: Int) = pills?() ?? (0, 0)
      let line = String(
        format: "[tpbus] MAPDRAW %.1fs cpu=%.1f%% | buses motion %.1f/s project %.1f/s p95=%.2f ms on-screen≈%d bodyRedraws=%d | map %.1f fps frame p50=%.2f p95=%.2f max=%.2f ms main=%.0f ms/s idle=%d | lane mask %d× max=%.1f ms queries=%d | obstacles %d× p95=%.2f ms lines=%d pts=%d | pills %d/%d",
        wall, cpu, Double(ticks) / wall, Double(project.count) / wall, Self.q(project, 0.95), project.isEmpty ? 0 : busSum / project.count,
        bodyRedraws, Double(frameTimes.count) / wall, Self.q(frame, 0.5), Self.q(frame, 0.95), frame.max() ?? 0, frame.reduce(0, +) / wall, idles,
        maskMs.count, maskMs.max() ?? 0, maskQueries, obstacleMs.count, Self.q(obstacleMs, 0.95), obstacleLines, obstaclePoints,
        pillCount.shown, pillCount.sent
      )
      NSLog("%@", line)
      sink?(line)
    }
  }
#endif
