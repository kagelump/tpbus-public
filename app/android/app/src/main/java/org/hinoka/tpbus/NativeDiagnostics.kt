package org.hinoka.tpbus

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import io.sentry.Sentry
import io.sentry.SentryOptions
import io.sentry.android.core.SentryAndroid
import io.sentry.protocol.User
import java.io.File
import java.net.URI

/**
 * Native crash, ANR and NDK crash reporting (#430) behind the shared "Share usage and diagnostics" switch (#432, #502).
 *
 * Sentry starts only when this binary carries a DSN (BuildConfig.SENTRY_DSN, from the `tpbusSentryDsn` Gradle property; empty in a
 * stock build, so a stock binary can never send) and the app last switched diagnostics on. The WebView decides that, through the
 * rollout gate, and the choice is saved here so the next launch can start before the WebView loads. On the very first launch
 * nothing is captured until the WebView has decided. Switching off closes the SDK and deletes reports not yet sent.
 */
object NativeDiagnostics {
    private const val PREFS = "tpbus-native-diagnostics"
    private const val ENABLED = "enabled"

    /** A Sentry Cloud ingest DSN, or null. */
    val dsn: String?
        get() {
            val value = BuildConfig.SENTRY_DSN
            return try {
                val uri = URI(value)
                val host = uri.host ?: return null
                val user = uri.userInfo ?: return null
                if (uri.scheme == "https" && host.endsWith(".sentry.io") && host.contains(".ingest.") && !user.contains(':')) value else null
            } catch (error: Exception) {
                null
            }
        }

    fun enabled(context: Context): Boolean = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(ENABLED, false)

    private fun cacheDir(context: Context) = File(context.cacheDir, "tpbus-sentry")

    /** From Application.onCreate, so a crash during startup or in a restarted service process is caught. */
    @Synchronized fun startIfEnabled(context: Context) {
        if (enabled(context)) start(context.applicationContext)
    }

    @Synchronized fun setEnabled(context: Context, on: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(ENABLED, on).commit()
        if (on) {
            if (!Sentry.isEnabled()) start(context.applicationContext)
        } else {
            stop(context)
        }
    }

    /** The installation ID was rotated: reports queued under the old ID are dropped, and reporting restarts under the new one. */
    @Synchronized fun identityChanged(context: Context) {
        if (!Sentry.isEnabled()) return
        stop(context)
        start(context.applicationContext)
    }

    private fun start(context: Context) {
        val dsn = dsn ?: return
        val id = try {
            InstallationIdentityPlugin.load(context, false)
        } catch (error: Exception) {
            return
        }
        SentryAndroid.init(context) { options ->
            options.dsn = dsn
            options.environment = if (BuildConfig.DEBUG) "qa" else "production"
            options.release = "org.hinoka.tpbus@${BuildConfig.VERSION_NAME}+${BuildConfig.VERSION_CODE}"
            options.cacheDirPath = cacheDir(context).absolutePath
            // Release-health sessions use the installation ID too; otherwise Sentry would mint its own persistent ID (#502).
            options.distinctId = id
            options.isSendClientReports = false
            // Crashes, ANRs and native crashes, with release health. Nothing that can carry screen contents, places or URLs.
            options.isSendDefaultPii = false
            options.isAttachScreenshot = false
            options.isAttachViewHierarchy = false
            options.isCollectAdditionalContext = false
            options.isCollectExternalStorageContext = false
            options.isEnableActivityLifecycleBreadcrumbs = false
            options.isEnableAppLifecycleBreadcrumbs = false
            options.isEnableSystemEventBreadcrumbs = false
            options.isEnableAppComponentBreadcrumbs = false
            options.isEnableNetworkEventBreadcrumbs = false
            options.isEnableUserInteractionBreadcrumbs = false
            options.isEnableUserInteractionTracing = false
            options.isEnableAutoActivityLifecycleTracing = false
            options.isEnableFramesTracking = false
            options.isEnableRootCheck = false
            options.tracesSampleRate = null
            options.isAnrEnabled = true
            options.isEnableNdk = true
            options.isEnableAutoSessionTracking = true
            options.beforeSend = SentryOptions.BeforeSendCallback { event, _ ->
                // Only the installation ID identifies the event; no request data, device name or IP.
                event.user = User().apply { this.id = id }
                // Sentry's own installation ID would be a second persistent identifier.
                event.contexts.device?.id = null
                event.request = null
                event.serverName = null
                event
            }
        }
        Sentry.setUser(User().apply { this.id = id })
    }

    private fun stop(context: Context) {
        if (Sentry.isEnabled()) Sentry.close()
        cacheDir(context).deleteRecursively()
    }
}

@CapacitorPlugin(name = "NativeDiagnostics")
class NativeDiagnosticsPlugin : Plugin() {
    @PluginMethod fun status(call: PluginCall) {
        call.resolve(
            JSObject()
                .put("configured", NativeDiagnostics.dsn != null)
                .put("enabled", NativeDiagnostics.enabled(context))
                .put("running", Sentry.isEnabled()),
        )
    }

    @PluginMethod fun setEnabled(call: PluginCall) {
        val on = call.getBoolean("enabled") ?: return call.reject("enabled required")
        NativeDiagnostics.setEnabled(context, on)
        call.resolve(JSObject().put("running", Sentry.isEnabled()))
    }

    /** QA only: a real native crash, to check capture, upload on next launch and symbolication. Absent from release builds. */
    @PluginMethod fun testCrash(call: PluginCall) {
        if (!BuildConfig.DEBUG) return call.reject("Unavailable")
        if (!Sentry.isEnabled()) return call.reject("Native diagnostics are off")
        call.resolve()
        Handler(Looper.getMainLooper()).postDelayed({ throw RuntimeException("tpbus native diagnostics test crash") }, 500)
    }
}
