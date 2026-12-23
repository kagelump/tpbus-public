// Coming back to an app left open in another city (core/launch-return): the map and the zero-state sheet go to the rider once, unless
// they touch the app first or have something open; a map never touched goes after any absence. Its own chunk, loaded after launch (app/bootstrap.ts): nothing here runs before then.
import { distM } from '../../core/geo';
import { type Lang, tr } from '../../core/i18n';
import { awayLong, RETURN_FAR_M, RETURN_NEAR_M, RETURN_WAIT_MS, returnStep, type Leave } from '../../core/launch-return';
import type { LatLon } from '../../core/nearby';
import type { ReadStore } from '../../core/store';
import type { DeviceFix, LocationState } from '../../ports/location';

export interface ReturnDeps {
  location: ReadStore<LocationState>;
  /** Touches on a native map, which never reach the page. */
  touched: { on(fn: () => void): () => void };
  /** `pending`: launch is still centring by itself. `used`: someone has touched the app, or a link opened it, since it started. */
  launch: { readonly pending: boolean; readonly used: boolean };
  /** Only the map and the zero-state sheet show: no stop, route, plan, search, reminder, card, menu or dialog is open. */
  bare(): boolean;
  /** The middle of the map: [lon, lat]. */
  view(): readonly [number, number];
  /** The map already follows the rider (◎'s 3D): it moves by itself. */
  following(): boolean;
  inCoverage(at: LatLon): boolean;
  centre(at: LatLon): void;
  /** Rank the zero-state sheet from the rider, whatever it was ranked from. */
  rankFrom(fix: LatLon & { accuracy: number | null }): void;
  announce(text: string): void;
  lang(): Lang;
  now(): number;
}
const TOUCHES = ['pointerdown', 'click', 'wheel', 'keydown'] as const; // a screen reader's tap is only a click

/** Watch for returns until the returned function is called. */
export function watchReturns(
  d: ReturnDeps,
  doc: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'> = document,
): () => void {
  let left: Leave | null = null;
  /** The return being waited on: when they came back, and where the rider was before (null: the map was never touched, so where it is). */
  let back: { from: LatLon | null; at: number } | null = null;
  /** This return is dealt with (moved, not needed, touched or too late): the next departure is a new one. */
  const done = () => {
    left = back = null;
  };
  const onVisibility = () => {
    if (doc.hidden) {
      d.announce(''); // the same words after the next return are news again to a screen reader
      if (back && d.now() - back.at > RETURN_WAIT_MS) done();
      back = null;
      const f = d.location.get().fix;
      left ??= { at: d.now(), fix: f && f.source !== 'saved' ? { lat: f.lat, lon: f.lon } : null }; // looked at and left again untouched: still the first departure
    } else if (d.launch.pending) done();
    else if (!d.launch.used) back = { from: null, at: d.now() };
    else if (awayLong(left, d.now())) back = { from: left.fix, at: d.now() };
    else done();
  };
  const onFix = (f: DeviceFix) => {
    if (!back) return;
    const { from } = back;
    // A map nobody touched has nobody reading it: it goes to them however late, and as near as the sheet ranks again.
    if (from && d.now() - back.at > RETURN_WAIT_MS) return done();
    const [lon, lat] = d.view(),
      farM = from ? RETURN_FAR_M : RETURN_NEAR_M,
      here = { lat: f.lat, lon: f.lon };
    const fix = { ...here, accuracy: f.accuracyM, takenAt: f.takenAt, saved: f.source === 'saved' };
    const step = returnStep(from ?? { lat, lon }, back.at, fix, farM);
    if (step === 'wait') return;
    done();
    const follows = d.following();
    if (step === 'stay' || !d.bare() || !d.inCoverage(here)) return;
    if (!follows && distM(lat, lon, f.lat, f.lon) < farM) return;
    if (!follows) d.centre(here);
    d.rankFrom({ ...here, accuracy: f.accuracyM });
    d.announce(tr(d.lang(), '已移到你目前的位置', 'Moved to your current location'));
  };
  const offs = [
    d.touched.on(done),
    d.location.subscribe((now, prev) => {
      if (now.fix && now.fix !== prev.fix) onFix(now.fix);
    }),
  ];
  doc.addEventListener('visibilitychange', onVisibility);
  for (const ev of TOUCHES) doc.addEventListener(ev, done, { capture: true, passive: true });
  return () => {
    for (const off of offs) off();
    doc.removeEventListener('visibilitychange', onVisibility);
    for (const ev of TOUCHES) doc.removeEventListener(ev, done, { capture: true });
  };
}
