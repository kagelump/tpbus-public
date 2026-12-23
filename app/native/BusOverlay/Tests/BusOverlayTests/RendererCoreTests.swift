import Foundation
import XCTest
@testable import BusOverlay

final class RendererCoreTests: XCTestCase {
  private func makePath(gen: Int, id: String, offsetLon: Double = 0) -> WireMotionPath {
    WireMotionPath(
      ref: WirePathRef(generation: gen, id: id),
      points: [[121.5171 + offsetLon, 25.0478], [121.5180 + offsetLon, 25.0478]],
      cumulativeMetres: [0, 90]
    )
  }

  private func makeTrack(
    id: String,
    gen: Int,
    pathId: String,
    validUntil: Double = 1_800_000_090_000,
    correction: String = "continuous"
  ) -> WireVehicleTrack {
    WireVehicleTrack(
      id: id,
      label: "307",
      role: .focused,
      colorHex: "#ad480f",
      chipText: nil,
      passed: false,
      feedId: "tpe",
      validUntilEpochMs: validUntil,
      correction: correction,
      pathRef: WirePathRef(generation: gen, id: pathId),
      knots: [
        WireMotionKnot(atEpochMs: 1_800_000_000_000, distanceMetres: 10, speedMetresPerSecond: 8),
        WireMotionKnot(atEpochMs: 1_800_000_010_000, distanceMetres: 90, speedMetresPerSecond: 8),
      ],
      offsetMetres: nil,
      pointPosition: nil
    )
  }

  func testFleetStoreAtomicMissingPathRejectionAndResync() {
    let store = FleetStore(generation: 2, maxCachedPaths: 4)
    let track = makeTrack(id: "tpe:bus-1", gen: 2, pathId: "tpe:R307:0~0")

    // Tracks without paths → typed missingPath rejection
    XCTAssertEqual(store.commit(WireFleetState(paths: nil, tracks: [track])), .rejectedMissingPaths([WirePathRef(generation: 2, id: "tpe:R307:0~0")]))
    XCTAssertEqual(store.totalTrackCount, 0)

    // Resync with paths succeeds
    let path = makePath(gen: 2, id: "tpe:R307:0~0")
    XCTAssertEqual(store.commit(WireFleetState(paths: [path], tracks: [track])), .applied)
    XCTAssertEqual(store.totalTrackCount, 1)

    // Subsequent track-only update referencing cached path succeeds
    XCTAssertEqual(store.commit(WireFleetState(paths: nil, tracks: [track])), .applied)
  }

  func testTheFocusedBusCarriesItsRoadToTheNextBusLineUntilItPassesIt() {
    let store = FleetStore(generation: 1)
    var track = makeTrack(id: "tpe:b", gen: 1, pathId: "p")
    track.approachToMetres = 60
    XCTAssertEqual(store.commit(WireFleetState(paths: [makePath(gen: 1, id: "p")], tracks: [track])), .applied)
    let early = store.step(nowEpochMs: 1_800_000_000_000)[0]
    let link = try! XCTUnwrap(early.approachLink)
    XCTAssertEqual(link.count, 2) // the bus, then the line's start: no vertex between on this straight path
    XCTAssertEqual(link[0][0], early.lon, accuracy: 1e-9)
    XCTAssertEqual(link[1][0], 121.5171 + 0.0009 * 60 / 90, accuracy: 1e-7)
    // The bus is past it 10 s later (at 90 m): no link.
    XCTAssertNil(store.step(nowEpochMs: 1_800_000_010_000)[0].approachLink)
    XCTAssertNil(FleetStore.stretch(try! BusPath(BusPathWire(id: "q", lon: [0, 1, 2], lat: [0, 0, 0], cum: [0, 10, 20])), from: 12, to: 5))
    XCTAssertEqual(FleetStore.stretch(try! BusPath(BusPathWire(id: "q", lon: [0, 1, 2], lat: [0, 0, 0], cum: [0, 10, 20])), from: 5, to: 15)?.count, 3)
  }

