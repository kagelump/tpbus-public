// The native gate's flows: what each covers, where it can run, and the device state the runner sets before Maestro starts it.
// A flow file is plain Maestro YAML in flows/; per-platform steps branch on `${PLATFORM}` (ios or android).

/** The fixture data covers Xinyi & Dunhua (src/app/bootstrap.ts FIXTURE_VIEW): the rider starts beside its stops. */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAMERA_MOVED_MIN, CAMERA_SAME_MAX, changedShare, colourPixels, decodePng, meanColour } from './lib/png.mjs';
import { TAICHUNG } from './lib/region.mjs';
import { served } from './lib/replay.mjs';
import { cutTimes, TIMES } from '../e2e/large-text-lib.mjs';

export const XINYI_DUNHUA = [25.0335, 121.5487];
/** MRT Zhongshan Junior High School: more than 1 km from every stop of route 22, so 22 opened from search opens whole, at its first stop. */
export const AWAY_FROM_22 = [25.0609, 121.544];
/**
 * A ride on route 22 westbound along Xinyi Rd: its own shape (public/geo/route-shapes.json, tpe:R10832:0, vertices 47-53), since the
 * native matcher only takes fixes within about 12 m of the shape and starting near the boarding stop. From 30 m before Xinyi & Dunhua,
 * through XinYi & DaAn and MRT Daan Sta., to 50 m short of HSNU.
 */
export const ROUTE_22_TO_HSNU = [
  [25.033255, 121.54975],
  [25.03326, 121.54945],
  [25.03332, 121.54623],
  [25.03335, 121.5453],
  [25.03334, 121.54462],
  [25.03336, 121.54395],
  [25.0334, 121.54336],
  [25.0334, 121.543],
];
/** The same ride going on: past HSNU, to 90 m short of XinYi & JianGuo. */
export const ROUTE_22_PAST_HSNU = [
  [25.0334, 121.543],
  [25.0334, 121.54247],
  [25.03345, 121.54144],
  [25.03347, 121.53935],
];
/** From the flows' start to Xinyi & Dunhua's eastbound side, on foot. */
export const WALK_TO_EASTBOUND = [XINYI_DUNHUA, [25.03328, 121.54821]];
/**
 * A ride eastbound along Xinyi Rd from there, to about 60 m short of XinYi & GuangFu: past the stop before it, where the get-off alert
 * goes out. On the shape of tpe:R15708:1 (vertices 47-54), which the planner puts first; tpe:R11245 and tpe:R10873 run close enough to it
 * too. The other routes there are drawn up to 20 m off, too far for the native matcher: a plan on one of those gives no alert here.
 */
export const RIDE_TO_GUANGFU = [
  [25.03338, 121.54821],
  [25.03331, 121.55123],
  [25.03329, 121.55244],
  [25.03313, 121.55244],
  [25.03309, 121.55399],
  [25.03309, 121.55429],
  [25.03325, 121.55429],
  [25.0332, 121.5563],
];
/**
 * What the gate runs on: an OS and the map renderer the build uses. `all` runs the shipped pair (iOS native, Android GL JS);
 * `android-native` is Android with the native renderer, switched on at build time only until it ships.
 * Flows declare OSes (`platforms`); `known` and `unsupported` may name a target, which wins over its OS.
 */
export const TARGETS = {
  ios: { os: 'ios', renderer: 'native', build: {} },
  android: { os: 'android', renderer: 'gl', build: {} },
  'android-native': { os: 'android', renderer: 'native', build: { VITE_ANDROID_NATIVE_RENDERER: '1' } },
};
export const DEFAULT_TARGETS = ['ios', 'android'];

/** What the native alert notification says (RideReminderPolicy.alertText), confident or qualified. */
const ALERT_TITLE = /Get off at the next stop!|Your stop may be approaching/;

