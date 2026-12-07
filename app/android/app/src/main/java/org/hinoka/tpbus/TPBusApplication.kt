package org.hinoka.tpbus

import android.app.Application

class TPBusApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        // Before any activity or service, so a crash during startup is caught. Off unless the app switched diagnostics on.
        NativeDiagnostics.startIfEnabled(this)
    }
}