  func testAMutedTrackIsEvaluatedMutedAndTheFlagDecodesWhenSent() throws {
    let store = FleetStore(generation: 1)
    var track = makeTrack(id: "tpe:b", gen: 1, pathId: "p")
    XCTAssertEqual(store.commit(WireFleetState(paths: [makePath(gen: 1, id: "p")], tracks: [track])), .applied)
    XCTAssertFalse(store.step(nowEpochMs: 1_800_000_000_000)[0].muted)
    track.muted = true
    XCTAssertEqual(store.commit(WireFleetState(paths: nil, tracks: [track])), .applied)
    XCTAssertTrue(store.step(nowEpochMs: 1_800_000_000_100)[0].muted)
    let decoded = try JSONDecoder().decode(WireVehicleTrack.self, from: JSONEncoder().encode(track))
    XCTAssertEqual(decoded.muted, true)
  }

  func testStretchAheadCutsThePathAroundTheBus() {
    let store = FleetStore(generation: 2)
    XCTAssertEqual(store.commit(WireFleetState(paths: [makePath(gen: 2, id: "p")], tracks: [makeTrack(id: "v", gen: 2, pathId: "p")])), .applied)
    _ = store.step(nowEpochMs: 1_800_000_005_000)
    let out = store.stretchesAhead(roles: [.focused], behindM: 10, aheadM: 20)
    XCTAssertEqual(out.count, 1)
    guard let st = out.first else { return }
    XCTAssertEqual(st.id, "v")
    XCTAssertEqual(st.points.count, 2) // both cut points fall inside the path's one segment
    let lon = { (m: Double) in 121.5171 + 0.0009 * m / 90 }
    XCTAssertEqual(st.points[0][0], lon(st.s - 10), accuracy: 1e-7)
    XCTAssertEqual(st.points[1][0], lon(st.s + 20), accuracy: 1e-7)
    XCTAssertTrue(store.stretchesAhead(roles: [.relevant, .context], behindM: 10, aheadM: 20).isEmpty, "only the asked roles")
    // Near the end the stretch stops at the path's last point.
    XCTAssertEqual(store.stretchesAhead(roles: [.focused], behindM: 0, aheadM: 500).first?.points.last?[0] ?? 0, 121.5180, accuracy: 1e-9)
  }

  func testCompactMotionDecodesToTheSameKnots() throws {
    let json = """
    {"id":"tpe:b1","label":"307","role":"focused","validUntilEpochMs":1800000090000,"correction":"continuous",
     "pathRef":{"generation":2,"id":"p"},"motion":{"at":1800000000000,"t":[0,4000,5000],"s":[10,30,400],"v":[5,5,0],"brk":[2]}}
    """
    let track = try JSONDecoder().decode(WireVehicleTrack.self, from: Data(json.utf8))
    XCTAssertNil(track.knots)
    XCTAssertEqual(track.motion?.knots, [
      WireMotionKnot(atEpochMs: 1_800_000_000_000, distanceMetres: 10, speedMetresPerSecond: 5),
      WireMotionKnot(atEpochMs: 1_800_000_004_000, distanceMetres: 30, speedMetresPerSecond: 5),
      WireMotionKnot(atEpochMs: 1_800_000_005_000, distanceMetres: 400, speedMetresPerSecond: 0, breakBefore: true),
    ])
    let store = FleetStore(generation: 2)
    XCTAssertEqual(store.commit(WireFleetState(paths: [makePath(gen: 2, id: "p")], tracks: [track])), .applied)
    XCTAssertEqual(store.totalTrackCount, 1)
    // Columns that disagree in length, or a break out of range, are an invalid payload.
    XCTAssertNil(WireCompactMotion(at: 0, t: [0, 1], s: [0], v: [0, 0]).knots)
    XCTAssertNil(WireCompactMotion(at: 0, t: [0, 1], s: [0, 1], v: [0, 0], brk: [2]).knots)
  }