/** The notice that no alert will come, by its title; the tracking card, whose words change, by its id (FOREGROUND_ID in RideReminder.kt). */
const STOPPED_TITLE = /Tracking stopped/;
/** The alert for a rider carried past HSNU, and the stop it tells them to get off at. */
const PASSED_TITLE = /You’ve passed HSNU/;
const PASSED_NEXT = /Get off at the next stop, XinYi & JianGuo/;
const RIDE_CARD = /NotificationRecord\(.*\bid=1421\b/;

/**
 * A failure with an open issue: reported as a known issue only while the flow fails the way the issue says (`match` against the
 * failure reason); any other failure of that flow is a FAIL.
 * @typedef {{ issue: string, match: RegExp }} Known
 */
/**
 * @typedef {{
 *   name: string, file: string, covers: string, platforms: ('ios'|'android')[],
 *   unsupported?: Partial<Record<'ios'|'android', string>>,
 *   permissions?: { location?: 'granted'|'denied', notifications?: 'granted'|'denied' },
 *   at?: [number, number], known?: Partial<Record<'ios'|'android', Known>>,
 *   replay?: { dataset?: string, ota?: string },
 *   phases?: (string | { waitMs: number } | { drive: [number, number][], speed: number } | { resetWebView: true } | { launch: true } | { kill: true } | { stopApp: true } | { started: number } | { replay: object }
 *     | { waitFor: { path: RegExp, scenario?: string, complete?: boolean }, timeout?: number } | { check: (log: object[]) => string | undefined }
 *     | { display: { fontScale?: number, density?: number, size?: string, rotation?: number, gestures?: boolean } }
 *     | { screen: 'portrait'|'landscape', shot: string } | { page: string, shot?: string })[],
 *   after?: (driver: object, dev: object, dir: string, replay: object) => Promise<{ status: number, reason: string } | undefined>,
 * }} Flow
 */
/** The Taipei stop table, which carries the replay's marked stop: the request that says which dataset the app was given. */
const MARKED_FEED = /^\/blobbus\/GetStop\.gz$/;
const OTA_MANIFEST = /^\/ota\/production\/manifest\.json$/;
const OTA_BUNDLE = /^\/ota\/bundles\//;
/** A runner check that the app never downloaded the OTA bundle (log: the replay server's requests). */
export const noBundleDownload = log =>
  served(log, { path: OTA_BUNDLE }).length ? 'the app downloaded an OTA bundle its native version cannot run' : undefined;
/** The build a flow runs on: `replay` when it uses the replay server (its data and OTA hosts), else the fixture build. */
export const variantOf = flow => (flow.replay ? 'replay' : 'fixture');

/**
 * The camera flows' checks on their own map-* screenshots, since the map is not in the accessibility tree: `moved`, the camera went
 * somewhere else, so most of the compared map changed (lib/png.mjs changedShare, CAMERA_REGION); `same`, it came back to a frame it
 * showed before, so little did. A share between the two bounds is neither, and fails as well.
 * @typedef {[before: string, after: string, expect: 'moved'|'same']} CameraCheck
 */
/** Why one check failed, or undefined when it held. */
export function cameraFailure([before, after, expect], share) {
  if (expect === 'moved' && share < CAMERA_MOVED_MIN)
    return `${before} → ${after}: the camera did not move (${share.toFixed(2)} of the map changed, want ≥ ${CAMERA_MOVED_MIN})`;
  if (expect === 'same' && share > CAMERA_SAME_MAX)
    return `${before} → ${after}: not the same camera (${share.toFixed(2)} of the map changed, want ≤ ${CAMERA_SAME_MAX})`;
}
/**
 * A flow's `after` that runs its camera checks; each share is written to camera-checks.txt beside the screenshots as it is found, so
 * a missing or unreadable screenshot still leaves the shares before it.
 */
export const cameraChecks = (/** @type {CameraCheck[]} */ checks) => async (_driver, _dev, /** @type {string} */ dir) => {
  const decoded = new Map();
  const shot = name => {
    if (!decoded.has(name)) decoded.set(name, decodePng(readFileSync(join(dir, 'screenshots', `${name}.png`))));
    return decoded.get(name);
  };
  const out = join(dir, 'camera-checks.txt'),
    failures = [];
  writeFileSync(out, '');
  for (const check of checks) {
    let share;
    try {
      share = changedShare(shot(check[0]), shot(check[1]));
    } catch (e) {
      failures.push(`${check[0]} → ${check[1]}: ${e instanceof Error ? e.message : e}`);
      appendFileSync(out, `${check[0]} → ${check[1]}: ${check[2]}, not compared (${e instanceof Error ? e.message : e})\n`);
      continue;
    }
    appendFileSync(out, `${check[0]} → ${check[1]}: ${check[2]}, ${share.toFixed(3)} changed\n`);
    const failure = cameraFailure(check, share);
    if (failure) failures.push(failure);
  }
  if (failures.length) return { status: 1, reason: failures.join('; ') };
};

/** The rider dot's two colours on iOS (NativeRendererController's rider dot). */
const DOT_LIVE = [41, 128, 255];
const DOT_OLD = [138, 153, 168];
/** Fewer than the drawn dot's pixels (14 pt across: about 1,400 at 3x, 600 at 2x), more than a map moves by itself. */
const DOT_MIN_PX = 400;
/** Why the dot did not go from live to old between two screenshots, given each one's pixels of both colours; undefined when it did. */
export function dotFailure(live, old) {
  if (live.blue - old.blue < DOT_MIN_PX) return `the live dot did not go away (blue pixels ${live.blue} → ${old.blue})`;
  if (old.grey - live.grey < DOT_MIN_PX) return `no grey dot appeared (grey pixels ${live.grey} → ${old.grey})`;
}
const dotWentGrey = (/** @type {string} */ before, /** @type {string} */ after) => async (_driver, _dev, /** @type {string} */ dir) => {
  const count = name => {
    const png = decodePng(readFileSync(join(dir, 'screenshots', `${name}.png`)));
    return { blue: colourPixels(png, DOT_LIVE), grey: colourPixels(png, DOT_OLD) };
  };
  const live = count(before),
    old = count(after),
    reason = dotFailure(live, old);
  writeFileSync(join(dir, 'dot-check.txt'), `${before} ${JSON.stringify(live)}\n${after} ${JSON.stringify(old)}\n`);
  console.log(`dot check: ${before} ${JSON.stringify(live)}, ${after} ${JSON.stringify(old)}`);
  if (reason) return { status: 1, reason };
};
/**
 * A page step's script (run in the app's page): why the open `sheet` is not as the rider left it, or '' when it is. `larger`: its text is
 * larger than at `rememberText` (else the same); `dpi`: the display's density, once the page has it; `noTimes`: it may show none. The marker on `window` is gone if the app or its page started again.
 */
const sheetKept = (
  /** @type {string} */ sheet,
  /** @type {string} */ times,
  { larger = false, dpi = 420, noTimes = false } = {},
) => `(() => {
  if (!window.__e2eText) return 'the page started again';
  const sheet = document.querySelector('${sheet}');
  if (!sheet?.checkVisibility()) return '${sheet} is no longer open';
  if (Math.abs(devicePixelRatio - ${dpi} / 160) > 0.01) return 'the page is not at ${dpi} dpi (' + devicePixelRatio + ')';
  const grown = (${textHeight})() / window.__e2eText;
  if (${larger ? 'grown < 1.2' : 'Math.abs(grown - 1) > 0.05'}) return 'the text is ' + grown.toFixed(2) + ' times its first size';
  const lines = [...document.querySelectorAll('#tabs .tab > i')].filter(i => i.checkVisibility() && Math.abs(i.clientHeight / parseFloat(getComputedStyle(i).lineHeight) - 2) > 0.1);
  if (lines.length) return 'a side tab does not keep two whole lines';
  const { seen, cut } = (${cutTimes})(${JSON.stringify(times)});
  return seen || ${noTimes} ? cut.join('; ') : 'no time to look at';
})()`;
/** The height of one line of the page's text, as laid out. Self-contained: it runs in the page. */
function textHeight() {
  const probe = document.createElement('i');
  probe.textContent = '0';
  probe.style.cssText = 'position:fixed;visibility:hidden;font-size:50px';
  document.body.append(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height;
}
const rememberText = `(() => { window.__e2eText = (${textHeight})(); return ''; })()`;
/** Why no next arrival is whole on the open stop's sheet at the largest text, or ''. Self-contained: it runs in the page. */
function arrivalInView() {
  const scale = getComputedStyle(document.documentElement).getPropertyValue('--text-scale');
  if (Math.abs(scale - 2) > 0.05) return `the page measures the text at ${scale || 'its normal size'}`;
  const box = document.querySelector('#cards').getBoundingClientRect();
  const whole = [...document.querySelectorAll('#cards .bus')].some(el => {
    const card = el.getBoundingClientRect();
    return card.height > 0 && card.top >= box.top - 1 && card.bottom <= box.bottom + 1;
  });
  return whole ? '' : 'no arrival is whole on the sheet';
}
/** At the largest text size, the arrow is in the middle of its Back button (shown for the measure: this stop was opened from the map). */
function arrowInButton() {
  const back = document.querySelector('#stopback');
  const { hidden, textContent } = back;
  back.hidden = false;
  back.textContent = '‹';
  const line = document.createRange();
  line.selectNodeContents(back);
  const at = line.getBoundingClientRect(),
    box = back.getBoundingClientRect();
  back.textContent = textContent;
  back.hidden = hidden;
  const off = (at.top + at.bottom - box.top - box.bottom) / 2;
  return box.height > 0 && Math.abs(off) < 2 ? '' : `the Back arrow is ${off} px off the middle of its button (${box.height} px high)`;
}
/** At the largest text size, an MRT line's letters are inside its disc (made here: the station rows are in search). */
function lettersInDisc() {
  const disc = document.createElement('span');
  disc.className = 'ms-disc is-hit';
  disc.style.cssText = 'position: fixed; display: inline-grid; place-items: center; line-height: 1; box-sizing: border-box';
  disc.textContent = 'BL';
  document.body.append(disc);
  const text = document.createRange();
  text.selectNodeContents(disc);
  const letters = text.getBoundingClientRect(),
    box = disc.getBoundingClientRect();
  disc.remove();
  const fits = letters.height > 12 && letters.top >= box.top && letters.bottom <= box.bottom && letters.width <= box.width;
  return fits ? '' : `an MRT disc is ${box.width} x ${box.height} px around letters of ${letters.width} x ${letters.height} px`;
}
/** The planner has no bus to time at night (the emulator runs on the real clock). */
const atNight = { noTimes: true };
/** From the open place picker to a plan: its box and rows have no name Android's accessibility tree keeps. Asked again until it holds. */
const pickDestination = `(() => {
  if (document.querySelector('#plan-sheet')?.checkVisibility()) return '';
  const row = [...document.querySelectorAll('#plan-picker .pk-row')].find(r => /Daan Junior High School/.test(r.textContent));
  const box = document.querySelector('#plan-picker .pk-input');
  if (row && box.value) row.click();
  else if (box && !box.value) {
    box.value = 'Daan Junior High School';
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return 'no plan yet';
})()`;

/** @type {Flow[]} */
export const FLOWS = [
  {
    name: 'launch',
    file: 'launch.yaml',
    covers: 'cold launch on fixture data, map drawn, nearby panel from the simulated position',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'stop-journey',
    file: 'stop-journey.yaml',
    covers: 'search, open a stop, switch boarding side, arrivals, route detail, Back, Close',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'map-tap',
    file: 'map-tap.yaml',
    covers: "a real tap on a stop symbol on the map opens that stop (the renderer's own hit testing), then Close",
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'trip-map',
    file: 'trip-map.yaml',
    covers: 'the planner: a trip planned from your location, the map drawn with its marks (pictures, looked at by a person), then Close',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'trip-names',
    file: 'trip-names.yaml',
    covers:
      "the names of a planned trip's stops, whole on the map: five trips in two languages, a drag, the sheet up and back (pictures, looked at by a person)",
    platforms: ['ios'],
    unsupported: { android: 'the web map draws there: npm run e2e plan-trip' },
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'trip-back',
    file: 'trip-back.yaml',
    covers: "Android's own Back during a started trip: the trip goes on behind the map, its pill leads back to it, and ✕ ends it",
    platforms: ['android'],
    unsupported: { ios: 'an iPhone has no Back button' },
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'menu-back',
    file: 'menu-back.yaml',
    phases: ['menu-back.yaml', { display: { gestures: true } }, { waitMs: 5000 }, 'menu-back-swipe.yaml', { display: { gestures: false } }],
    covers: "Android's Back with the ⋯ menu open closes the menu and stays in the app: the button, and the swipe from either side",
    platforms: ['android'],
    unsupported: { ios: 'an iPhone has no Back button or swipe' },
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'metro-station',
    file: 'metro-station.yaml',
    covers:
      'MRT stations opened from search: the card, and the map with the ring, the name and the exits (pictures, looked at by a person)',
    platforms: ['ios', 'android'],
    unsupported: { 'android-native': 'this renderer has no MRT layer' },
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'route-camera',
    file: 'route-camera.yaml',
    covers:
      'the route camera: a route from search framed whole, a detent change reframes it (and back), ◎ moves the map to you, the recenter button moves it again',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: AWAY_FROM_22,
    after: cameraChecks([
      ['map-home', 'map-route-half', 'moved'],
      ['map-route-half', 'map-route-peek', 'moved'],
      ['map-route-peek', 'map-route-located', 'moved'],
      ['map-route-located', 'map-route-recentered', 'moved'],
      // map-route-peek → map-route-recentered is not checked: the recenter button is "Recenter on the next bus", and when route 22 has
      // a live bus (the fixture build reads live GPS) it follows the bus instead of framing the route
      ['map-route-half', 'map-route-half-again', 'same'],
    ]),
  },
  {
    name: 'route-stop-back',
    file: 'route-stop-back.yaml',
    covers: "a route stop selected, opened as a stop (the camera goes to it), and Back: the route's camera as it was left",
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: AWAY_FROM_22,
    // map-route → map-route-selected is not checked: a selected stop already in view may keep the camera or move to it (both seen on
    // android-native). The stop's own camera is checked against the route's frame from before the selection.
    after: cameraChecks([
      ['map-route', 'map-stop', 'moved'],
      ['map-route-selected', 'map-route-back', 'same'],
    ]),
  },
  {
    name: 'location-denied',
    file: 'location-denied.yaml',
    covers: 'location permission denied: a drawn map, no location-off note, ◎ says location is off, and on iOS its tap offers Settings',
    platforms: ['ios', 'android'],
    permissions: { location: 'denied' },
  },
  {
    name: 'location-approximate',
    file: 'location-approximate.yaml',
    covers: 'only an approximate location allowed: ◎ shows the area and says Precise Location is off, with Open Settings, not a timeout',
    platforms: ['ios', 'android'],
    permissions: { location: 'approximate' }, // iOS: the app asks for no more than this (devices.mjs install), and the flow answers the prompt
    at: XINYI_DUNHUA,
  },
  {
    name: 'location-stale',
    file: 'location-stale.yaml',
    covers: 'fixes stop arriving: the "you" dot is blue on a new fix and grey 30 s later (the native dot ages itself)',
    // iOS only: the Simulator sends no fix while its position stays put; the Android emulator repeats its last one every second.
    platforms: ['ios'],
    unsupported: { android: 'the emulator repeats its last fix every second, so none goes old' },
    phases: ['location-stale.yaml', { waitMs: 35_000 }, 'location-stale-after.yaml'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
    after: dotWentGrey('map-dot-live', 'map-dot-old'),
  },
  {
    name: 'reminder',
    file: 'reminder.yaml',
    // Android lists the app's posted notifications; iOS has no command-line view of delivered notifications.
    phases: [
      'reminder.yaml',
      { drive: ROUTE_22_TO_HSNU, speed: 8 },
      'reminder-alert.yaml',
      { notifications: posted => (ALERT_TITLE.test(posted) ? undefined : 'no alert notification posted (dumpsys notification)') },
      // It comes twice more: nobody touches the app, and the ride ends short of the stop.
      { alerts: 3 },
      'reminder-dismiss.yaml',
      { notifications: posted => (ALERT_TITLE.test(posted) ? 'the alert notification is still there after Dismiss' : undefined) },
    ],
    covers:
      'native get-off reminder: start from the route list, simulated ride along route 22, "Get off next" alert, its two repeats (Android counts them), Dismiss',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted', notifications: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'reminder-passed',
    file: 'reminder.yaml',
    phases: [
      'reminder.yaml',
      'home.yaml',
      { drive: ROUTE_22_TO_HSNU, speed: 8 },
      { alerts: 3 },
      { notifications: posted => (PASSED_TITLE.test(posted) ? 'told that the stop is passed before it is' : undefined) },
      // The bus drives on with the rider, who has not answered: the second alert comes as strongly, in the first one's place.
      { drive: ROUTE_22_PAST_HSNU, speed: 8, measured: true },
      { alerts: 6 },
      { notifications: posted => (PASSED_TITLE.test(posted) && PASSED_NEXT.test(posted) ? undefined : 'no alert that the stop is passed') },
      { notifications: posted => (ALERT_TITLE.test(posted) ? 'still told to get off next' : undefined) },
      { waitMs: 3_000 },
      { notifications: posted => (RIDE_CARD.test(posted) ? 'the service is still there after the last alert' : undefined) },
    ],
    covers:
      'the get-off alert unanswered and the bus gone on past the stop: a second alert names the next stop, twice repeated, then the service ends',
    platforms: ['android'],
    unsupported: { ios: 'the simulator has no command-line view of delivered notifications' },
    permissions: { location: 'granted', notifications: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'trip-alert',
    file: 'trip-alert.yaml',
    phases: [
      'trip-alert.yaml',
      { drive: WALK_TO_EASTBOUND, speed: 1.3 },
      'trip-alert-set.yaml',
      { drive: RIDE_TO_GUANGFU, speed: 9 },
      { notifications: posted => (ALERT_TITLE.test(posted) ? undefined : 'no alert notification posted (dumpsys notification)') },
      'trip-alert-off.yaml',
      { notifications: posted => (ALERT_TITLE.test(posted) ? 'the alert notification is still there after the trip ended' : undefined) },
    ],
    covers:
      'a started trip sets the native get-off alert at the boarding stop, simulated ride, "Get off next stop", ending the trip clears it',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted', notifications: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'background-resume',
    file: 'background-resume.yaml',
    covers: 'background and resume with a stop open, then a route open: screen kept, map still drawn',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'menus',
    file: 'menus.yaml',
    covers:
      'the ⋯ menu: Settings, map colours (style rebuild, map redrawn in the new colours) and language to Chinese and back; About with the version',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
    // The map must look different after choosing Grey: a theme that never reaches the renderer leaves it as it was.
    async after(_driver, _dev, dir) {
      const mean = name => meanColour(decodePng(readFileSync(join(dir, 'screenshots', `${name}.png`))));
      const [a, b] = [mean('map-theme-before'), mean('map-theme-after')];
      const shift = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (shift < 6) return { status: 1, reason: `map colours unchanged after choosing Grey (mean colour moved ${shift.toFixed(1)})` };
    },
  },
  {
    name: 'reminder-restart',
    file: 'reminder-restart.yaml',
    covers: 'reminder on, app process killed and restarted: the journey is restored from the native session, End still works',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted', notifications: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'reminder-killed',
    file: 'reminder.yaml',
    phases: [
      'reminder.yaml',
      { notifications: posted => (STOPPED_TITLE.test(posted) ? 'a notice before the process ended' : undefined) },
      { notifications: posted => (RIDE_CARD.test(posted) ? undefined : 'no tracking card (dumpsys notification)') },
      { kill: true },
      { notifications: posted => (STOPPED_TITLE.test(posted) ? undefined : 'no "Tracking stopped" notification after the process ended') },
      { notifications: posted => (RIDE_CARD.test(posted) ? 'the tracking card outlived its process' : undefined) },
      { launch: true },
      'reminder-stopped.yaml',
      { notifications: posted => (STOPPED_TITLE.test(posted) ? 'the notice is still there after Dismiss' : undefined) },
    ],
    covers:
      'reminder on, the app process killed by the system in the background: a notification says no alert will come; Dismiss clears it',
    platforms: ['android'],
    unsupported: { ios: 'the tracking service is only on Android; reminder-restart has the iPhone’s restart' },
    permissions: { location: 'granted', notifications: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'reminder-ended-quiet',
    file: 'reminder.yaml',
    // The alarm that asks whether the ride's process lives comes 2 to 3.5 minutes after it is set, and starts the app's process: that it
    // did shows the alarm at work, and the notice missing after it shows that it knew who had stopped the app.
    phases: [
      'reminder.yaml',
      { stopApp: true },
      { notifications: posted => (RIDE_CARD.test(posted) ? 'the tracking card is still there after Stop' : undefined) },
      { started: 420_000 },
      { waitMs: 10_000 },
      { notifications: posted => (STOPPED_TITLE.test(posted) ? 'a notice after the rider stopped the app' : undefined) },
    ],
    covers: "reminder on, the app stopped by the rider from Android's list of active apps: no notification afterwards",
    platforms: ['android'],
    unsupported: { ios: 'the list of active apps is Android’s' },
    permissions: { location: 'granted', notifications: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'webview-reset',
    file: 'webview-reset.yaml',
    phases: [
      'reminder.yaml',
      { resetWebView: true },
      'webview-reset.yaml',
      { drive: ROUTE_22_TO_HSNU, speed: 8 },
      'reminder-alert.yaml',
      { waitMs: 26_000 }, // the alert's repeats, whose banners cover the bar
      'reminder-dismiss.yaml',
    ],
    covers: 'reminder on, the WebView process killed (memory pressure): page back, map drawn, journey reattached, the alert still comes',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted', notifications: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'portrait',
    file: 'portrait.yaml',
    covers: 'a phone turned on its side: the app stays upright, home as it was',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
    // An app that turned would be drawn across the same screen, or give a screenshot of another shape (which fails the comparison).
    after: cameraChecks([['map-upright', 'map-turned', 'same']]),
  },
  {
    name: 'display-settings',
    file: 'display-stop.yaml',
    phases: [
      'display-stop.yaml',
      { page: rememberText, shot: 'stop-before' },
      { display: { fontScale: 1.3 } },
      { page: sheetKept('#cards', TIMES.stop, { larger: true }), shot: 'stop-large-text' },
      // The largest size: a next arrival is whole with no drag (ui/large-text.css)
      { display: { fontScale: 2 } },
      {
        page: `${sheetKept('#cards', TIMES.stop, { larger: true })} || (${arrivalInView})() || (${arrowInButton})() || (${lettersInDisc})()`,
        shot: 'stop-largest-text',
      },
      { display: { fontScale: 1.3 } },
      { page: sheetKept('#cards', TIMES.stop, { larger: true }) },
      'display-route.yaml',
      // Display size, one step larger (the gate's screen is 420 dpi)
      { display: { density: 480 } },
      { page: sheetKept('#route-sheet', TIMES.route, { larger: true, dpi: 480 }), shot: 'route-large-display' },
      { display: { fontScale: 1, density: 420 } },
      { page: sheetKept('#route-sheet', TIMES.route), shot: 'route-text-back' },
      'display-plan.yaml',
      { page: pickDestination },
      { display: { fontScale: 1.3 } },
      { page: sheetKept('#plan-sheet', TIMES.plan, { ...atNight, larger: true }), shot: 'plan-large-text' },
      // Turned on its side, a phone stays upright; unfolded into a large screen (800 dp), the same running app turns.
      { display: { rotation: 1 } },
      { screen: 'portrait', shot: 'plan-phone-turned' },
      { display: { size: '1600x2560', density: 320 } },
      { screen: 'landscape', shot: 'plan-large-screen-turned' },
      { page: sheetKept('#plan-sheet', TIMES.plan, { ...atNight, larger: true, dpi: 320 }) },
      { display: { size: 'reset', density: 420 } },
      { screen: 'portrait', shot: 'plan-folded-again' },
      { page: sheetKept('#plan-sheet', TIMES.plan, { ...atNight, larger: true }) },
    ],
    covers:
      'font size, display size, a turn and a fold changed while a stop, a route and a plan are open: the app does not start again, the sheet stays, the text grows with no time cut; upright on a phone, turning on a large screen',
    platforms: ['android'],
    unsupported: {
      ios: 'the page does not follow the iPhone text size, and the Simulator has no fold',
      'android-native': 'this renderer builds itself afresh at a new display size, which starts the page again',
    },
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'offline-restart',
    file: 'offline-restart.yaml',
    covers: 'warm restart in airplane mode: map drawn from cache, nearby panel on fixture data',
    platforms: ['android'],
    unsupported: { ios: 'the Simulator shares the Mac network and cannot go offline on its own' },
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  // ---- on the replay build: the live data path and the OTA check, against the runner's replay server (lib/replay.mjs) ----
  {
    name: 'regional-stops',
    file: 'regional-stops.yaml',
    replay: { dataset: 'newer' },
    phases: [{ launch: true }, 'regional-stops.yaml'],
    covers: "in Taichung, a scheduled region's stops are drawn with nothing open, and a tap on one opens it",
    platforms: ['ios'],
    unsupported: { android: 'the page draws the stops there: the browser flow region-beside-stop' },
    permissions: { location: 'granted' },
    at: TAICHUNG,
    // What the map's stops cost (StopCatalogLoader's and the controller's log lines), kept beside the screenshots.
    async after(_driver, _dev, dir) {
      const lines = readFileSync(join(dir, 'app.log'), 'utf8')
        .split('\n')
        .filter(l => l.includes('[tpbus] stop catalog'));
      writeFileSync(join(dir, 'stop-catalog.txt'), lines.join('\n') + '\n');
    },
  },
  {
    name: 'dataset-refresh',
    file: 'dataset-refresh.yaml',
    replay: { dataset: 'newer' },
    phases: [
      { launch: true },
      { waitFor: { path: MARKED_FEED, scenario: 'newer', complete: true } },
      'replay-ready.yaml',
      'dataset-marked.yaml',
      // The next launch must come from the stored dataset, not a download: the host is down now.
      { replay: { dataset: 'down' } },
      'dataset-refresh.yaml',
    ],
    covers:
      'cold launch on the bundled (stale) dataset, refreshed from the host: the newer dataset is shown, then kept across a restart with the host down',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'dataset-recover',
    file: 'dataset-kept.yaml',
    replay: { dataset: 'corrupt' },
    phases: [
      { launch: true },
      { waitFor: { path: MARKED_FEED, scenario: 'corrupt', complete: true } },
      'replay-ready.yaml',
      'dataset-kept.yaml',
      // The host is fixed: the app's next attempt (one, two or four minutes after a failure, src/data/cache.ts) must take the newer
      // dataset. Attempts made during the Maestro phases above got the corrupt files too (the runner answers them before switching).
      { replay: { dataset: 'newer' } },
      { waitFor: { path: MARKED_FEED, scenario: 'newer', complete: true }, timeout: 330_000 },
      'dataset-marked.yaml',
    ],
    covers: 'a corrupt dataset download: the last good dataset stays in use, and the next attempt takes the newer one',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'dataset-interrupted',
    file: 'dataset-interrupted.yaml',
    replay: { dataset: 'interrupted' },
    phases: [
      { launch: true },
      { waitFor: { path: MARKED_FEED, scenario: 'interrupted' } },
      'replay-ready.yaml',
      'dataset-kept.yaml',
      'dataset-interrupted.yaml',
    ],
    covers: 'a download cut off mid-file: the last good dataset stays in use, and the home sheet says the stop data could not be updated',
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'ota-rejected',
    file: 'ota-rejected.yaml',
    replay: { ota: 'incompatible' },
    phases: [
      { launch: true },
      { waitFor: { path: OTA_MANIFEST, scenario: 'incompatible', complete: true } },
      'replay-ready.yaml',
      'ota-kept.yaml',
      { check: noBundleDownload },
      'ota-rejected.yaml',
    ],
    covers:
      "a newer OTA bundle that needs a newer native binary: never downloaded, the running version kept across a restart, the home sheet's app-update note, which Later puts away (ota-applied is its positive control: same key, host and manifest)",
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
  {
    name: 'ota-applied',
    file: 'ota-applied.yaml',
    replay: { ota: 'newer' },
    phases: [
      { launch: true },
      { waitFor: { path: OTA_BUNDLE, scenario: 'newer', complete: true } },
      'replay-ready.yaml',
      'ota-applied.yaml',
    ],
    covers:
      "a newer OTA bundle for this binary: downloaded, running after a restart, and still after one that stayed up past the updater's appReadyTimeout (confirmed, not rolled back)",
    platforms: ['ios', 'android'],
    permissions: { location: 'granted' },
    at: XINYI_DUNHUA,
  },
];

/**
 * One flow's verdict on one platform from its attempts (in order; the last decides) and its known-issue mark, if any.
 * @param {{ ok: boolean, reason?: string }[]} attempts
 * @param {Known} [known]
 * @returns {{ status: 'passed'|'flaky'|'failed'|'known', reason?: string }}
 */
export function verdict(attempts, known) {
  const last = attempts.at(-1);
  if (!last) return { status: 'failed', reason: 'no attempt ran' };
  if (last.ok) {
    const flaky = attempts.length > 1;
    const notes = [flaky && `failed first: ${attempts[0].reason}`, known && `passes now: remove the known-issue mark (${known.issue})`];
    return { status: flaky ? 'flaky' : 'passed', reason: notes.filter(Boolean).join('; ') || undefined };
  }
  if (known && known.match.test(last.reason ?? '')) return { status: 'known', reason: `${known.issue}: ${last.reason}` };
  return { status: 'failed', reason: last.reason };
}

/**
 * The run's exit status: 1 when a flow failed, 3 when a requested platform did not run at all (missing toolchain) or nothing ran, else 0.
 * A run that tested nothing is never a pass for a script.
 */
export function exitCode(results) {
  if (results.some(r => r.status === 'failed')) return 1;
  const ran = results.filter(r => r.status !== 'not-run' && r.status !== 'unsupported');
  if (!ran.length || results.some(r => r.status === 'not-run')) return 3;
  return 0;
}

const ICON = { passed: 'pass', flaky: 'FLAKY', failed: 'FAIL', known: 'known issue', unsupported: 'unsupported', 'not-run': 'not run' };

/** The run's summary as Markdown: one row per flow, one column per platform, then every reason. */
export function summarize({ commit, dirty, versions, results }) {
  const platforms = [...new Set(results.map(r => r.platform))];
  const flows = [...new Set(results.map(r => r.flow))];
  const cell = (flow, platform) => {
    const r = results.find(x => x.flow === flow && x.platform === platform);
    return r ? `${ICON[r.status]}${r.seconds !== undefined ? ` (${r.seconds} s)` : ''}` : '';
  };
  const devices = platforms.map(p => {
    const r = results.find(x => x.platform === p && x.device);
    return `${p}: ${r ? `${r.device}, ${r.os}` : 'none'}`;
  });
  const counts = Object.keys(ICON)
    .map(s => [s, results.filter(r => r.status === s).length])
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${ICON[s]}`)
    .join(', ');
  return [
    `# Native regression gate: ${commit}${dirty ? ' (uncommitted changes)' : ''}`,
    '',
    `${counts}. ${devices.join('; ')}. Maestro ${versions.maestro ?? 'absent'}${versions.xcode ? `, ${versions.xcode}` : ''}.`,
    '',
    `| Flow | ${platforms.join(' | ')} |`,
    `| --- | ${platforms.map(() => '---').join(' | ')} |`,
    ...flows.map(f => `| ${f} | ${platforms.map(p => cell(f, p)).join(' | ')} |`),
    '',
    ...results.filter(r => r.reason).map(r => `- ${r.platform} ${r.flow} (${ICON[r.status]}): ${r.reason}`),
    '',
  ].join('\n');
}
