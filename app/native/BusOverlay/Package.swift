// swift-tools-version:5.9
// The native bus overlay (app/docs/native-map-spike.md, stage 5). No dependencies: the host adapts its map view to `BusOverlayMap`, so the
// package builds with whatever MapLibre the host links, and its pure logic tests run on the Mac (`swift test`).
import PackageDescription

let package = Package(
  name: "BusOverlay",
  platforms: [.iOS(.v15), .macOS(.v12)],
  products: [.library(name: "BusOverlay", targets: ["BusOverlay"])],
  targets: [
    .target(name: "BusOverlay"),
    .testTarget(name: "BusOverlayTests", dependencies: ["BusOverlay"]),
  ]
)
