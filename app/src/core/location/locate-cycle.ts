// The locate FAB (◎) cycle: free → centered (blue ◎) → 3D (compass; the map turns with your heading) → centered 2D. A tap while free asks
// for nearby stops (features/location's NearbyController), whose success centres the map. The 3D choice is remembered (settings.map3d).
// A pan, rotate or tilt of the person's own, a carousel reveal or closing a stop puts the cycle back to free. Pure.
import { tr, type Lang } from '../i18n';
import type { Camera } from '../scene';
import { TILTED_PITCH_DEG } from '../fit';

export type MapMode = 'free' | 'centered' | '3d';

/** The 3D view's pitch: the renderers' tilted level (core/fit TILTED_PITCH_DEG, which every renderer draws a tilted camera at). */
export const MAP3D_PITCH = TILTED_PITCH_DEG;
export const MAP3D_ZOOM = 17;
/** With live buses on (which the experimental signal lights draw with), the 3D view starts where each approach's light has room: a 20 m
 *  arm about 44 px long on screen in the 3D view. */
export const MAP3D_SIGNAL_ZOOM = 18.3;

/** What a tap on ◎ does in each mode: free (or any mode on a route) asks for nearby stops; centered and 3D switch to each other, remembered and announced. */
export type LocateTap =
  { kind: 'nearby' } | { kind: 'mode'; mode: Exclude<MapMode, 'free'>; map3d: boolean; announce: [zh: string, en: string] };
export function locateTap(mode: MapMode, onRoute = false): LocateTap {
  // An open route owns ◎ whatever camera the launch left: the tap is the route's own action (the nearby controller moves the map to you).
  if (mode === 'free' || onRoute) return { kind: 'nearby' };
  if (mode === 'centered')
    return { kind: 'mode', mode: '3d', map3d: true, announce: ['3D 視角：地圖跟隨指南針', '3D view: the map follows your compass'] };
  return { kind: 'mode', mode: 'centered', map3d: false, announce: ['已回到 2D 視角', 'Back to the 2D view'] };
}

/** The mode after a camera move that is the person's own (a pan, rotate or tilt with an input event): off you, so free. */
export function afterGesture(mode: MapMode, own: boolean): MapMode {
  return own ? 'free' : mode;
}

/** In 3D the camera follows you: each fix re-centres it and each heading turns it. */
export const followsYou = (mode: MapMode) => mode === '3d';

/** Whether ◎ can find you: `off` when location is not on yet (a tap asks), `denied` when it was refused (a tap explains how to turn it
 *  on), `unsupported` when the device has none. A fix still on its way is `ok`: waiting is not location being off. */
export type LocateAvailability = 'ok' | 'off' | 'denied' | 'unsupported';

/** How ◎ looks in a mode: the blue ring off free, the compass in 3D, and its label (what the next tap does). Without location it is the
 *  slashed ◎ in any mode (a shape, not only a colour), and its label says so before what a tap does. This replaced the sheet's
 *  "Location is off" note. */
export interface FabLook {
  centered: boolean;
  mode3d: boolean;
  icon: 'locate' | 'locate-off' | 'compass';
  label: string;
}
/** `askAgain`: `denied`, but the OS would still ask (Android after one refusal), so a tap brings the prompt back, not instructions. */
export function fabLook(mode: MapMode, lang: Lang, availability: LocateAvailability = 'ok', askAgain = false): FabLook {
  if (availability !== 'ok')
    return {
      centered: false,
      mode3d: false,
      icon: 'locate-off',
      label:
        availability === 'off'
          ? tr(lang, '定位未開啟，顯示附近站牌', 'Location off. Show nearby stops')
          : availability === 'denied'
            ? askAgain
              ? tr(lang, '定位未允許，重新要求定位權限', 'Location not allowed. Ask for permission again')
              : tr(lang, '定位未允許，查看開啟方式', 'Location not allowed. How to turn it on')
            : tr(lang, '此裝置無法定位', 'Location unavailable on this device'),
    };
  const label =
    mode === 'free'
      ? tr(lang, '顯示附近站牌', 'Show nearby stops')
      : mode === 'centered'
        ? tr(lang, '切換為 3D 視角', 'Switch to the 3D view')
        : tr(lang, '回到 2D 視角', 'Back to the 2D view');
  return { centered: mode !== 'free', mode3d: mode === '3d', icon: mode === '3d' ? 'compass' : 'locate', label };
}

/** The camera on you: 2D keeps the zoom, north up and flat; 3D tilts, zooms in at least to its zoom and faces your heading (else keeps
 *  the bearing). */
export function userCamera(a: {
  fix: { lat: number; lon: number };
  mode: MapMode;
  current: Camera;
  heading: number | null;
  showBuses: boolean;
}): Camera {
  const d3 = a.mode === '3d';
  return {
    center: [a.fix.lon, a.fix.lat],
    zoom: d3 ? Math.max(a.current.zoom, a.showBuses ? MAP3D_SIGNAL_ZOOM : MAP3D_ZOOM) : a.current.zoom,
    pitch: d3 ? MAP3D_PITCH : 0,
    bearing: d3 ? (a.heading ?? a.current.bearing) : 0,
  };
}
