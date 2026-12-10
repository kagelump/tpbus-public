package org.hinoka.tpbus;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The page's Back chain tells MainActivity whether it has something for Back to close (adapters/system-back.ts). */
@CapacitorPlugin(name = "SystemBack")
public class SystemBackPlugin extends Plugin {
    @PluginMethod
    public void setHandlesBack(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        getActivity().runOnUiThread(() -> {
            if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).setPageHandlesBack(enabled);
            call.resolve();
        });
    }
}
