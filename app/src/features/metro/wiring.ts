// features/metro/wiring: the station card's hooks into the app (in the metro chunk, off the launch bundle): the map card's ✕ and buttons,
// the map's station taps, and switching both with the layer (taps and search find stations only while it shows in full).
import { FOV_DEG } from '../../core/fit';
import type { HitTarget, MetroSelection } from '../../renderer-api';
import type { MapCard } from '../../ui/map-card';
import type { MetroStations, MetroStationsDeps, StationEnd } from './controller';

/** What the station card needs from the app (app/metro-map hands it over). */
export interface MetroStationDeps extends Omit<MetroStationsDeps, 'card' | 'select' | 'lang' | 'room' | 'settled'> {
  /** The bottom card over the map, created on demand. */
  card(): MapCard;
  /** A station's card opened (usage). */
  used(): void;
  /** MRT stations joined or left the search results' source: search redraws. */
  searchChanged(): void;
}

export interface MetroStationWiring {
  /** The layer shows in full (true) or not: taps and search follow; the card closes when it goes. */
  setLive(live: boolean): void;
  section(q: string): { html: string; count: number; at: 'first' | 'near' | 'last' } | null;
  choose(i: number): void;
  /** Plan a trip to the `i`th station row. */
  plan(i: number): void;
  /** The open card's station as a trip end (null: no card). */
  end(): StationEnd | null;
}

/** Still for this long is settled; after this long it is taken as it is (ms). */
const STILL_MS = 120,
  STILL_MAX_MS = 600;

/** Runs a callback once `read` has kept its value for STILL_MS, looked at each frame. */
export function whenStill(read: () => unknown): (then: () => void) => void {
  return then => {
    const start = performance.now();
    let since = start,
      last = read();
    const look = () => {
      const now = performance.now(),
        v = read();
      if (v !== last) [last, since] = [v, now];
      if (now - since >= STILL_MS || now - start >= STILL_MAX_MS) then();
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  };
}

/** MapLibre Native's vertical field of view. */
const NATIVE_FOV_DEG = 36.87;
const cardEl = () => document.getElementById('mapcard');

export function wireStations(
  make: (deps: MetroStationsDeps) => MetroStations,
  st: MetroStationDeps,
  app: {
    lang: MetroStationsDeps['lang'];
    /** The native map draws (its field of view is MapLibre Native's). */
    native: boolean;
    select(sel: MetroSelection | null): void;
    setTaps?(hitsAt: ((c: readonly [number, number]) => readonly HitTarget[]) | null, onTap: ((markId: string) => void) | null): void;
  },
): MetroStationWiring {
  let wired = false;
  const card = () => {
    const mc = st.card();
    if (!wired) {
      wired = true;
      mc.onMetroClose = () => s.closed();
      mc.onMetroClick = t => s.click(t);
    }
    return mc;
  };
  const s = make({
    ...st,
    lang: app.lang,
    card: {
      showMetro: html => card().showMetro(html),
      close: () => card().close(),
      isOpen: () => card().isOpen(),
      get kind() {
        return card().kind;
      },
    },
    select: app.select,
    // The card's place in the layout, not on screen: it slides in.
    room: () => ({ height: innerHeight, cardTop: cardEl()?.offsetTop ?? innerHeight, fovDeg: app.native ? NATIVE_FOV_DEG : FOV_DEG }),
    settled: whenStill(() => cardEl()?.offsetTop),
  });
  let live = false;
  let lang = app.lang();
  return {
    setLive: on => {
      if (!on) s.close();
      else if (app.lang() !== lang) {
        // the language changed: the open card is redrawn (not on every sync: one comes with each camera settle, and a redraw moves focus)
        lang = app.lang();
        s.relabel();
      }
      if (on === live) return;
      live = on;
      app.setTaps?.(
        on ? c => s.hitsAt(c) : null,
        on
          ? c => {
              st.used();
              s.tap(c);
            }
          : null,
      );
      st.searchChanged();
    },
    section: q => (live ? s.section(q) : null),
    plan: i => s.planFromSearch(i),
    end: () => s.end(),
    choose: i => {
      st.used();
      s.openFromSearch(i);
    },
  };
}
