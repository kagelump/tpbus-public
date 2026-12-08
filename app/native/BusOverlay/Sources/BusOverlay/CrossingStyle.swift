// Marked pedestrian crossings in the stop view (`crossing` highlights), drawn as the web map draws them (backends/gl-js/map-adapter.ts
// `zebra`): a dashed line along the crossing, as wide as a zebra stripe is long, so its dashes read as the stripes. Pure: the app's
// MapLibre layer reads it.
import Foundation

public enum CrossingStyle {
  /** The stripes' length across the crossing in metres: the line's width (the web map's `wPx(3.6)`). */
  public static let widthM = 3.6
  /** Stripe and gap along the crossing, in line widths (`line-dasharray`). Butt caps keep the stripes apart. */
  public static let dash: [Double] = [0.25, 0.25]
  /** The web map's `0.92 * stylized`: crossings are sent only while a place is open, where the stop view is fully stylized. */
  public static let opacity = 0.92
  /**
   * The sage theme's zebra colour (src/core/theme.ts `marks.zebra`), drawn until the page sends the map theme's own with the base map's
   * colours (src/renderers/native-theme-paints.ts).
   */
  public static let defaultHex = "#fbfaf2"
  /** Zoom stops for the width, as the web map's `wPx`. */
  public static let zooms: [Double] = [14, 16, 17, 18, 19, 20, 22]

  /** The line width in points at each of `zooms`: `widthM` on the ground at Taipei's latitude. */
  public static func widthStops() -> [Double: Double] {
    Dictionary(uniqueKeysWithValues: zooms.map { ($0, LaneStyle.metresToPt(widthM, zoom: $0)) })
  }
}
