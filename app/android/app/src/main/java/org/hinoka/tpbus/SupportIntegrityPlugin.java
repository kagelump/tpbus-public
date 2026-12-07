package org.hinoka.tpbus;

import android.content.pm.PackageInfo;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.FirebaseApp;
import com.google.firebase.appcheck.FirebaseAppCheck;
import com.google.firebase.FirebaseOptions;

@CapacitorPlugin(name = "SupportIntegrity")
public final class SupportIntegrityPlugin extends Plugin {
    private FirebaseAppCheck appCheck;

    @PluginMethod
    public void limitedUseToken(PluginCall call) {
        try {
            if (appCheck == null) {
                FirebaseOptions options = FirebaseOptions.fromResource(getContext());
                if (options == null || !SupportAppCheckProvider.accepts(options)) {
                    call.reject("App Check unavailable");
                    return;
                }
                FirebaseApp firebase = FirebaseApp.initializeApp(getContext());
                if (firebase == null || !SupportAppCheckProvider.accepts(firebase.getOptions())) {
                    call.reject("App Check unavailable");
                    return;
                }
                FirebaseAppCheck check = FirebaseAppCheck.getInstance(firebase);
                SupportAppCheckProvider.install(check);
                appCheck = check;
            }
            appCheck.getLimitedUseAppCheckToken()
                .addOnSuccessListener(token -> call.resolve(new JSObject().put("token", token.getToken())))
                .addOnFailureListener(error -> call.reject("App Check unavailable"));
        } catch (RuntimeException error) {
            call.reject("App Check unavailable");
        }
    }

    @PluginMethod
    public void releaseInfo(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            long build = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
            call.resolve(new JSObject().put("app_version", info.versionName).put("app_build", build).put("qa_debug", SupportAppCheckProvider.QA_DEBUG));
        } catch (Exception error) {
            call.reject("Release info unavailable");
        }
    }
}
