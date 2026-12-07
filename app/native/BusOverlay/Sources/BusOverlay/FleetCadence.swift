import Foundation

/**
 * How often the transit overlay moves its buses while the map is at rest (owner, 2026-12-01): just often enough that the fastest bus on
 * screen moves at most `maxStepPt` per update. At rest the map itself draws nothing, so this rate is what keeps the screen busy. Far out,
 * or with the buses stopped, that is once a second; close in with buses moving, a few times a second, never above the profile's rate.
 * While the camera moves (a gesture, the ride's follow camera) and while a bus fades in or out, the profile's rate applies.
 */
public enum FleetCadence {
  /** The largest on-screen step (pt) a bus may take between two updates at rest. */
  public static let maxStepPt = 2.0
  /** The rates used (Hz): a few steps, so a bus speeding up or slowing down does not retune the display link every update. */
  public static let steps: [Double] = [1, 2, 4, 8, 12, 20, 30]
  /** How long after the last camera change the map counts as at rest (s). */
  public static let restAfterS = 0.5

  /**
   * The rate at rest for buses moving at most `fastestPtPerS` on screen (nil: not measured yet, so the profile's rate), capped at `cap`
   * (the profile's rate for this view) and never below 1.
   */
  public static func restHz(fastestPtPerS: Double?, cap: Double) -> Double {
    guard let v = fastestPtPerS else { return max(1, cap) }
    let need = v / maxStepPt
    let step = steps.first { $0 >= need - 1e-9 } ?? steps[steps.count - 1]
    return max(1, min(cap, step))
  }

  /**
   * The overlay's bus rate: `cap` (the profile's rate for this view) while the camera changed in the last `restAfterS`, a bus is followed
   * (the ride and remote follow ease their camera every 350 ms) or a bus on screen fades in or out; at rest, `restHz`.
   */
  public static func hz(
    cap: Double, secondsSinceCameraChange: Double, followingBus: Bool, fadingOnScreen: Bool, fastestPtPerS: Double?
  ) -> Double {
    let atRest = secondsSinceCameraChange >= restAfterS && !followingBus && !fadingOnScreen
    return atRest ? restHz(fastestPtPerS: fastestPtPerS, cap: cap) : cap
  }

  /**
   * Whether a display-link tick `sinceLastStepS` after the last step (both the link's own frame times) should step the buses at `hz`:
   * a display that cannot run the link as slowly as asked still steps only when one is due, with room for a late frame.
   */
  public static func stepDue(sinceLastStepS: Double, hz: Double) -> Bool {
    hz <= 0 || sinceLastStepS >= 0.75 / hz
  }

  /** The fastest on-screen speed (pt/s) between two updates' anchors `dt` seconds apart, over the buses drawn in both. */
  public static func fastestPtPerS(previous: [String: CGPoint], current: [String: CGPoint], dt: Double) -> Double? {
    guard dt > 0 else { return nil }
    var fastest = 0.0
    for (id, p) in current {
      guard let q = previous[id] else { continue }
      fastest = max(fastest, Double(hypot(p.x - q.x, p.y - q.y)) / dt)
    }
    return fastest
  }
}
