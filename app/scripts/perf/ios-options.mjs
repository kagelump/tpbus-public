// What scripts/perf-ios.mjs runs, from its parsed options: the Capacitor app (MapLibre GL JS, optionally with the map switched off, or with
// the MapLibre Native spike's native map under the WebView) or the bare MapLibre Native app (research/native-map-bound). Pure; throws on
// combinations that make no sense.
import { NATIVE_APP_NAME, NATIVE_BUNDLE_ID } from './native-bound.mjs';

export const MAP_MODES = ['gl', 'none', 'native', 'shadow'];
const WEB_APP_ID = 'org.hinoka.tpbus';

/**
 * @returns {{ app: 'capacitor' | 'native-bound', map: 'gl' | 'none' | 'native', appName: string, bundleId: string, scenarios: string,
 *   fps: number | null, buses: 'on' | 'off' | null, derived: string }}
 */
export function runPlan(o) {
  const native = !!o['native-bound'];
  const map = o.map ?? 'gl';
  if (!MAP_MODES.includes(map)) throw Error(`--map must be one of ${MAP_MODES.join(', ')}, not "${map}"`);
  if (native && map !== 'gl') throw Error('--map applies to the Capacitor app; --native-bound has no GL JS map to switch off');
  if (native && o.profile) throw Error('--profile needs the Capacitor app (perf hooks in the web bundle); not with --native-bound');
  let fps = null;
  if (o.fps !== undefined && o.fps !== '') {
    if (!native && map !== 'native' && map !== 'shadow')
      throw Error('--fps applies to --native-bound only, or to --map native or shadow (MLNMapView.preferredFramesPerSecond)');
    fps = Number(o.fps);
    if (!Number.isInteger(fps) || fps <= 0 || fps > 120) throw Error(`--fps must be a whole number of frames per second, not "${o.fps}"`);
  }
  // Stage 5's native bus overlay: over the bare map (the synthetic fleet), or in the app on the native map (fed by the app's predictor, in
  // place of the WebView's bus canvas: VITE_NATIVE_BUSES=1). Off by default, so runs stay comparable with N-alone and N1.
  let buses = null;
  if (o['native-buses'] !== undefined && o['native-buses'] !== '') {
    if (!native && map !== 'native' && map !== 'shadow')
      throw Error(
        '--native-buses applies to --native-bound or --map native or shadow only (the GL JS app draws its buses on the web canvas)',
      );
    if (!['on', 'off'].includes(o['native-buses'])) throw Error(`--native-buses must be on or off, not "${o['native-buses']}"`);
    buses = o['native-buses'];
  } else if (native || map === 'shadow') buses = 'off';
  else if (map === 'native') buses = 'on'; // MapLibre Native without GL JS draws its buses natively unless told not to
  return {
    app: native ? 'native-bound' : 'capacitor',
    map: native ? 'native' : map,
    appName: native ? NATIVE_APP_NAME : 'App',
    bundleId: o['bundle-id'] || (native ? NATIVE_BUNDLE_ID : WEB_APP_ID),
    scenarios: o.scenarios || (native ? 'mapbound' : o.profile ? 'profile' : 'general,route'),
    fps,
    buses,
    derived: o.derived || (native ? 'perf-results/native-bound-build' : 'perf-results/ios-build'),
  };
}
