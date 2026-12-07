// Which native TPBusRenderer backend this binary can run. Capacitor only: map-kit uses this at startup on
// every platform, so it must not pull the native renderer client (or the plugin proxy) into the GL/web graph.
import { Capacitor } from '@capacitor/core';

export function isNativeIOSRendererAvailable(): boolean {
  try {
    return Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('TPBusRenderer');
  } catch {
    return false;
  }
}

export function isNativeAndroidRendererAvailable(): boolean {
  // Keep shipping Android on GL JS until device and store gates are signed off.
  try {
    return (
      import.meta.env.VITE_ANDROID_NATIVE_RENDERER === '1' &&
      Capacitor.getPlatform() === 'android' &&
      Capacitor.isPluginAvailable('TPBusRenderer')
    );
  } catch {
    return false;
  }
}
