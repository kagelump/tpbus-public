package org.hinoka.tpbus;

import com.google.firebase.FirebaseOptions;
import com.google.firebase.appcheck.FirebaseAppCheck;
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory;

/** Only compiled for the explicit QA Debug variant. Never attach debug proof to another Firebase app. */
final class SupportAppCheckProvider {
    static final boolean QA_DEBUG = true;
    static boolean accepts(FirebaseOptions options) {
        return "hinoka-tpbus-qa".equals(options.getProjectId())
            && "1:275415653345:android:8cdfb592c1c1f9cad7d0a0".equals(options.getApplicationId());
    }

    static void install(FirebaseAppCheck appCheck) {
        appCheck.installAppCheckProviderFactory(DebugAppCheckProviderFactory.getInstance(), false);
    }
}
