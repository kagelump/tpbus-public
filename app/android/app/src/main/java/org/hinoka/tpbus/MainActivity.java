package org.hinoka.tpbus;

import android.content.Intent;
import android.content.res.Configuration;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.view.MotionEvent;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import java.util.function.Predicate;
import com.getcapacitor.BridgeActivity;
import org.hinoka.tpbus.renderer.TPBusRendererPlugin;

public class MainActivity extends BridgeActivity {
    /**
     * Lays the page out again once its text has its new size: the page listens for `resize`, which a text size alone does not send. The
     * zoom may reach the page before or after this script, so a large character is watched: its first report, and the one when it grows.
     */
    private static final String TEXT_RESIZED = """
        (() => {
          const probe = document.createElement('i');
          probe.textContent = '0';
          probe.ariaHidden = 'true';
          probe.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;font-size:99px';
          const seen = new ResizeObserver(() => window.dispatchEvent(new Event('resize')));
          document.body.append(probe);
          seen.observe(probe);
          setTimeout(() => { seen.disconnect(); probe.remove(); }, 3000);
        })()
        """;
    private Predicate<MotionEvent> rendererTouchRouter;
    /** Back goes to the page first. Enabled until the page says otherwise (an older web bundle never does), and kept enabled only while
     *  the page's Back chain has something to close (SystemBackPlugin), so Android's predictive Back previews going home at the root. */
    private OnBackPressedCallback pageBack;
    private boolean pageHandlesBack = true;

    /** The page's Back chain has (or no longer has) something for Back to close. Main thread. */
    void setPageHandlesBack(boolean handles) {
        pageHandlesBack = handles;
        if (pageBack != null) pageBack.setEnabled(handles);
    }

    public void setRendererTouchRouter(Predicate<MotionEvent> router) {
        rendererTouchRouter = router;
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        // The map's own touches do not reach onUserInteraction.
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) RideReminderService.noteTouch();
        return (rendererTouchRouter != null && rendererTouchRouter.test(event)) || super.dispatchTouchEvent(event);
    }

    /** Any touch or key: the rider is awake, so the get-off alert need not come again. */
    @Override public void onUserInteraction() {
        super.onUserInteraction();
        RideReminderService.noteTouch();
    }

    @Override public void onCreate(Bundle state) {
        holdPhoneInPortrait();
        registerPlugin(RideReminderPlugin.class);
        registerPlugin(SupportIntegrityPlugin.class);
        registerPlugin(InstallationIdentityPlugin.class);
        registerPlugin(NativeDiagnosticsPlugin.class);
        registerPlugin(LocationServicePlugin.class);
        registerPlugin(TPBusRendererPlugin.class);
        registerPlugin(SystemBackPlugin.class);
        super.onCreate(state);
        pageBack = new OnBackPressedCallback(pageHandlesBack) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = bridge == null ? null : bridge.getWebView();
                if (webView == null) {
                    backToAndroid();
                    return;
                }
                // A canceled event means the page dismissed an overlay or went back a screen.
                webView.evaluateJavascript("window.dispatchEvent(new Event('tpbus:android-back', {cancelable: true}))", result -> {
                    if (!"false".equals(result) && !isFinishing() && !isDestroyed()) backToAndroid();
                });
            }

            private void backToAndroid() {
                // No page, or it had nothing to close after all (its last word was stale): let Android perform its normal Back action.
                setEnabled(false);
                try {
                    getOnBackPressedDispatcher().onBackPressed();
                } finally {
                    setEnabled(pageHandlesBack);
                }
            }
        };
        getOnBackPressedDispatcher().addCallback(this, pageBack);
    }

    /**
     * The settings and folds the manifest's `configChanges` lists come here instead of restarting the app, which took about 15 seconds and
     * lost the open sheet. The WebView follows a new size or density by itself, but reads the font size only when it is made.
     */
    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        holdPhoneInPortrait(); // a foldable opened or closed
        getWindow().getDecorView().requestApplyInsets(); // the page's safe areas are in dp: again for a new density
        WebView webView = bridge == null ? null : bridge.getWebView();
        int zoom = ScreenPolicy.textZoom(config.fontScale);
        if (webView == null || webView.getSettings().getTextZoom() == zoom) return;
        webView.getSettings().setTextZoom(zoom);
        webView.evaluateJavascript(TEXT_RESIZED, null);
    }

    private void holdPhoneInPortrait() {
        DisplayMetrics display = new DisplayMetrics();
        getWindowManager().getDefaultDisplay().getRealMetrics(display);
        int orientation = ScreenPolicy.orientation(display);
        if (getRequestedOrientation() != orientation) setRequestedOrientation(orientation);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        RideReminderService.noteOpened(this, intent);
    }
}
