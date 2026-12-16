// Typed Capacitor plugin & direct WKScriptMessageHandler for TPBusRenderer (Contract §9).
// Strict Codable message decoding on both sides; zero dynamic string/unknown[] operations.
// Protocol mismatches fail explicitly (hard minNativeVersion cutover).
import BusOverlay
import Capacitor
import Foundation
import UIKit
import WebKit

@objc(TPBusRendererPlugin)
public final class TPBusRendererPlugin: CAPPlugin, CAPBridgedPlugin, WKScriptMessageHandler {
  public let identifier = "TPBusRendererPlugin"
  public let jsName = "TPBusRenderer"
  public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "initialize", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "suspend", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "resume", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "dispose", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "applyStyleConfig", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getDiagnostics", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "resetDiagnostics", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "captureScreenshot", returnType: CAPPluginReturnPromise),
  ]

  private var controller: NativeRendererController?
  private let decoder = JSONDecoder()
  private let encoder = JSONEncoder()

  override public func load() {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.bridge?.webView?.configuration.userContentController.add(WeakRendererScriptHandler(self), name: "tpbusRenderer")
      #if DEBUG
        // The native half of the bridge trace, in the page console beside its BRIDGE lines (and so in the dev server log from a device).
        InteractionProbe.shared.sink = { [weak self] line in
          guard let data = try? JSONEncoder().encode(line), let literal = String(data: data, encoding: .utf8) else { return }
          self?.bridge?.webView?.evaluateJavaScript("console.info(\(literal))", completionHandler: nil)
        }
        MapDrawProbe.shared.sink = InteractionProbe.shared.sink
      #endif
    }
  }

  private func emitEvent(_ event: WireRendererEvent) {
    guard let data = try? encoder.encode(event), let json = String(data: data, encoding: .utf8) else { return }
    bridge?.webView?.evaluateJavaScript("window.__tpbusRendererEvent&&window.__tpbusRendererEvent(\(json))", completionHandler: nil)
  }

  // MARK: - Direct High-Throughput Typed Channel (JS → Native)

  public func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
    let signpost = NativeRendererController.signposter.beginInterval("bridge decode")
    defer { NativeRendererController.signposter.endInterval("bridge decode", signpost) }
    #if DEBUG
      let probeT0 = CACurrentMediaTime()
    #endif
    guard let raw = message.body as? String,
          let data = raw.data(using: .utf8),
          let msg = try? decoder.decode(WireBridgeMessage.self, from: data)
    else { return }
    #if DEBUG
      InteractionProbe.shared.noteDecode(ms: (CACurrentMediaTime() - probeT0) * 1000, bytes: data.count)
    #endif

    guard msg.protocolVersion == rendererProtocolVersion else {
      if let gen = msg.generation ?? msg.transaction?.generation {
        emitEvent(.sceneRejected(generation: gen, revision: msg.transaction?.revision ?? 0, reason: "invalidPayload", recoverable: false))
      }
      return
    }

    switch msg.kind {
    case "update":
      if let tx = msg.transaction { controller?.handleUpdate(tx) }
    case "requestCamera":
      if let cmd = msg.command { controller?.handleCameraCommand(cmd) }
    case "cancelCamera":
      if let cid = msg.cancelCommandId { controller?.handleCancelCamera(cid) }
    case "basemapPaints":
      if let paints = msg.paints { controller?.handleBasemapPaints(paints) }
    default:
      break
    }
  }

  // MARK: - Lifecycle & Control Plugin Calls

  @objc func initialize(_ call: CAPPluginCall) {
    guard let payloadStr = call.getString("payload"),
          let data = payloadStr.data(using: .utf8),
          let req = try? decoder.decode(WireInitializeRequest.self, from: data)
    else {
      return call.reject("invalid initialize payload")
    }
    if let pv = req.protocolVersion, pv != rendererProtocolVersion {
      return call.reject("protocol mismatch: expected \(rendererProtocolVersion), got \(pv)")
    }
    DispatchQueue.main.async { [weak self] in
      guard let self, let web = self.bridge?.webView as? PassthroughWebView else {
        return call.reject("PassthroughWebView unavailable")
      }
      self.controller?.dispose()
      let styleJSON = req.baseStyleJSON ?? Self.bundledBaseStyleJSON()
      guard let styleJSON else { return call.reject("bundled base style missing") }
      self.controller = NativeRendererController(request: req, webView: web, styleJSON: styleJSON) { [weak self] ev in
        self?.emitEvent(ev)
      }
      call.resolve([
        "protocolVersion": rendererProtocolVersion,
        "closeUpVehicleQuads": true,
        "tiltLevels": ["flat", "tilted"],
        "persistentOfflineBasemap": true,
        "stopCatalog": NativeRendererController.stopCatalogURL != nil,
        "routeShapes": !NativeRendererController.routeShapeFiles.bases.isEmpty,
        "bikeStations": NativeRendererController.bikeCatalogURL != nil,
        "bikeCounts": NativeRendererController.bikeCatalogURL != nil,
        "compactMotion": true,
        // The MRT layer's style layers come in the page's base style; this build switches them by the scene's `metro` part (§21).
        "metroLayer": true,
      ])
    }
  }

  @objc func suspend(_ call: CAPPluginCall) {
    DispatchQueue.main.async { [weak self] in
      self?.controller?.suspend()
      call.resolve()
    }
  }

  @objc func resume(_ call: CAPPluginCall) {
    guard let payloadStr = call.getString("payload"),
          let data = payloadStr.data(using: .utf8),
          let replay = try? decoder.decode(WireSceneReplay.self, from: data)
    else {
      return call.reject("invalid resume payload")
    }
    DispatchQueue.main.async { [weak self] in
      self?.controller?.resume(replay)
      call.resolve()
    }
  }

  @objc func dispose(_ call: CAPPluginCall) {
    DispatchQueue.main.async { [weak self] in
      self?.controller?.dispose()
      self?.controller = nil
      call.resolve()
    }
  }

  @objc func applyStyleConfig(_ call: CAPPluginCall) {
    guard let payloadStr = call.getString("payload"),
          let data = payloadStr.data(using: .utf8),
          let cfg = try? decoder.decode(WireStyleConfig.self, from: data)
    else {
      return call.reject("invalid styleConfig payload")
    }
    DispatchQueue.main.async { [weak self] in
      guard let ctrl = self?.controller else { return call.reject("renderer not initialized") }
      let res = ctrl.applyStyleConfig(cfg)
      let effData = (try? self?.encoder.encode(res.effective)) ?? Data()
      let effStr = String(data: effData, encoding: .utf8) ?? "{}"
      call.resolve(["accepted": res.accepted, "clamped": res.clamped, "effectiveJson": effStr])
    }
  }

  @objc func getDiagnostics(_ call: CAPPluginCall) {
    DispatchQueue.main.async { [weak self] in
      guard let self, let ctrl = self.controller else { return call.reject("renderer not initialized") }
      let snap = ctrl.diagnosticsSnapshot()
      guard let data = try? self.encoder.encode(snap),
            let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      else { return call.reject("diagnostics encode failed") }
      call.resolve(obj)
    }
  }

  @objc func resetDiagnostics(_ call: CAPPluginCall) {
    DispatchQueue.main.async { [weak self] in
      self?.controller?.resetDiagnostics()
      call.resolve()
    }
  }

  /// Diagnostic-only composite screenshot (Metal map + native TransitOverlay + WKWebView) to Documents/shots/<name>.png.
  @objc func captureScreenshot(_ call: CAPPluginCall) {
    let raw = call.getString("name") ?? "shot"
    let safe = raw.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression)
    DispatchQueue.main.async { [weak self] in
      guard let win = self?.bridge?.viewController?.view.window ?? UIApplication.shared.connectedScenes
        .compactMap({ ($0 as? UIWindowScene)?.keyWindow })
        .first
      else {
        return call.reject("no active window")
      }
      let renderer = UIGraphicsImageRenderer(bounds: win.bounds)
      let img = renderer.image { _ in
        win.drawHierarchy(in: win.bounds, afterScreenUpdates: true)
      }
      guard let png = img.pngData() else { return call.reject("png encode failed") }
      let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      let dir = docs.appendingPathComponent("shots", isDirectory: true)
      do {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let out = dir.appendingPathComponent("\(safe).png")
        try png.write(to: out, options: .atomic)
        call.resolve(["path": out.path, "bytes": png.count])
      } catch {
        call.reject("screenshot write failed: \(error.localizedDescription)")
      }
    }
  }

  private static func bundledBaseStyleJSON() -> String? {
    guard let url = Bundle.main.url(forResource: "style-liberty", withExtension: "json", subdirectory: "public"),
          let raw = try? Data(contentsOf: url),
          var obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any]
    else { return nil }
    obj["sprite"] = "asset://public/map/sprite/ofm"
    obj["glyphs"] = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf"
    obj.removeValue(forKey: "state")
    guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
    return String(data: data, encoding: .utf8)
  }
}

private final class WeakRendererScriptHandler: NSObject, WKScriptMessageHandler {
  private weak var target: WKScriptMessageHandler?
  init(_ target: WKScriptMessageHandler) { self.target = target }
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    target?.userContentController(c, didReceive: m)
  }
}