  func testFleetStoreRejectsInPlacePathMutation() {
    let store = FleetStore(generation: 1)
    let p1 = makePath(gen: 1, id: "p~0", offsetLon: 0)
    let p1Mutated = makePath(gen: 1, id: "p~0", offsetLon: 0.002)
    XCTAssertEqual(store.commit(WireFleetState(paths: [p1], tracks: [])), .applied)
    XCTAssertEqual(store.commit(WireFleetState(paths: [p1Mutated], tracks: [])), .rejectedInvalidPayload)
  }

  func testFleetStoreBoundedRetentionWithActivePathPinning() {
    let store = FleetStore(generation: 1, maxCachedPaths: 3)
    let p0 = makePath(gen: 1, id: "p~0", offsetLon: 0)
    let p1 = makePath(gen: 1, id: "p~1", offsetLon: 0.001)
    let p2 = makePath(gen: 1, id: "p~2", offsetLon: 0.002)
    let p3 = makePath(gen: 1, id: "p~3", offsetLon: 0.003)
    let pinnedTrack = makeTrack(id: "tpe:pinned", gen: 1, pathId: "p~0")

    XCTAssertEqual(store.commit(WireFleetState(paths: [p0, p1, p2], tracks: [pinnedTrack])), .applied)
    XCTAssertEqual(store.commit(WireFleetState(paths: [p3], tracks: [pinnedTrack])), .applied)

    XCTAssertEqual(store.cachedPathCount, 3)
    XCTAssertTrue(store.cachedPathIds.contains("p~0"))
    XCTAssertTrue(store.cachedPathIds.contains("p~3"))
    XCTAssertFalse(store.cachedPathIds.contains("p~1"))
  }

  func testFleetStoreOffRouteAndLocalExpiryAndClockReanchor() {
    let store = FleetStore(generation: 1)
    let off = WireVehicleTrack(
      id: "tpe:off-1",
      label: "688",
      role: .focused,
      colorHex: "#26598f",
      chipText: "Next",
      passed: false,
      feedId: "tpe",
      validUntilEpochMs: 1_800_000_010_000,
      correction: "snap",
      pathRef: nil,
      knots: nil,
      offsetMetres: nil,
      pointPosition: WirePointPosition(coordinate: [121.5175, 25.0481], headingDeg: 90)
    )
    XCTAssertEqual(store.commit(WireFleetState(paths: nil, tracks: [off])), .applied)
    let before = store.step(nowEpochMs: 1_800_000_005_000)
    XCTAssertEqual(before.count, 1)
    XCTAssertTrue(before[0].isOffRoute)
    XCTAssertEqual(before[0].lon, 121.5175, accuracy: 1e-6)

    // Local expiry past validUntilEpochMs removes vehicle even without new bridge message
    let after = store.step(nowEpochMs: 1_800_000_015_000)
    XCTAssertEqual(after.count, 0)
  }

  func testAnchoredClockReanchorsCleanly() {
    var mono = 1000.0
    let clock = AnchoredClock(wallEpochMs: 500_000, monotonicMs: { mono })
    mono = 6000.0
    XCTAssertEqual(clock.nowEpochMs(), 505_000, accuracy: 0.01)
    clock.reanchor(wallEpochMs: 900_000)
    mono = 6500.0
    XCTAssertEqual(clock.nowEpochMs(), 900_500, accuracy: 0.01)
  }

