package org.hinoka.tpbus;

import android.content.Intent;
import android.os.Bundle;
import android.view.MotionEvent;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import java.util.function.Predicate;
import com.getcapacitor.BridgeActivity;
import org.hinoka.tpbus.renderer.TPBusRendererPlugin;

public class MainActivity extends BridgeActivity {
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
        return (rendererTouchRouter != null && rendererTouchRouter.test(event)) || super.dispatchTouchEvent(event);
    }

    @Override public void onCreate(Bundle state) {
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

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        RideReminderService.noteOpened(this, intent);
    }
}
