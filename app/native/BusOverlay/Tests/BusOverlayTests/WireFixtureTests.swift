import Foundation
import XCTest
@testable import BusOverlay

/// The shared wire fixtures: what NativeRendererClient sends, as recorded by app/tests/renderer-wire-fixtures.test.ts, decoded with
/// the same Codable types and checks the plugin and controller use (TPBusRendererPlugin's JSONDecoder, SceneValidation). A payload change
/// this decoder does not understand fails here. The Android JVM test (RendererWireFixtureTest.kt) reads the same files.
final class WireFixtureTests: XCTestCase {
  /// A renderer that holds no context, to merge a transaction's parts over.
  private static let empty = WireTransitContext(routes: [], stops: [], highlights: [])

  private struct Decoded {
    var initialize: WireInitializeRequest?
    var updates: [String: WireSceneTransaction] = [:]
    var cameras: [String: WireCameraCommand] = [:]
    var cancels: [String: String] = [:]
    var resume: WireSceneReplay?
  }

  private func decode(_ platform: String) throws -> Decoded {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent() // BusOverlayTests
      .deletingLastPathComponent() // Tests
      .deletingLastPathComponent() // BusOverlay
      .deletingLastPathComponent() // native
      .deletingLastPathComponent() // app
      .appendingPathComponent("tests/fixtures/renderer/wire/\(platform).json")
    let file = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    XCTAssertEqual(file["platform"] as? String, platform)
    let messages = try XCTUnwrap(file["messages"] as? [[String: Any]])
    let decoder = JSONDecoder()
    var out = Decoded()
    for m in messages {
      let name = try XCTUnwrap(m["name"] as? String)
      let data = try JSONSerialization.data(withJSONObject: try XCTUnwrap(m["payload"]))
      do {
        switch m["channel"] as? String {
        case "initialize":
          let req = try decoder.decode(WireInitializeRequest.self, from: data)
          XCTAssertEqual(req.protocolVersion, rendererProtocolVersion, name)
          XCTAssertTrue(req.initialCamera.isValid, name)
          out.initialize = req
        case "post":
          let msg = try decoder.decode(WireBridgeMessage.self, from: data)
          XCTAssertEqual(msg.protocolVersion, rendererProtocolVersion, name)
          switch msg.kind {
          case "update":
            let tx = try XCTUnwrap(msg.transaction, name)
            XCTAssertFalse(SceneValidation.invalidParts(tx.replace), "\(platform) \(name) fails SceneValidation")
            for track in tx.replace.fleet?.tracks ?? [] where track.pathRef != nil {
              XCTAssertNotNil(track.knots ?? track.motion?.knots, "\(name): \(track.id) has no readable knots")
            }
            out.updates[name] = tx
          case "requestCamera": out.cameras[name] = try XCTUnwrap(msg.command, name)
          case "cancelCamera": out.cancels[name] = try XCTUnwrap(msg.cancelCommandId, name)
          default: XCTFail("\(name): unknown kind \(msg.kind)")
          }
        case "resume":
          out.resume = try decoder.decode(WireSceneReplay.self, from: data)
        default:
          XCTFail("\(name): unknown channel")
        }
      } catch {
        XCTFail("\(platform) fixture message '\(name)' does not decode: \(error)")
      }
    }
    return out
  }

  func testEveryMessageDecodesOnBothPlatforms() throws {
    for platform in ["ios", "android"] {
      let d = try decode(platform)
      XCTAssertNotNil(d.initialize?.styleConfig, platform)
      XCTAssertEqual(d.updates.count, 8, platform)
      XCTAssertEqual(d.cameras.count, 2, platform)
      XCTAssertEqual(d.cancels["cancelCamera"], "cam-2", platform)
      XCTAssertEqual(d.resume?.snapshot.contextEpoch, 3, platform)
    }
  }