  func testStyleConfigValidationClampingAndLKG() {
    final class MemStorage: StyleConfigStorage {
      var data: Data?
      func loadConfigData() -> Data? { data }
      func saveConfigData(_ data: Data) { self.data = data }
    }
    let storage = MemStorage()
    let mgr = StyleConfigManager(storage: storage)

    // Out-of-range valid preference gets clamped and saved as LKG
    let clampedCandidate = WireStyleConfig(
      schemaVersion: 1,
      configRevision: "ota-v2",
      appearance: StyleConfigDefaults.appearance,
      preferences: WireRenderingPreferences(
        schemaVersion: 1,
        focusedFleetHz: 99,
        contextFleetHz: 12,
        lowPowerFleetHz: 8,
        normalMaxFps: 120,
        lowPowerMaxFps: 60,
        maxCachedPaths: 1000
      )
    )
    let res1 = mgr.activate(clampedCandidate)
    XCTAssertTrue(res1.accepted)
    XCTAssertTrue(res1.clamped)
    XCTAssertEqual(res1.effective.preferences.focusedFleetHz, 30)
    XCTAssertEqual(res1.effective.preferences.normalMaxFps, 60)
    XCTAssertEqual(res1.effective.preferences.lowPowerMaxFps, 30)
    XCTAssertEqual(res1.effective.preferences.maxCachedPaths, 512)

    // Invalid schema is rejected atomically, retaining LKG "ota-v2"
    let bad = WireStyleConfig(
      schemaVersion: 99,
      configRevision: "bad",
      appearance: StyleConfigDefaults.appearance,
      preferences: StyleConfigDefaults.preferences
    )
    let res2 = mgr.activate(bad)
    XCTAssertFalse(res2.accepted)
    XCTAssertEqual(mgr.active.configRevision, "ota-v2")

    // Fresh manager restores LKG from storage
    let mgr2 = StyleConfigManager(storage: storage)
    XCTAssertEqual(mgr2.active.configRevision, "ota-v2")
  }

  func testCameraCommandMachineOrderingAndIdempotency() {
    let machine = CameraCommandMachine(generation: 1, contextEpoch: 1)
    let cam = WireCameraAxes(center: [121.5171, 25.0478], zoom: 17, bearingDeg: 0, tilt: .flat)
    let cmd1 = WireCameraCommand(
      id: "c1",
      generation: 1,
      contextEpoch: 1,
      source: "smartFollow",
      target: WireCameraTarget(kind: "axes", axes: WirePartialCameraAxes(center: nil, zoom: 17.5, bearingDeg: nil, tilt: .tilted), targets: nil, constraints: nil),
      framingInsets: nil,
      transition: WireCameraTransition(kind: "animate", durationMs: 600)
    )
    XCTAssertTrue(machine.enqueue(cmd1, currentCamera: cam).execute)
    // Duplicate ID is idempotent
    XCTAssertFalse(machine.enqueue(cmd1, currentCamera: cam).execute)

    // Gesture start precedes interrupted command terminal event
    let gEvents = machine.gestureUpdate(axes: [.center, .zoom], camera: cam)
    XCTAssertEqual(gEvents.map(\.kind), ["cameraGestureStarted", "cameraCommandEnded"])
    XCTAssertEqual(gEvents[1].outcome, .interrupted)
    XCTAssertEqual(machine.gestureEnded(camera: cam).map(\.kind), ["cameraGestureEnded"])

    // Context epoch advancement supersedes pending command
    let cmd2 = WireCameraCommand(
      id: "c2", generation: 1, contextEpoch: 1, source: "selection",
      target: cmd1.target, framingInsets: nil, transition: cmd1.transition
    )
    XCTAssertTrue(machine.enqueue(cmd2, currentCamera: cam).execute)
    let ctxEvents = machine.advanceContextEpoch(2, currentCamera: cam)
    XCTAssertEqual(ctxEvents.count, 1)
    XCTAssertEqual(ctxEvents[0].outcome, .superseded)
  }

