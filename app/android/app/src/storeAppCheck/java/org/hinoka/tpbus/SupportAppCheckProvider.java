package org.hinoka.tpbus;

import com.google.firebase.FirebaseOptions;
import com.google.firebase.appcheck.FirebaseAppCheck;
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory;

final class SupportAppCheckProvider {
    static final boolean QA_DEBUG = false;
    static boolean accepts(FirebaseOptions options) {
        return true;
    }

    static void install(FirebaseAppCheck appCheck) {
        appCheck.installAppCheckProviderFactory(PlayIntegrityAppCheckProviderFactory.getInstance(), false);
    }
}
