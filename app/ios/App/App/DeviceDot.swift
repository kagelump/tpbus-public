// The device fix behind the native map's rider dot, and the moment it stops being live. Core Location says nothing when fixes stop
// coming, so a timer asks for the repaint that turns the dot grey. The age rule is LocationPolicy.liveDot (tested there).
import CoreLocation
import Foundation

final class DeviceDot {
  private(set) var fix: CLLocation?
  private var timer: Timer?

  /** Old, or no fix of its own yet: until then the dot sits where the page last had the phone, which may be hours old. */
  var isStale: Bool { LocationPolicy.liveDotRemaining(fix?.timestamp, now: Date()) <= 0 }

  /** Main queue. `onStale` runs once if no newer fix comes in time. */
  func accept(_ fix: CLLocation, onStale: @escaping () -> Void) {
    self.fix = fix
    timer?.invalidate()
    let left = LocationPolicy.liveDotRemaining(fix.timestamp, now: Date())
    timer = left > 0 ? Timer.scheduledTimer(withTimeInterval: left + 0.05, repeats: false) { _ in onStale() } : nil
  }

  deinit { timer?.invalidate() }
}