  func testHitCandidateDeterministicSorting() {
    let sorted = HitCandidateSorter.sort([
      .map(lon: 121.5, lat: 25.0),
      .signal(id: "s1", distance: 1),
      .stop(placeId: "p2", locationId: "l2", distance: 4),
      .stop(placeId: "p1", locationId: "l1", distance: 4),
      .vehicle(id: "tpe:b", distance: 6),
      .vehicle(id: "tpe:a", distance: 2),
    ])
    XCTAssertEqual(sorted.map(\.kind), ["stop", "stop", "vehicle", "vehicle", "signal", "map"])
    XCTAssertEqual(sorted[0].placeId, "p1")
    XCTAssertEqual(sorted[2].id, "tpe:a")
  }

  func testSignalClockBinaryEvaluation() {
    let head = WireSignalHead(
      id: "sig-1",
      coordinate: [121.517, 25.047],
      bearingDeg: 90,
      phases: [
        WireSignalPhaseWindow(state: "green", validUntilEpochMs: 1_010_000),
        WireSignalPhaseWindow(state: "red", validUntilEpochMs: 1_040_000),
      ],
      showCountdown: true
    )
    let active = SignalClock.evaluate([head], at: 1_005_200)
    XCTAssertEqual(active.count, 1)
    XCTAssertEqual(active[0].state, "green")
    XCTAssertEqual(active[0].remainingSeconds, 5)
    XCTAssertTrue(SignalClock.evaluate([head], at: 1_050_000).isEmpty)
  }

