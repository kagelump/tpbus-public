package org.hinoka.tpbus;

import android.content.Context;
import android.util.AtomicFile;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.regex.Pattern;

/** Shared by the WebView bridge and any future native diagnostics. No device identifiers or network. */
@CapacitorPlugin(name = "InstallationIdentity")
public final class InstallationIdentityPlugin extends Plugin {
    private static final Pattern UUID_V4 = Pattern.compile(
        "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
    );

    static synchronized String load(Context context, boolean rotate) throws IOException {
        AtomicFile file = new AtomicFile(new File(context.getNoBackupFilesDir(), "tpbus-installation-v1"));
        if (!rotate) {
            try {
                String old = new String(file.readFully(), StandardCharsets.US_ASCII);
                if (UUID_V4.matcher(old).matches()) return old;
            } catch (FileNotFoundException error) {
                if (file.getBaseFile().exists()) throw error;
            }
        }
        String id = UUID.randomUUID().toString();
        FileOutputStream stream = file.startWrite();
        try {
            stream.write(id.getBytes(StandardCharsets.US_ASCII));
        } catch (IOException error) {
            file.failWrite(stream);
            throw error;
        }
        file.finishWrite(stream);
        // AtomicFile reports some commit failures only to Logcat. Expose a value only once it is persisted.
        if (!id.equals(new String(file.readFully(), StandardCharsets.US_ASCII))) {
            throw new IOException("Installation identity write failed");
        }
        return id;
    }

    @PluginMethod public void loadOrCreate(PluginCall call) {
        resolve(call, false);
    }

    @PluginMethod public void rotate(PluginCall call) {
        resolve(call, true);
        NativeDiagnostics.INSTANCE.identityChanged(getContext());
    }

    private void resolve(PluginCall call, boolean rotate) {
        try {
            call.resolve(new JSObject().put("id", load(getContext(), rotate)));
        } catch (IOException | SecurityException error) {
            call.reject("Installation identity unavailable");
        }
    }
}
