// Coming back to an app left open in another city (core/launch-return): the map and the zero-state sheet go to the rider once, unless
// they touch the app first or have something open. Its own chunk, loaded after launch (app/bootstrap.ts): nothing here runs before then.
import { distM } from '../../core/geo';
import { type Lang, tr } from '../../core/i18n';
import { awayLong, RETURN_FAR_M, RETURN_WAIT_MS, returnStep, type Leave } from '../../core/launch-return';
import type { LatLon } from '../../core/nearby';
import type { ReadStore } from '../../core/store';
import type { DeviceFix, LocationState } from '../../ports/location';

export interface ReturnDeps {
  location: ReadStore<LocationState>;
  /** Touches on a native map, which never reach the page. */
  touched: { on(fn: () => void): () => void };
  /** Launch is still centring by itself (nobody has touched the app since it opened). */
  launching(): boolean;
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
const TOUCHES = ['pointerdown', 'wheel', 'keydown'] as const;

/** Watch for returns until the returned function is called. */
export function watchReturns(
  d: ReturnDeps,
  doc: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'> = document,
): () => void {
  let left: Leave | null = null;
  /** The return being waited on: where the rider was before, and when they came back. */
  let back: { from: LatLon; at: number } | null = null;
  /** This return is dealt with (moved, not needed, touched or too late): the next departure is a new one. */
  const done = () => {
    left = back = null;
  };
  const onVisibility = () => {
    if (doc.hidden) {
      if (back && d.now() - back.at > RETURN_WAIT_MS) done();
      back = null;
      const f = d.location.get().fix;
      left ??= { at: d.now(), fix: f && f.source !== 'saved' ? { lat: f.lat, lon: f.lon } : null }; // looked at and left again untouched: still the first departure
    } else if (awayLong(left, d.now()) && !d.launching()) back = { from: left.fix, at: d.now() };
    else done();
  };
  const onFix = (f: DeviceFix) => {
    if (!back) return;
    if (d.now() - back.at > RETURN_WAIT_MS) return done();
    const step = returnStep(back.from, back.at, {
      lat: f.lat,
      lon: f.lon,
      accuracy: f.accuracyM,
      takenAt: f.takenAt,
      saved: f.source === 'saved',
    });
    if (step === 'wait') return;
    done();
    const [lon, lat] = d.view(),
      here = { lat: f.lat, lon: f.lon },
      follows = d.following();
    if (step === 'stay' || !d.bare() || !d.inCoverage(here)) return;
    if (!follows && distM(lat, lon, f.lat, f.lon) < RETURN_FAR_M) return;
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
