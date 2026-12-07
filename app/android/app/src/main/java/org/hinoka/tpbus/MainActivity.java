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
        super.onCreate(state);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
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
                // At the app root, let Android perform its normal Back action.
                setEnabled(false);
                try {
                    getOnBackPressedDispatcher().onBackPressed();
                } finally {
                    setEnabled(true);
                }
            }
        });
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        RideReminderService.noteOpened(this, intent);
    }
}
