// The MRT layer on the native map (contract §21). Its layers come in the base style the page compiled (`metro-…`), so nothing is styled
// here: this puts them where the web map has them among the app's own layers (backends/gl-js/metro-layer.ts), switches the set that shows,
// and writes the open station into the `metro-sel` source.
import BusOverlay
import CoreLocation
import MapLibre
import UIKit

final class MetroLayers {
  /** The app's layers the MRT's go among, bottom to top. */
  struct Neighbours {
    /** The city's stop names: the station discs and plain names go just under them, over the stops' markers. */
    let stopNames: String
    /** The first layer of the active stops (the card in view's): the interchange and terminus names go just under it. */
    let activeStops: String
    /** The first layer of the open route's stops: the open station's ring, name and exits go just under it. */
    let routeStops: String
  }

  static let selectionSource = "metro-sel"
  private static let ringSpaceLayer = "tpbus-metro-ring-space"
  /** The open station's ring across, its edge included (core/metro-style.ts `metro-sel-ring`), by zoom. */
  private static let ringAcross: [NSNumber: NSNumber] = [11: 18, 13: 21, 15: 25, 17: 30, 18: 31]

  /** What the `metro-sel` source holds, and whether it was written on this style (a new style starts it empty). */
  private var written: WireMetroSelection?
  private var fresh = false
  /** The name the free map's names leave out: the open station's, which has its own layer. */
  private var leftOut: String?

  /**
   * On a new style, once the app's own layers are in. In the base style the MRT's layers lie under all of those, and MapLibre places the
   * labels of the top layer first: a station's name then went wherever the stops' markers and names left room, or nowhere. The order from
   * here on, most important first: the open station's exits, its name and ring, the active stop's name, interchange and terminus names, the
   * city's stop names, other station names.
   */
  func install(in style: MLNStyle, among n: Neighbours) {
    written = nil
    fresh = false
    leftOut = nil
    guard style.source(withIdentifier: Self.selectionSource) != nil else { return } // a style without the MRT
    move(["metro-station", "metro-xfer", "metro-name"], under: n.stopNames, in: style)
    move(["metro-name-end", "metro-name-xfer", "metro-dim-name-xfer"], under: n.activeStops, in: style)
    move(["metro-sel-ring", "metro-sel-exit"], under: n.routeStops, in: style)
    addRingSpace(to: style, under: n.routeStops)
    move(["metro-sel-name", "metro-sel-exit-label"], under: n.routeStops, in: style)
  }

  private func move(_ ids: [String], under above: String, in style: MLNStyle) {
    guard let top = style.layer(withIdentifier: above) else { return }
    for id in ids {
      guard let layer = style.layer(withIdentifier: id) else { continue }
      style.removeLayer(layer)
      style.insertLayer(layer, below: top)
    }
  }

  /** A circle takes no room among the labels, so a clear image the size of the ring does: a stop's name moves off it. Under the open
   *  station's name, which is placed first and may touch its own ring. */
  private func addRingSpace(to style: MLNStyle, under above: String) {
    guard let top = style.layer(withIdentifier: above), let source = style.source(withIdentifier: Self.selectionSource) else { return }
    let side: CGFloat = 32
    style.setImage(UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { _ in }, forName: Self.ringSpaceLayer)
    let space = MLNSymbolStyleLayer(identifier: Self.ringSpaceLayer, source: source)
    space.predicate = NSPredicate(format: "k == 'ring'")
    space.iconImageName = NSExpression(forConstantValue: Self.ringSpaceLayer)
    space.iconScale = NSExpression(
      forMLNInterpolating: .zoomLevelVariable, curveType: .linear, parameters: nil,
      stops: NSExpression(forConstantValue: Self.ringAcross.mapValues { NSNumber(value: $0.doubleValue / Double(side)) }))
    space.iconAllowsOverlap = NSExpression(forConstantValue: true)
    space.iconPadding = NSExpression(forConstantValue: 0)
    style.insertLayer(space, below: top)
  }

  /** Shows the free map's set or the faint one, or neither (then the base map's own subway stand-ins, `metro-base-…`), and the open
   *  station. Without a `metro` part from the page the style's own visibility stands. `write`: the renderer's one way to fill a source. */
  func sync(_ state: WireMetroLayerState?, in style: MLNStyle, write: (String, [MLNShape]) -> Void) {
    guard let state else { return }
    for layer in style.layers where layer.identifier.hasPrefix("metro-") {
      let want = state.shows(layer: layer.identifier)
      if layer.isVisible != want { layer.isVisible = want }
    }
    let selection = state.visible ? state.selected : nil
    guard selection != written || !fresh else { return }
    written = selection
    fresh = true
    write(Self.selectionSource, Self.shapes(selection))
    let name = selection?.name
    guard name != leftOut else { return }
    leftOut = name
    // Written whole, not added to the style's own filter: reading a filter back as a predicate goes through MapLibre's expression parser.
    for (id, rank) in WireMetroLayerState.freeNameRanks {
      guard let layer = style.layer(withIdentifier: id) as? MLNSymbolStyleLayer else { continue }
      layer.predicate = name.map { NSPredicate(format: "name != nil AND rank == %d AND name != %@", rank, $0) }
        ?? NSPredicate(format: "name != nil AND rank == %d", rank)
    }
  }

  /** The open station's ring and exits as points (the page's `metro-sel-…` layers style them by `k`, `name`, `label` and `near`). */
  private static func shapes(_ sel: WireMetroSelection?) -> [MLNShape] {
    guard let sel, sel.at.count == 2 else { return [] }
    func point(_ at: [Double], _ attributes: [String: Any]) -> MLNPointFeature {
      let f = MLNPointFeature()
      f.coordinate = CLLocationCoordinate2D(latitude: at[1], longitude: at[0])
      f.attributes = attributes
      return f
    }
    var ring: [String: Any] = ["k": "ring"]
    if let name = sel.name, !name.isEmpty { ring["name"] = name }
    return [point(sel.at, ring)]
      + sel.exits.filter { $0.at.count == 2 }.map { point($0.at, ["k": "exit", "label": $0.label, "near": $0.near == true]) }
  }
}