  func testIosWireCarriesShapeReferencesAndKnotColumns() throws {
    let d = try decode("ios")
    let route = try XCTUnwrap(d.updates["update.context.stopOpen"]?.replace.context?.routes?.first)
    XCTAssertTrue(route.points.isEmpty)
    XCTAssertEqual(route.shape, WireRouteShapeRef(key: "tpe:R307:0", token: "a1b2c3d4", fromVertex: 3, toVertex: 5))
    let fleet = try XCTUnwrap(d.updates["update.fleet"]?.replace.fleet)
    XCTAssertEqual(fleet.paths?.map(\.points.count), [2, 0])
    XCTAssertEqual(fleet.paths?[1].shape, WireRoadShapeKey(key: "tpe:R307:0", token: "a1b2c3d4"))
    let bus = fleet.tracks[0]
    XCTAssertNil(bus.knots)
    let knots = try XCTUnwrap(bus.motion?.knots)
    XCTAssertEqual(knots.map { $0.atEpochMs - knots[0].atEpochMs }, [0, 4_000, 9_000])
    XCTAssertEqual(knots.map { $0.breakBefore ?? false }, [false, false, true])
    // Android's wire for the same scene: points and knot objects.
    let android = try XCTUnwrap(try decode("android").updates["update.fleet"]?.replace.fleet)
    XCTAssertEqual(android.paths?.map(\.points.count), [2, 3])
    XCTAssertEqual(android.tracks[0].knots, knots)
  }

  func testStopContextAndSideSwitch() throws {
    let d = try decode("ios")
    let open = try XCTUnwrap(d.updates["update.context.stopOpen"])
    XCTAssertEqual(open.contextEpoch, 2)
    let ctx = try XCTUnwrap(open.replace.context).merged(over: Self.empty)
    XCTAssertEqual(ctx.stops.map(\.role), [.focused, .relevant, .context])
    XCTAssertEqual(ctx.stops.map { $0.selected ?? false }, [true, false, false])
    XCTAssertEqual(ctx.stops.map(\.colorIndex), [0, 1, nil])
    XCTAssertEqual(ctx.stops[2].glow, true)
    XCTAssertEqual(ctx.highlights.map(\.kind), ["boardingArea", "lane", "approach", "bay", "island", "crossing"])
    XCTAssertEqual(ctx.highlights[1].towardStart, true)
    XCTAssertEqual(ctx.highlights[1].widthMetres, 3.2)
    let callouts = try XCTUnwrap(ctx.callouts)
    XCTAssertEqual(callouts.map(\.emphasis), ["selected", "normal", "muted"])
    XCTAssertEqual(callouts[0].target?.placeId, "tpe:P100")
    XCTAssertEqual(callouts[0].secondaryText, "To Taipei Zoo")
    XCTAssertNil(callouts[2].target)

    let switched = try XCTUnwrap(d.updates["update.context.sideSwitch"])
    XCTAssertNil(switched.contextEpoch) // emphasis moves within the same context epoch
    XCTAssertEqual(switched.replace.context?.stops?.map { $0.selected ?? false }, [false, true, false])
    XCTAssertEqual(switched.replace.context?.callouts?.map(\.emphasis), ["normal", "selected", "muted"])
    XCTAssertEqual(switched.replace.partNames, ["context"])

    let closed = try XCTUnwrap(d.updates["update.context.close"])
    XCTAssertEqual(closed.contextEpoch, 4)
    XCTAssertEqual(closed.replace.context?.stops?.isEmpty, true)
    XCTAssertEqual(closed.replace.context?.routeStops?.isEmpty, true)
    XCTAssertEqual(closed.replace.context?.callouts, []) // protocol 2: cleared with an empty list, never left out
  }

  func testRouteOccurrences() throws {
    let route = try XCTUnwrap(try decode("ios").updates["update.context.route"])
    XCTAssertEqual(route.contextEpoch, 3)
    let ctx = try XCTUnwrap(route.replace.context).merged(over: Self.empty)
    XCTAssertEqual(ctx.routes.map { $0.branch ?? false }, [false, true])
    XCTAssertEqual(ctx.stops, [])
    let occ = (ctx.routeStops ?? []).compactMap(\.routeOccurrence)
    XCTAssertEqual(occ.map(\.occurrence), [0, 1, 2])
    XCTAssertEqual(occ.map { $0.isSelected ?? false }, [true, false, false])
    XCTAssertEqual(occ.map { $0.isContext ?? false }, [false, true, false])
    XCTAssertEqual(occ.map { $0.isLoop ?? false }, [false, true, false])
    XCTAssertEqual(occ.map { $0.isTerminal ?? false }, [true, false, true])
    XCTAssertEqual(occ.map { $0.isRideDestination ?? false }, [false, false, true])
    let callouts = try XCTUnwrap(ctx.callouts)
    XCTAssertEqual(callouts.map(\.kind), ["routeStop", "terminus"])
    XCTAssertEqual(callouts.map { $0.target?.occurrence }, [1, 2])
    XCTAssertEqual(callouts[1].target?.routeId, "tpe:R307")
    XCTAssertEqual(ctx.highlights.map(\.kind), ["nextBus"])
  }

