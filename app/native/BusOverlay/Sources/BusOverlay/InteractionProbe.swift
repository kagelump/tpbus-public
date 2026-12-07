// Debug-only: what the native renderer does around one interaction (a stop open, a close, a route), logged as one line 2.5 s after the
// first context change: presented frame gaps, bridge traffic by part, time spent decoding and applying it, events sent back, content
// inset changes, and the map sources replaced (`writes id=count(features in the last write)`). The web view's own probes (perf.ts
// WINDOW) cannot see any of this. The line goes to NSLog and to `sink` (the plugin prints it in the page console, so a device's line
// reaches the dev server log beside the page's BRIDGE window).
#if DEBUG
import Foundation
import QuartzCore

public final class InteractionProbe {
  public static let shared = InteractionProbe()
  private var start: CFTimeInterval = 0
  private var open = false
  private var lastFrame: CFTimeInterval = 0
  private var gaps: [Double] = []
  private var parts: [String: Int] = [:]
  private var applyMs: [String: Double] = [:]
  private var decodeMs = 0.0
  private var decodeBytes = 0
  private var eventsOut: [String: Int] = [:]
  private var cameraCommands = 0
  private var insetChanges = 0
  private var maxApply = 0.0
  private var sourceWrites = SourceWrites()
  /** Where the summary line also goes (the plugin: the page console). */
  public var sink: ((String) -> Void)?

  /** A transaction carrying `parts` is about to apply: a context change opens a window first, so its own source writes count. */
  public func willApply(parts names: [String]) {
    if !open, names.contains("context") { begin() }
  }

  /** A transaction carrying `parts` was applied; a context change opens a window if none is open. */
  public func noteUpdate(parts names: [String], ms: Double) {
    if !open, names.contains("context") { begin() }
    guard open else { return }
    let key = names.sorted().joined(separator: "+")
    parts[key, default: 0] += 1
    applyMs[key, default: 0] += ms
    maxApply = max(maxApply, ms)
  }

  public func noteDecode(ms: Double, bytes: Int) {
    guard open else { return }
    decodeMs += ms
    decodeBytes += bytes
  }

  /** A map source was replaced (NativeRendererController.writeSource). */
  public func noteSourceWrite(_ source: String, features: Int) { if open { sourceWrites.note(source, features: features) } }

  public func noteEvent(_ kind: String) { if open { eventsOut[kind, default: 0] += 1 } }
  public func noteCamera() { if open { cameraCommands += 1 } }
  public func noteInset() { if open { insetChanges += 1 } }

  public func noteFrame() {
    let now = CACurrentMediaTime()
    // MapLibre draws on demand: a gap over 500 ms is an idle map, not a hitch.
    if open, lastFrame > 0, now - lastFrame < 0.5 { gaps.append((now - lastFrame) * 1000) }
    lastFrame = now
  }

  private func begin() {
    open = true
    start = CACurrentMediaTime()
    gaps = []
    parts = [:]
    applyMs = [:]
    decodeMs = 0
    decodeBytes = 0
    eventsOut = [:]
    cameraCommands = 0
    insetChanges = 0
    maxApply = 0
    sourceWrites.reset()
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in self?.finish() }
  }

  private func finish() {
    open = false
    let sorted = gaps.sorted()
    let p = { (q: Double) -> Double in sorted.isEmpty ? 0 : sorted[min(sorted.count - 1, Int(q * Double(sorted.count)))] }
    let fmt = { (d: [String: Double]) in d.map { "\($0.key)=\(Int($0.value.rounded()))" }.sorted().joined(separator: " ") }
    let cnt = { (d: [String: Int]) in d.map { "\($0.key)×\($0.value)" }.sorted().joined(separator: " ") }
    let line = String(
      format: "[tpbus] NATIVE WINDOW frames=%d p50=%.0f p95=%.0f max=%.0f slow(>34ms)=%d | tx %@ | applyMs %@ maxApply=%.1f | decode %.0f ms %d KB | camera=%d insets=%d | out %@ | writes %@",
      gaps.count, p(0.5), p(0.95), sorted.last ?? 0, gaps.filter { $0 > 34 }.count, cnt(parts), fmt(applyMs), maxApply, decodeMs,
      decodeBytes / 1024, cameraCommands, insetChanges, cnt(eventsOut), sourceWrites.summary
    )
    NSLog("%@", line)
    sink?(line)
  }
}
#endif
