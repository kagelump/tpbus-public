@testable import BusOverlay
import XCTest

/// The shared native wire fixtures: the payloads NativeRendererClient sends, committed by tests/renderer-wire-contract.test.ts in
/// app/tests/fixtures/renderer/wire-contract/ and decoded here as TPBusRendererPlugin decodes them. RendererWireContractTest.kt reads the same files.
/// A key the TypeScript side sends that these types do not read fails here, unless `ignored` names it with the reason.
final class WireContractTests: XCTestCase {
  private static let dir = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("tests/fixtures/renderer/wire-contract")

  /// Keys the iOS renderer receives and deliberately does not decode (path with `[]` for array items).
  private static let ignored: [String: String] = [:]

  /// A renderer that holds no context, to merge a transaction's parts over.
  private static let empty = WireTransitContext(routes: [], stops: [], highlights: [])

  private struct Manifest: Decodable {
    struct Entry: Decodable {
      let file: String
      let entry: String
      let expect: String
      let rejectedBy: [String]?
    }

    let protocolVersion: Int
    let fixtures: [Entry]
  }

  private func manifest() throws -> Manifest {
    try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: Self.dir.appendingPathComponent("manifest.json")))
  }

  private func data(_ file: String) throws -> Data {
    try Data(contentsOf: Self.dir.appendingPathComponent(file))
  }

  /// The fleet store as NativeRendererController holds it after initialize: the initialize fixture's paths and tracks committed.
  private func seededFleet() throws -> FleetStore {
    let request = try JSONDecoder().decode(WireInitializeRequest.self, from: data("initialize.json"))
    let store = FleetStore(generation: request.generation)
    XCTAssertEqual(store.commit(request.initialScene.fleet), .applied)
    return store
  }

  /// Whether NativeRendererController would commit this fleet. A path sent by road-shape reference alone is one the controller builds
  /// from its road shapes (`resolveShapePaths`); the fixtures send only paths initialize already gave in full, so the store holds them.
  private func fleetCommits(_ fleet: WireFleetState) -> Bool {
    guard let store = try? seededFleet() else { return false }
    let paths = fleet.paths.map { $0.filter { !($0.points.isEmpty && $0.shape != nil) } }
    return store.commit(WireFleetState(paths: paths, tracks: fleet.tracks)) == .applied
  }

  /// Decodes as the plugin does for that entry and validates as the controller does before applying, then re-encodes: what survives is
  /// what the iOS types read. Nil when the plugin or controller would refuse it (decode failure, invalidPayload, an undecodable command).
  private func roundTrip(_ entry: String, _ data: Data) -> Data? {
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()
    switch entry {
    case "initialize":
      guard let v = try? decoder.decode(WireInitializeRequest.self, from: data) else { return nil }
      if let pv = v.protocolVersion, pv != rendererProtocolVersion { return nil }
      return try? encoder.encode(v)
    case "submit":
      guard let v = try? decoder.decode(WireBridgeMessage.self, from: data), v.protocolVersion == rendererProtocolVersion else { return nil }
      if v.kind == "update" {
        guard let tx = v.transaction, !SceneValidation.invalidParts(tx.replace) else { return nil }
        if let fleet = tx.replace.fleet, !fleetCommits(fleet) { return nil }
      }
      if v.kind == "requestCamera", v.command == nil { return nil }
      return try? encoder.encode(v)
    case "resume":
      guard let v = try? decoder.decode(WireSceneReplay.self, from: data), fleetCommits(v.snapshot.fleet) else { return nil }
      return try? encoder.encode(v)
    case "applyStyleConfig":
      guard let v = try? decoder.decode(WireStyleConfig.self, from: data) else { return nil }
      return try? encoder.encode(v)
    default:
      XCTFail("unknown entry \(entry)")
      return nil
    }
  }

  /// Every key path in a JSON value, array items as `[]`.
  private func keyPaths(_ value: Any, _ prefix: String = "", into out: inout Set<String>) {
    if let o = value as? [String: Any] {
      for (k, v) in o {
        let p = prefix.isEmpty ? k : "\(prefix).\(k)"
        out.insert(p)
        keyPaths(v, p, into: &out)
      }
    } else if let a = value as? [Any] {
      for v in a { keyPaths(v, "\(prefix)[]", into: &out) }
    }
  }

  private func keyPaths(_ data: Data) throws -> Set<String> {
    var out = Set<String>()
    keyPaths(try JSONSerialization.jsonObject(with: data), into: &out)
    return out
  }

  func testTheFixturesAreThere() throws {
    let m = try manifest()
    XCTAssertEqual(m.protocolVersion, rendererProtocolVersion)
    XCTAssertGreaterThan(m.fixtures.filter { $0.expect == "accept" }.count, 10)
  }

  func testDecodesEveryValidFixtureAndReadsEveryKeyItIsSent() throws {
    var unread: [String: [String]] = [:]
    var used = Set<String>()
    for f in try manifest().fixtures where f.expect == "accept" {
      let raw = try data(f.file)
      guard let back = roundTrip(f.entry, raw) else {
        XCTFail("\(f.file): the iOS plugin would refuse it")
        continue
      }
      let sent = try keyPaths(raw)
      let read = try keyPaths(back)
      let missing = sent.subtracting(read).filter { Self.ignored[$0] == nil }.sorted()
      if !missing.isEmpty { unread[f.file] = missing }
      used.formUnion(sent.intersection(Self.ignored.keys))
    }
    XCTAssertEqual(unread, [:], "keys TypeScript sends that the iOS wire types drop: decode them or add them to `ignored` with the reason")
    XCTAssertEqual(Set(Self.ignored.keys).subtracting(used).sorted(), [], "`ignored` names keys no fixture sends any more")
  }

  func testRefusesEveryRejectFixtureMeantForIt() throws {
    for f in try manifest().fixtures where f.expect == "reject" {
      let refused = roundTrip(f.entry, try data(f.file)) == nil
      let meant = f.rejectedBy?.contains("ios") ?? true
      XCTAssertEqual(refused, meant, "\(f.file): \(meant ? "accepted" : "refused"); the manifest says iOS \(meant ? "refuses" : "accepts") it")
    }
  }

  func testDecodedValuesPerChannel() throws {
    let decoder = JSONDecoder()
    let stop = try decoder.decode(WireBridgeMessage.self, from: data("update-context-stop.json"))
    let context = try XCTUnwrap(stop.transaction?.replace.context).merged(over: Self.empty)
    XCTAssertEqual(stop.kind, "update")
    XCTAssertEqual(stop.transaction?.contextEpoch, 5)
    XCTAssertEqual(context.routes[0].points, [])
    XCTAssertEqual(context.routes[0].shape, WireRouteShapeRef(key: "tpe:R10443:0", token: "f75bcb7d", fromVertex: 0, toVertex: 2))
    XCTAssertEqual(context.stops.map(\.locationId), ["tpe:loc-2001", "tpe:loc-2002", "ntpc:loc-88"])
    XCTAssertEqual(context.stops[0].role, .focused)
    XCTAssertEqual(context.stops[0].selected, true)
    XCTAssertEqual(context.highlights.map(\.kind), ["boardingArea", "lane"])
    XCTAssertEqual(context.highlights[1].towardStart, true)
    XCTAssertEqual(context.callouts?.map(\.id), ["side:tpe:loc-2001", "side:tpe:loc-2002"])
    XCTAssertEqual(context.callouts?[0].target?.kind, "stop")

    let route = try decoder.decode(WireBridgeMessage.self, from: data("update-context-route.json"))
    XCTAssertEqual(route.transaction?.replace.context?.stops, [])
    let occurrences = try XCTUnwrap(route.transaction?.replace.context?.routeStops?.compactMap(\.routeOccurrence))
    XCTAssertEqual(occurrences.map(\.occurrence), [0, 1, 2])
    XCTAssertEqual(occurrences[1].isLoop, true)
    XCTAssertEqual(occurrences[1].isRideDestination, true)

    let close = try decoder.decode(WireBridgeMessage.self, from: data("update-context-close.json"))
    // Protocol 2 clears a part with an empty list; one left out is unchanged (contract §19 C1).
    let closed = try XCTUnwrap(close.transaction?.replace.context)
    XCTAssertEqual([closed.stops, closed.routeStops].map { $0?.count }, [0, 0])
    XCTAssertEqual(closed.callouts, [])
    let held = try XCTUnwrap(route.transaction?.replace.context).merged(over: context)
    let parts = try decoder.decode(WireBridgeMessage.self, from: data("update-context-parts.json"))
    let after = try XCTUnwrap(parts.transaction?.replace.context).merged(over: held)
    XCTAssertEqual(after.routeStops, held.routeStops)
    XCTAssertEqual(after.callouts, held.callouts)
    XCTAssertNotEqual(after.highlights, held.highlights)

    let fleet = try XCTUnwrap(try decoder.decode(WireBridgeMessage.self, from: data("update-fleet.json")).transaction?.replace.fleet)
    XCTAssertEqual(fleet.paths?[1].points, [])
    XCTAssertEqual(fleet.paths?[1].shape, WireRoadShapeKey(key: "tpe:R10443:0", token: "f75bcb7d"))
    let knots = try XCTUnwrap(fleet.tracks[0].motion?.knots)
    XCTAssertEqual(knots.map(\.distanceMetres), [10, 40, 52])
    XCTAssertEqual(knots.map(\.breakBefore), [nil, nil, true])
    XCTAssertEqual(knots[1].atEpochMs - knots[0].atEpochMs, 5_000)
    XCTAssertEqual(fleet.tracks[2].pointPosition?.headingDeg, 85)

    let fit = try XCTUnwrap(try decoder.decode(WireBridgeMessage.self, from: data("camera-fit.json")).command)
    XCTAssertEqual(fit.target.constraints?.zoomRange, WireZoomRange(min: 14, max: 18))
    XCTAssertEqual(fit.transition.durationMs, 450)
    let cancel = try decoder.decode(WireBridgeMessage.self, from: data("camera-cancel.json"))
    XCTAssertEqual(cancel.cancelCommandId, "cam-fit-1")

    let initialize = try decoder.decode(WireInitializeRequest.self, from: data("initialize.json"))
    XCTAssertEqual(initialize.generation, 3)
    XCTAssertNotNil(initialize.baseStyleJSON)
    XCTAssertEqual(initialize.initialScene.context.routes[0].points.count, 3)
  }
}