  func testMatchesSharedMotionGoldenFixture() throws {
    let here = URL(fileURLWithPath: #filePath)
    let goldenURL = here
      .deletingLastPathComponent() // BusOverlayTests
      .deletingLastPathComponent() // Tests
      .deletingLastPathComponent() // BusOverlay
      .deletingLastPathComponent() // native
      .deletingLastPathComponent() // app
      .appendingPathComponent("tests/fixtures/renderer/motion-golden.json")
    let data = try Data(contentsOf: goldenURL)
    struct GoldenFile: Decodable {
      struct HermiteQuery: Decodable { let tMs: Double; let expectedS: Double; let expectedV: Double; let expectedEpoch: Int }
      struct HermiteCase: Decodable { let name: String; let at: Double; let t: [Double]; let s: [Double]; let v: [Double]; let brk: [Int]; let queries: [HermiteQuery] }
      struct SmootherStep: Decodable { let s: Double; let v: Double; let epoch: Int; let dtMs: Double; let expectedMinS: Double; let expectedMaxS: Double; let expectedFade: Double? }
      struct SmootherCase: Decodable { let name: String; let steps: [SmootherStep] }
      let hermiteCases: [HermiteCase]
      let smootherCases: [SmootherCase]
    }
    let fixture = try JSONDecoder().decode(GoldenFile.self, from: data)
    for c in fixture.hermiteCases {
      let tr = try BusTrack(at: c.at, t: c.t, s: c.s, v: c.v, brk: c.brk)
      for q in c.queries {
        let got = tr.at(q.tMs)
        XCTAssertEqual(got.s, q.expectedS, accuracy: 1e-4, "\(c.name)@\(q.tMs) s")
        XCTAssertEqual(got.v, q.expectedV, accuracy: 1e-4, "\(c.name)@\(q.tMs) v")
        XCTAssertEqual(got.epoch, q.expectedEpoch, "\(c.name)@\(q.tMs) epoch")
      }
    }
    for c in fixture.smootherCases {
      var sm = BusSmoother()
      for st in c.steps {
        let s = sm.step(s: st.s, v: st.v, epoch: st.epoch, dtMs: st.dtMs)
        XCTAssertGreaterThanOrEqual(s, st.expectedMinS, c.name)
        XCTAssertLessThanOrEqual(s, st.expectedMaxS, c.name)
        if let f = st.expectedFade { XCTAssertEqual(sm.fade, f, accuracy: 1e-4, c.name) }
      }
    }
  }

  // MARK: - v1 amendments (callouts, arrow lamps, framing watches)

  func testDecodesAmendedSceneAndValidatesItLikeTheTypeScriptContract() throws {
    let json = """
    {"context":{"routes":[],"stops":[],"highlights":[],"callouts":[{"id":"board:l1","kind":"boardingSide","anchor":[121.55,25.03],"text":"to Daan","colorIndex":1,"emphasis":"normal","priority":60,"leader":true,"target":{"kind":"stop","placeId":"p1","locationId":"l1"}}]},
     "signals":{"heads":[{"id":"d:1","coordinate":[121.55,25.03],"bearingDeg":90,"phases":[{"state":"amber","flashing":true,"validUntilEpochMs":2000}],"arrowLamps":[{"move":"L","windows":[{"on":true,"validUntilEpochMs":1500},{"on":false,"validUntilEpochMs":3000}]}],"emphasisMove":"L","placement":"kerbPost"}]},
     "watches":[{"id":"ride-bus-16","target":{"kind":"vehicle","id":"tpe:b1"},"marginPt":16}]}
    """
    let replace = try JSONDecoder().decode(WireSceneReplace.self, from: Data(json.utf8))
    XCTAssertEqual(replace.context?.callouts?.first?.target?.locationId, "l1")
    XCTAssertEqual(replace.watches?.first?.target.id, "tpe:b1")
    XCTAssertFalse(SceneValidation.invalidParts(replace))

    let active = SignalClock.evaluate(replace.signals!.heads, at: 1000)
    XCTAssertEqual(active.first?.flashing, true)
    XCTAssertEqual(active.first?.lamps.map(\.on), [true])
    XCTAssertEqual(active.first?.lookKey, "head-A---f-mL-k")
    XCTAssertEqual(SignalClock.evaluate(replace.signals!.heads, at: 1600).first?.lamps.map(\.on), [false])
    // The head changes look at the first lamp window end (1500), then the ball's (2000), then the lamp's last (3000), then never.
    XCTAssertEqual(SignalClock.nextChange(replace.signals!.heads, after: 1000), 1500)
    XCTAssertEqual(SignalClock.nextChange(replace.signals!.heads, after: 1500), 2000)
    XCTAssertEqual(SignalClock.nextChange(replace.signals!.heads, after: 2000), 3000)
    XCTAssertNil(SignalClock.nextChange(replace.signals!.heads, after: 3000))

    let badCallout = try JSONDecoder().decode(WireSceneReplace.self, from: Data(#"{"context":{"routes":[],"stops":[],"highlights":[],"callouts":[{"id":"x","kind":"boardingSide","anchor":[999,0],"text":"t","emphasis":"normal","priority":1,"leader":false}]}}"#.utf8))
    XCTAssertTrue(SceneValidation.invalidParts(badCallout))
    let dupLamp = try JSONDecoder().decode(WireSceneReplace.self, from: Data(#"{"signals":{"heads":[{"id":"d","coordinate":[121,25],"bearingDeg":0,"phases":[],"arrowLamps":[{"move":"S","windows":[]},{"move":"S","windows":[]}]}]}}"#.utf8))
    XCTAssertTrue(SceneValidation.invalidParts(dupLamp))
    let dupWatch = try JSONDecoder().decode(WireSceneReplace.self, from: Data(#"{"watches":[{"id":"w","target":{"kind":"point","coordinate":[121,25]},"marginPt":4},{"id":"w","target":{"kind":"point","coordinate":[121,25]},"marginPt":4}]}"#.utf8))
    XCTAssertTrue(SceneValidation.invalidParts(dupWatch))
  }

  func testFramingBandClampsTheMarginToAQuarterOfTheBand() {
    let insets = WireInsets(top: 100, right: 0, bottom: 300, left: 0)
    // 390 x 844 viewport: band 390 x 444. A 300 pt margin clamps to 97.5 x 111.
    XCTAssertTrue(SceneValidation.insideBand(x: 195, y: 322, width: 390, height: 844, insets: insets, marginPt: 300))
    XCTAssertFalse(SceneValidation.insideBand(x: 90, y: 322, width: 390, height: 844, insets: insets, marginPt: 300))
    XCTAssertFalse(SceneValidation.insideBand(x: 195, y: 600, width: 390, height: 844, insets: insets, marginPt: 0))
  }

  func testBikeStationsRankBelowStopsAndTheirStateDecodes() throws {
    // On the badge itself, the bike wins over a stop whose touch area overlaps it; off the badge, the stop wins.
    let onBadge = HitCandidateSorter.sort([.stop(placeId: "p", locationId: "l", distance: 8), .bikeStation(id: "TPE1", distance: 3), .map(lon: 121.5, lat: 25)])
    XCTAssertEqual(onBadge.map(\.kind), ["bikeStation", "stop", "map"])
    let onStop = HitCandidateSorter.sort([.bikeStation(id: "TPE1", distance: 9), .stop(placeId: "p", locationId: "l", distance: 2)])
    XCTAssertEqual(onStop.map(\.kind), ["stop", "bikeStation"])
    let nearBadge = HitCandidateSorter.sort([.bikeStation(id: "TPE1", distance: 14), .stop(placeId: "p", locationId: "l", distance: 18)])
    XCTAssertEqual(nearBadge.map(\.kind), ["stop", "bikeStation"])
    let tx = try JSONDecoder().decode(
      WireSceneTransaction.self,
      from: Data(#"{"generation":1,"revision":2,"replace":{"bikes":{"visible":true,"selectedId":"TPE1","label":"捷運市政府站\n28 柱"}}}"#.utf8)
    )
    XCTAssertEqual(tx.replace.bikes, WireBikeStationsState(visible: true, selectedId: "TPE1", label: "捷運市政府站\n28 柱"))
    XCTAssertEqual(tx.replace.partNames, ["bikes"])
    let hit = try JSONSerialization.jsonObject(with: JSONEncoder().encode(WireHitTarget.bikeStation(id: "TPE1", distance: 3))) as! [String: Any]
    XCTAssertEqual(hit["kind"] as? String, "bikeStation")
    XCTAssertEqual(hit["id"] as? String, "TPE1")
  }

  func testMetroLayerStateDecodesAndPicksOneSetOfLayers() throws {
    let tx = try JSONDecoder().decode(
      WireSceneTransaction.self,
      from: Data(#"{"generation":1,"revision":2,"replace":{"metro":{"visible":true,"dim":true}}}"#.utf8)
    )
    XCTAssertEqual(tx.replace.metro, WireMetroLayerState(visible: true, dim: true))
    XCTAssertEqual(tx.replace.partNames, ["metro"])
    let dim = WireMetroLayerState(visible: true, dim: true), full = WireMetroLayerState(visible: true), off = WireMetroLayerState(visible: false)
    XCTAssertTrue(dim.shows(layer: "metro-dim-line"))
    XCTAssertFalse(dim.shows(layer: "metro-line"))
    XCTAssertTrue(full.shows(layer: "metro-line"))
    XCTAssertFalse(full.shows(layer: "metro-dim-line"))
    XCTAssertFalse(off.shows(layer: "metro-line"))
    XCTAssertFalse(off.shows(layer: "metro-dim-line"))
    // the base map's own subway: only while ours is hidden
    XCTAssertTrue(off.shows(layer: "metro-base-road_transit_rail"))
    XCTAssertFalse(full.shows(layer: "metro-base-road_transit_rail"))
    XCTAssertFalse(dim.shows(layer: "metro-base-poi_r1"))
  }

  func testMetroSelectionDecodesAndShowsItsLayersWhileVisible() throws {
    let tx = try JSONDecoder().decode(
      WireSceneTransaction.self,
      from: Data(
        #"{"generation":1,"revision":3,"replace":{"metro":{"visible":true,"selected":{"at":[121.52,25.05],"name":"中山","exits":[{"at":[121.521,25.051],"label":"2","near":true},{"at":[121.519,25.049],"label":"M3"}]}}}}"#
          .utf8)
    )
    let sel = try XCTUnwrap(tx.replace.metro?.selected)
    XCTAssertEqual(sel.at, [121.52, 25.05])
    XCTAssertEqual(sel.name, "中山")
    let unnamed = try JSONDecoder().decode(WireMetroSelection.self, from: Data(#"{"at":[121.52,25.05],"exits":[]}"#.utf8))
    XCTAssertNil(unnamed.name) // a page from before the name
    XCTAssertEqual(sel.exits.map(\.label), ["2", "M3"])
    XCTAssertEqual(sel.exits.map(\.near), [true, nil])
    XCTAssertTrue(WireMetroLayerState(visible: true, dim: true).shows(layer: "metro-sel-ring"))
    XCTAssertFalse(WireMetroLayerState(visible: false).shows(layer: "metro-sel-exit"))
  }

  func testBikeCountsDecodeAndMalformedOnesAreRejected() throws {
    let tx = try JSONDecoder().decode(
      WireSceneTransaction.self,
      from: Data(#"{"generation":1,"revision":2,"replace":{"bikeCounts":{"ids":["TPE1","TPE2"],"n":[7,120],"tone":[0,9]}}}"#.utf8)
    )
    let c = try XCTUnwrap(tx.replace.bikeCounts)
    XCTAssertEqual(tx.replace.partNames, ["bikeCounts"])
    XCTAssertEqual(c.n.map(WireBikeCountsState.text), ["7", "99+"])
    XCTAssertEqual(c.tone.map(WireBikeCountsState.tone), [0, 0])
    XCTAssertFalse(SceneValidation.invalidParts(tx.replace))
    let uneven = try JSONDecoder().decode(
      WireSceneTransaction.self,
      from: Data(#"{"generation":1,"revision":2,"replace":{"bikeCounts":{"ids":["TPE1"],"n":[7,8],"tone":[0]}}}"#.utf8)
    )
    XCTAssertTrue(SceneValidation.invalidParts(uneven.replace))
  }

  func testCalloutsRankWithStopsAndCheckpointsCarryFramingData() throws {
    let sorted = HitCandidateSorter.sort([.callout(id: "board:l1", distance: 3), .vehicle(id: "tpe:a", distance: 9), .stop(placeId: "p", locationId: "l", distance: 5)])
    XCTAssertEqual(sorted.map(\.kind), ["callout", "stop", "vehicle"])
    let cp = WireCameraCheckpoint(
      contextEpoch: 2,
      axes: WireCameraAxes(center: [121.5, 25.0], zoom: 16, bearingDeg: 0, tilt: .flat),
      visibleBounds: WireGeoBounds(west: 121.49, south: 24.99, east: 121.51, north: 25.01),
      watches: [WireFramingWatchState(id: "ride-bus-28", inside: false)]
    )
    let ev = WireRendererEvent.cameraCommandEnded(generation: 1, contextEpoch: 2, commandId: "c", outcome: .completed, checkpoint: nil).with(checkpoint: cp)
    let out = try JSONSerialization.jsonObject(with: JSONEncoder().encode(ev)) as! [String: Any]
    let ocp = out["checkpoint"] as! [String: Any]
    XCTAssertNotNil(ocp["visibleBounds"])
    XCTAssertEqual((ocp["watches"] as! [[String: Any]]).first?["inside"] as? Bool, false)
    let changed = try JSONSerialization.jsonObject(with: JSONEncoder().encode(WireRendererEvent.framingWatchChanged(generation: 1, contextEpoch: 2, watch: WireFramingWatchState(id: "w", inside: true)))) as! [String: Any]
    XCTAssertEqual(changed["kind"] as? String, "framingWatchChanged")
    XCTAssertEqual((changed["watch"] as! [String: Any])["inside"] as? Bool, true)
  }
}
