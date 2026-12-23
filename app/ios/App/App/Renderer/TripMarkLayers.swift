// The journey planner's marks (contract §22; TripMarks in BusOverlay says what each is): a ring at the start, the stops the shown option
// uses, ringed in their ride's colour and named, and the red pin at the destination. The web map draws the same from
// backends/gl-js/plan-marks-layer.ts: keep sizes and colours alike. Also the trip's walking lines.
import BusOverlay
import CoreLocation
import MapLibre
import UIKit

enum TripMarkLayers {
  static let source = "tpbus-trip-marks"
  private static let pinImage = "tpbus-trip-pin"

  private static let ringSpaceImage = "tpbus-trip-ring-space"
  /** The room a ring takes among the labels, in points across. */
  private static let ringSpace: CGFloat = 18

  /** Adds the source and its layers, each through `add`, bottom first. */
  static func install(in style: MLNStyle, add: (MLNStyleLayer) -> Void) {
    let src = MLNShapeSource(identifier: source, shape: MLNShapeCollection(shapes: []), options: nil)
    style.addSource(src)
    style.setImage(pin(), forName: pinImage)

    let start = MLNCircleStyleLayer(identifier: "tpbus-trip-start", source: src)
    start.predicate = NSPredicate(format: "kind == 'planStart'")
    start.circleRadius = NSExpression(forConstantValue: 6)
    start.circleColor = NSExpression(forConstantValue: UIColor.white)
    start.circleStrokeColor = NSExpression(forConstantValue: UIColor(hexString: "#5b6670"))
    start.circleStrokeWidth = NSExpression(forConstantValue: 3)
    add(start)

    let stop = MLNCircleStyleLayer(identifier: "tpbus-trip-stop", source: src)
    stop.predicate = NSPredicate(format: "kind == 'planStop'")
    stop.circleRadius = NSExpression(forConstantValue: 5)
    stop.circleColor = NSExpression(forConstantValue: UIColor.white)
    stop.circleStrokeColor = NSExpression(format: "CAST(color, 'UIColor')")
    stop.circleStrokeWidth = NSExpression(forConstantValue: 3)
    add(stop)

    // A circle takes no room among the labels, so a clear image does. Below the names, which are placed first and may touch their own ring.
    style.setImage(UIGraphicsImageRenderer(size: CGSize(width: ringSpace, height: ringSpace)).image { _ in }, forName: ringSpaceImage)
    let space = MLNSymbolStyleLayer(identifier: "tpbus-trip-ring-space", source: src)
    space.predicate = NSPredicate(format: "kind != 'planDestination'")
    space.iconImageName = NSExpression(forConstantValue: ringSpaceImage)
    space.iconAllowsOverlap = NSExpression(forConstantValue: true)
    space.iconPadding = NSExpression(forConstantValue: 0)
    add(space)

    let name = MLNSymbolStyleLayer(identifier: "tpbus-trip-stop-label", source: src)
    name.predicate = NSPredicate(format: "kind == 'planStop'")
    name.text = NSExpression(forKeyPath: "name")
    name.textFontNames = NSExpression(forConstantValue: ["Noto Sans Bold"])
    name.textFontSize = NSExpression(forConstantValue: TripNameSides.nameSize)
    name.maximumTextWidth = NSExpression(forConstantValue: TripNameSides.nameMaxEm)
    name.textPadding = NSExpression(forConstantValue: TripNameSides.namePad)
    // The one side TripNames chose.
    name.textAnchor = NSExpression(forKeyPath: "anchor")
    name.textOffset = NSExpression(forKeyPath: "offset")
    name.textJustification = NSExpression(forConstantValue: "auto")
    name.symbolSortKey = NSExpression(forKeyPath: "order")
    name.textColor = NSExpression(forConstantValue: UIColor(hexString: "#26323a"))
    name.textHaloColor = NSExpression(forConstantValue: UIColor.white)
    name.textHaloWidth = NSExpression(forConstantValue: 1.8)
    add(name)

    let destination = MLNSymbolStyleLayer(identifier: "tpbus-trip-destination", source: src)
    destination.predicate = NSPredicate(format: "kind == 'planDestination'")
    destination.iconImageName = NSExpression(forConstantValue: pinImage)
    destination.iconAnchor = NSExpression(forConstantValue: "bottom")
    destination.iconAllowsOverlap = NSExpression(forConstantValue: true)
    add(destination)
  }

  /** A trip's walks (highlights with `walk`): grey dots, so they do not read as a ride (gl-scene.ts `plan-legs-walk`). */
  static func walks(source: MLNSource) -> MLNStyleLayer {
    let l = MLNLineStyleLayer(identifier: "tpbus-trip-walk", source: source)
    l.predicate = NSPredicate(format: "walk == 1")
    l.lineColor = NSExpression(forConstantValue: UIColor(hexString: "#5b6670"))
    l.lineWidth = NSExpression(forConstantValue: 3)
    l.lineDashPattern = NSExpression(forConstantValue: [0.5, 2])
    l.lineOpacity = NSExpression(format: "TERNARY(selected == 1, 0.9, 0.4)")
    l.lineCap = NSExpression(forConstantValue: "round")
    l.lineJoin = NSExpression(forConstantValue: "round")
    return l
  }

  /** The marks as map features, each name on the side `side` gives it; nil leaves the name out. */
  static func shapes(_ marks: [TripMark], side: (TripMark) -> TripNameSides.Side?) -> [MLNShape] {
    marks.map { m in
      let s = side(m), at = s ?? TripNameSides.first
      let f = MLNPointFeature()
      f.coordinate = CLLocationCoordinate2D(latitude: m.lat, longitude: m.lon)
      f.attributes = ["kind": m.kind, "name": s == nil ? "" : m.label, "anchor": at.anchor, "offset": [at.dx, at.dy], "color": m.colorHex, "order": m.order]
      return f
    }
  }

  /** The red pin, its tip at the image's bottom edge: the planner's To sign (a square with one sharp corner, turned). */
  private static func pin() -> UIImage {
    let size = CGSize(width: TripNameSides.pinWidth, height: TripNameSides.pinHeight)
    let pinRadius = CGFloat(TripNameSides.pinRadius), pinEdge = CGFloat(TripNameSides.pinEdge)
    return UIGraphicsImageRenderer(size: size).image { _ in
      let path = UIBezierPath(
        arcCenter: CGPoint(x: size.width / 2, y: pinEdge + pinRadius), radius: pinRadius, startAngle: 3 * .pi / 4, endAngle: .pi / 4, clockwise: true)
      path.addLine(to: CGPoint(x: size.width / 2, y: size.height))
      path.close()
      path.lineJoinStyle = .round
      path.lineWidth = pinEdge * 2
      UIColor.white.setStroke()
      path.stroke()
      UIColor(hexString: "#c9372c").setFill()
      path.fill()
    }
  }
}
