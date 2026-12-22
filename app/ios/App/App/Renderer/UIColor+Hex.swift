// Colours from the page's `#rrggbb` strings.
import UIKit

extension UIColor {
  /** `#rrggbb` (anything else is mid grey). */
  convenience init(hexString: String) {
    let hex = hexString.hasPrefix("#") ? String(hexString.dropFirst()) : hexString
    guard hex.count == 6, let v = UInt32(hex, radix: 16) else {
      self.init(white: 0.5, alpha: 1)
      return
    }
    self.init(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
  }
}
