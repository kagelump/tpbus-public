// The callout layer and the stop-marker collision obstacles, declared in the base style JSON before the map loads. MapLibre Native's
// Darwin API cannot set a data-driven `text-variable-anchor-offset` (its expression bridge has no JSON form for anchor/offset pairs), but
// its core style parser reads one directly, as GL JS does. Pure: JSON in, JSON out.
import Foundation

public enum CalloutStyle {
  public static let calloutSource = "tpbus-callouts"
  public static let stopSource = "tpbus-stops"
  public static let routeStopSource = "tpbus-route-stops"
  public static let calloutLayer = "tpbus-callout"
  public static let stopObstacleLayer = "tpbus-stop-obstacle"
  public static let routeStopObstacleLayer = "tpbus-route-stop-obstacle"

  public static let textSizePt = 11.0
  /** The pill's corner radius and stretch caps (pt): icon-text-fit stretches only between the caps, so they are the padding round the text. */
  public static let pillCap = 5.5
  /** The stop marker's radius at the zooms callouts show (pt): pills are placed to touch it. */
  public static let markerRadiusPt = 8.5

  /**
   * Compact outline pills touching their marker, chosen over alternatives on the Simulator stop view (#255): a gap between pill and marker
   * let a pill drift beside a sibling's marker and read as its; bare text with a glow was smaller but read as a place name, not a tappable
   * destination, and MapLibre's wide halos render ragged.
   */
  private static let gapPt = 2.0

  /** Prototype: a last ring of pill spots this far (pt) from the marker (CalloutRing `outerGapPt`); nil none. Set before `inject`. */
  public static var outerRingGapPt: Double?

  private static func ring(_ outward: Int) -> [Any] {
    let cs = CalloutRing.candidates(
      outward: outward, textSizePt: textSizePt, markerRadiusPt: markerRadiusPt, padX: pillCap, padY: pillCap, gapPt: gapPt,
      outerGapPt: outerRingGapPt
    )
    return ["literal", CalloutRing.styleArray(cs)]
  }

  private static func byZoom(_ stops: [(Double, Double)]) -> [Any] {
    ["interpolate", ["linear"], ["zoom"]] + stops.flatMap { [$0.0, $0.1] as [Any] }
  }

  /**
   * The layers, in placement order from the top: the obstacles first (an invisible copy of each marker's core, so no pill or stop name
   * hides a marker), then the callouts. Callout features carry `text`, `pill` (image), `filled`, `color` (#rrggbb), `emphasis`, `sortKey`
   * (lower places first) and `dir` (the outward octant, CalloutRing.outwardOctant; -1 none).
   */
  public static func layers() -> [[String: Any]] {
    var match: [Any] = ["match", ["get", "dir"]]
    for o in 0 ..< CalloutRing.octants { match += [o, ring(o)] }
    match.append(ring(CalloutRing.noPreference))
    let muted: [Any] = ["case", ["==", ["get", "emphasis"], "muted"], 0.6, 1.0]
    let callout: [String: Any] = [
      "id": calloutLayer,
      "type": "symbol",
      "source": calloutSource,
      "layout": [
        "text-field": ["get", "text"],
        "text-font": ["Noto Sans Bold"],
        "text-size": textSizePt,
        "text-max-width": 10,
        "text-line-height": 1.1,
        "text-justify": "auto",
        "text-padding": 2,
        "text-variable-anchor-offset": match,
        "text-pitch-alignment": "viewport",
        "text-rotation-alignment": "viewport",
        "icon-image": ["get", "pill"],
        "icon-text-fit": "both",
        "icon-text-fit-padding": [0, 0, 0, 0],
        "icon-pitch-alignment": "viewport",
        "icon-rotation-alignment": "viewport",
        "symbol-sort-key": ["get", "sortKey"],
      ] as [String: Any],
      "paint": [
        "text-color": ["case", ["==", ["get", "filled"], 1], "#ffffff", ["get", "color"]],
        "text-opacity": muted,
        "icon-opacity": muted,
      ] as [String: Any],
    ]
    func obstacle(_ id: String, _ source: String, _ k: Double, minzoom: Double) -> [String: Any] {
      [
        "id": id,
        "type": "symbol",
        "source": source,
        "minzoom": minzoom,
        "layout": [
          "icon-image": "tpbus-stop-sq",
          "icon-size": byZoom([(13, 0.55 * k), (15, 0.7 * k), (17, 0.85 * k), (19, 1.0 * k)]),
          "icon-allow-overlap": true,
          "icon-ignore-placement": false,
          "icon-padding": 0,
          "icon-pitch-alignment": "viewport",
        ] as [String: Any],
        "paint": ["icon-opacity": 0],
      ]
    }
    // The core only (about 7 pt): a pill may sit against a marker, never over its middle.
    // The city's stops are markers only from StopLOD.markerZoom (dots, which hold no label space, further out).
    return [callout, obstacle(stopObstacleLayer, stopSource, 0.4, minzoom: StopLOD.markerZoom),
            obstacle(routeStopObstacleLayer, routeStopSource, 0.35, minzoom: 13)]
  }

  /** The base style with the callout, stop and route-stop sources (empty GeoJSON) and `layers()` appended on top. Unparseable input is returned as is. */
  public static func inject(into styleJSON: String) -> String {
    guard let data = styleJSON.data(using: .utf8),
          var style = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    else { return styleJSON }
    var sources = style["sources"] as? [String: Any] ?? [:]
    for id in [calloutSource, stopSource, routeStopSource] where sources[id] == nil {
      sources[id] = ["type": "geojson", "data": ["type": "FeatureCollection", "features": [Any]()]]
    }
    style["sources"] = sources
    let ids = Set(layers().compactMap { $0["id"] as? String })
    let base = (style["layers"] as? [[String: Any]] ?? []).filter { !ids.contains($0["id"] as? String ?? "") }
    style["layers"] = base + layers()
    guard let out = try? JSONSerialization.data(withJSONObject: style), let json = String(data: out, encoding: .utf8) else { return styleJSON }
    return json
  }
}
