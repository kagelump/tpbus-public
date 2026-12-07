@testable import BusOverlay
import XCTest

final class BusTrackTests: XCTestCase {
  /** The golden track of app/tests/bus-track.test.ts: the Swift port must agree with trackAt there. */
  func testHermiteTrackMatchesTheReference() throws {
    let at = 1_000_000.0
    let tr = try BusTrack(at: at, t: [0, 4000, 10000, 14000, 20000], s: [0, 8, 50, 58, 58], v: [0, 4, 4, 0, 0])
    XCTAssertEqual(tr.at(at - 5).s, 0)
    XCTAssertEqual(tr.at(at + 2000).s, 2, accuracy: 1e-9)
    XCTAssertEqual(tr.at(at + 2000).v, 2, accuracy: 1e-9)
    XCTAssertEqual(tr.at(at + 7000).s, 29, accuracy: 1e-9)
    XCTAssertEqual(tr.at(at + 13000).s, 57.5, accuracy: 1e-9)
    XCTAssertEqual(tr.at(at + 16000).s, 58)
    XCTAssertEqual(tr.at(at + 25000).s, 58)
    XCTAssertEqual(tr.at(at + 25000).v, 0)
  }

  func testBreaksHoldThenJumpAndCountEpochs() throws {
    let tr = try BusTrack(at: 0, t: [0, 1000, 1000, 2000], s: [100, 110, 0, 10], v: [10, 10, 10, 10], brk: [2])
    XCTAssertEqual(tr.at(500).s, 105, accuracy: 1e-9)
    XCTAssertEqual(tr.at(500).epoch, 0)
    XCTAssertEqual(tr.at(1000).s, 0)
    XCTAssertEqual(tr.at(1000).epoch, 1)
    XCTAssertEqual(tr.at(1500).s, 5, accuracy: 1e-9)
    let gap = try BusTrack(at: 0, t: [0, 1000, 3000], s: [0, 10, 500], v: [10, 10, 10], brk: [2])
    XCTAssertEqual(gap.at(2000).s, 10)
    XCTAssertEqual(gap.at(2000).epoch, 0)
    XCTAssertEqual(gap.at(3500).epoch, 1)
    XCTAssertThrowsError(try BusTrack(at: 0, t: [0, 1], s: [0], v: [0]))
    XCTAssertThrowsError(try BusTrack(at: 0, t: [1, 0], s: [0, 0], v: [0, 0]))
  }

  func testDecodesTheWireMessages() throws {
    let paths = #"{"v":1,"kind":"paths","paths":[{"id":"p","lon":[121.5,121.5],"lat":[25,25.001],"cum":[0,111.32]}]}"#
    let tracks = ##"{"v":1,"kind":"tracks","at":5,"buses":[{"id":"tpe:A","path":"p","colour":"#2f73d1","fixT":2,"t":[0,1000],"s":[0,10],"v":[10,10],"brk":[1],"role":"next","off":[1,2]}]}"##
    let pm = try JSONDecoder().decode(BusPathsMessage.self, from: Data(paths.utf8))
    let tm = try JSONDecoder().decode(BusTracksMessage.self, from: Data(tracks.utf8))
    XCTAssertEqual(pm.paths[0].cum, [0, 111.32])
    XCTAssertEqual(tm.at, 5)
    XCTAssertNil(tm.bands)
    XCTAssertEqual(tm.buses[0].brk, [1])
    XCTAssertEqual(tm.buses[0].role, "next")
    XCTAssertEqual(BusStyle.rgb(tm.buses[0].colour), 0x2f73d1)
    XCTAssertEqual(BusStyle.rgb("red"), BusStyle.staleGrey)
  }

  func testPathPointsAndHeadings() throws {
    let p = try BusPath(BusPathWire(id: "p", lon: [121.5, 121.5, 121.501], lat: [25, 25.001, 25.001], cum: [0, 111.32, 212.2]))
    let a = p.point(at: 55.66)
    XCTAssertEqual(a.lat, 25.0005, accuracy: 1e-9)
    XCTAssertEqual(a.heading, 0, accuracy: 1e-9) // north
    XCTAssertEqual(p.point(at: 150).heading, 90, accuracy: 1e-6) // east
    XCTAssertEqual(p.point(at: -5).lat, 25) // clamped
    XCTAssertEqual(p.point(at: 1e9).lon, 121.501)
    let o = offsetCoordinate(lon: 121.5, lat: 25, east: 0, north: 111.32)
    XCTAssertEqual(o.lat, 25.001, accuracy: 1e-12)
  }

  func testSmoothingCarriesEasesAndNeverReverses() {
    var sm = BusSmoother()
    XCTAssertEqual(sm.step(s: 100, v: 10, epoch: 0, dtMs: 0), 100) // placed
    XCTAssertEqual(sm.fade, 0)
    XCTAssertEqual(sm.step(s: 101, v: 10, epoch: 0, dtMs: 100), 101, accuracy: 1e-9) // steady motion carried forward
    // a new track says the bus is 20 m behind: it waits, never moving back
    sm.newTrack()
    XCTAssertEqual(sm.step(s: 82, v: 10, epoch: 0, dtMs: 100), 101)
    // 20 m ahead: absorbed at a bounded speed (its own 10 m/s + 12 m/s catch-up), not in one lurch
    let d = sm.step(s: 125, v: 10, epoch: 0, dtMs: 100)
    XCTAssertLessThanOrEqual(d, 101 + 2.2 + 1e-9)
    XCTAssertGreaterThan(d, 101)
    // beyond snapM: re-placed with a fade
    XCTAssertEqual(sm.step(s: 500, v: 10, epoch: 0, dtMs: 100), 500)
    XCTAssertEqual(sm.fade, 0)
    // a break re-places even a short way back
    _ = sm.step(s: 501, v: 10, epoch: 0, dtMs: 600)
    XCTAssertEqual(sm.fade, 1, accuracy: 1e-9)
    XCTAssertEqual(sm.step(s: 450, v: 10, epoch: 1, dtMs: 100), 450)
    XCTAssertEqual(sm.fade, 0)
    // leaving: fades out over 600 ms
    _ = sm.step(s: 451, v: 10, epoch: 1, dtMs: 600)
    XCTAssertTrue(sm.leave(dtMs: 300))
    XCTAssertFalse(sm.leave(dtMs: 301))
  }

  func testStyleAndCadenceMatchTheWebLayer() {
    XCTAssertEqual(BusStyle.dotRadius(11), 2.5)
    XCTAssertEqual(BusStyle.dotRadius(15.5), 5)
    XCTAssertEqual(BusStyle.dotRadius(19), 7.5)
    XCTAssertEqual(BusStyle.interval(zoom: 11.9, lat: 25, bands: .default, riding: false), nil)
    XCTAssertEqual(BusStyle.interval(zoom: 16, lat: 25, bands: .default, riding: false)!, 1000.0 / 12, accuracy: 1e-9)
    XCTAssertEqual(BusStyle.interval(zoom: 11, lat: 25, bands: .default, riding: true)!, 1000.0 / 30, accuracy: 1e-9)
    // bus-bands dotInterval (values from the TypeScript): 410 ms just below 15.5, 1000 ms far out
    XCTAssertEqual(BusStyle.dotInterval(15.4, 25), 410)
    XCTAssertEqual(BusStyle.dotInterval(12, 25), 1000)
    XCTAssertEqual(BusStyle.dotInterval(14.5, 25), 765)
  }
}