  func testRideAheadCarriesItsHighlightAlone() throws {
    // Protocol 2 (contract §19 C1): the route's stops and pills are left out, so the renderer keeps the ones it holds.
    let ahead = try XCTUnwrap(try decode("ios").updates["update.context.rideAhead"])
    let parts = try XCTUnwrap(ahead.replace.context)
    XCTAssertEqual(parts.highlights?.map(\.kind), ["approach"])
    XCTAssertEqual([parts.routes == nil, parts.stops == nil, parts.routeStops == nil, parts.callouts == nil], [true, true, true, true])
    let route = try XCTUnwrap(try decode("ios").updates["update.context.route"]?.replace.context).merged(over: Self.empty)
    XCTAssertEqual(parts.merged(over: route).routeStops, route.routeStops)
  }

  func testRouteStaysOpenWithoutItsLines() throws {
    let updates = try decode("ios").updates
    let route = try XCTUnwrap(updates["update.context.route"]?.replace.context).merged(over: Self.empty)
    XCTAssertTrue(route.routeOpen)
    // Following a bus hides the route's lines and keeps its stops: the city's stops stay off the map.
    let riding = WireContextReplace(routes: []).merged(over: route)
    XCTAssertEqual(riding.routes, [])
    XCTAssertTrue(riding.routeOpen)
    let closed = try XCTUnwrap(updates["update.context.close"]?.replace.context).merged(over: riding)
    XCTAssertFalse(closed.routeOpen)
    XCTAssertFalse(Self.empty.routeOpen)
  }

  func testFleetSignalsChromeAndCamera() throws {
    let d = try decode("ios")
    let fleet = try XCTUnwrap(d.updates["update.fleet"]?.replace.fleet)
    let bus = fleet.tracks[0]
    XCTAssertEqual(bus.approachToMetres, 74)
    XCTAssertEqual(bus.offsetMetres, [0.5, -1.5])
    XCTAssertEqual(bus.chipText, "2 分 · 2 min")
    XCTAssertNotNil(bus.lastReportEpochMs)
    XCTAssertEqual(fleet.tracks[1].muted, true)
    XCTAssertEqual(fleet.tracks[1].passed, true)
    XCTAssertEqual(fleet.tracks[2].pointPosition, WirePointPosition(coordinate: [121.5175, 25.0481], headingDeg: 85))

    let heads = try XCTUnwrap(d.updates["update.signals"]?.replace.signals?.heads)
    XCTAssertTrue(heads.allSatisfy(SceneValidation.validSignalHead))
    XCTAssertEqual(heads[0].phases.map(\.state), ["green", "amber", "red"])
    XCTAssertEqual(heads[0].showCountdown, true)
    XCTAssertEqual(heads[0].placement, "kerbPost")
    XCTAssertEqual(heads[0].emphasisMove, "S")
    XCTAssertEqual(heads[0].arrowLamps?.map(\.move), ["L", "S"])
    XCTAssertEqual(heads[1].phases[0].flashing, true)

    let chrome = try XCTUnwrap(d.updates["update.chrome"]?.replace)
    XCTAssertEqual(chrome.partNames, ["viewport", "basemap", "location", "interaction", "profile", "watches"])
    XCTAssertEqual(chrome.basemap?.stopTheme, "paper")
    XCTAssertEqual(chrome.profile?.labelsAvoidBusPaths, "near")
    XCTAssertEqual(chrome.interaction?.anchorGesturesToCenter, true)
    XCTAssertEqual(chrome.watches?.map(\.target.kind), ["vehicle", "point"])
    XCTAssertTrue(try XCTUnwrap(chrome.watches).allSatisfy(SceneValidation.validWatch))

    let axes = try XCTUnwrap(d.cameras["requestCamera.axes"])
    XCTAssertEqual(axes.target.axes?.tilt, .tilted)
    XCTAssertEqual(axes.transition.durationMs, 650)
    XCTAssertEqual(axes.framingInsets?.bottom, 420)
    let fit = try XCTUnwrap(d.cameras["requestCamera.fit"]?.target)
    XCTAssertEqual(fit.kind, "fit")
    XCTAssertEqual(fit.targets?.map(\.priority), ["required", "preferred"])
    XCTAssertEqual(fit.constraints?.mutableAxes, [.center, .zoom])
    XCTAssertEqual(fit.constraints?.marginPt, 24)
  }
}
