// Capacitor bridge view controller hosting the PassthroughWebView and registering
// RideReminderPlugin, authoritative LocationServicePlugin, and the typed TPBusRendererPlugin.
import Capacitor
import UIKit
import WebKit

class MainViewController: CAPBridgeViewController {
  override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
    PassthroughWebView(frame: frame, configuration: configuration)
  }

  override func capacitorDidLoad() {
    super.capacitorDidLoad()
    if UserDefaults.standard.bool(forKey: "perfKeepAwake") {
      UIApplication.shared.isIdleTimerDisabled = true
    }
    bridge?.notificationRouter.localNotificationHandler = RideReminderRuntime.shared
    bridge?.registerPluginInstance(RideReminderPlugin())
    #if canImport(FirebaseAppCheck)
    bridge?.registerPluginInstance(SupportIntegrityPlugin())
    #endif
    bridge?.registerPluginInstance(InstallationIdentityPlugin())
    bridge?.registerPluginInstance(NativeDiagnosticsPlugin())
    bridge?.registerPluginInstance(LocationServicePlugin())
    bridge?.registerPluginInstance(TPBusRendererPlugin())
  }
}

/**
 * A WKWebView that hands touches outside `solidRects` (Viewport.inputExclusionRects) directly to the
 * underlying native map view. UIKit hit-tests once at touch-down so sheet drags stay with the web view
 * and map pans/pinches stay with the map view.
 */
final class PassthroughWebView: WKWebView {
  weak var mapView: UIView?
  var solidRects: [CGRect] = []
  var allSolid = false

  /**
   * Never opaque while a native map is under the page. Capacitor (WebViewDelegationHandler) saves `isOpaque` when the first page load
   * starts and puts it back when that load finishes; when the renderer started first and cleared it in between, that put the opaque page
   * back over the map: a blank map that still took taps (stops opened), on a launch-timing race. The renderer's dispose clears `mapView`
   * before it makes the page opaque again.
   */
  override var isOpaque: Bool {
    get { super.isOpaque }
    set { super.isOpaque = mapView == nil ? newValue : false }
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard let map = mapView, !allSolid, self.point(inside: point, with: event) else { return super.hitTest(point, with: event) }
    if solidRects.contains(where: { $0.contains(point) }) { return super.hitTest(point, with: event) }
    return map.hitTest(convert(point, to: map), with: event) ?? map
  }
}
