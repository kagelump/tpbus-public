// Renderer selection at startup: an installed native TPBusRenderer backend runs directly (zero maplibre-gl loaded); web, shipping
// Android and browser E2E run MapLibre GL JS until the GL JS cutover. Moved here from backends/gl-js/map-kit.ts (refactor step 0.8) so renderers/
// and ui/ no longer import each other; the composition root (src/app/) takes it over when it exists.
import { isNativeAndroidRendererAvailable, isNativeIOSRendererAvailable } from './native-availability';

/** The map backend: GL JS in the WebView, or the native renderer (the same values as ui/map-api's MapKind). */
export type MapKindChoice = 'gl' | 'native';

const MAP_RECOVERY_KEY = 'tpbus.nativeRenderer.recovery';

/** Keep the current URL and let a fresh page wire up the fallback map once. */
export function reloadWithWebMap(): boolean {
  try {
    if (sessionStorage.getItem(MAP_RECOVERY_KEY)) return false;
    sessionStorage.setItem(MAP_RECOVERY_KEY, '1');
  } catch {
    return false;
  }
  location.reload();
  return true;
}

/**
 * Selects the installed v1 native backend when enabled, unless a perf flag or recovery forces GL JS.
 */
export function chooseMapKind(): MapKindChoice {
  const forced = import.meta.env.VITE_PERF_MAP;
  if (forced === 'gl' || forced === 'none') return 'gl';
  let native: boolean;
  try {
    native = isNativeIOSRendererAvailable() || isNativeAndroidRendererAvailable();
  } catch {
    native = false;
  }
  if (native) {
    try {
      if (sessionStorage.getItem(MAP_RECOVERY_KEY)) return 'gl';
    } catch {
      // Storage unavailable.
    }
  }
  return native ? 'native' : 'gl';
}
