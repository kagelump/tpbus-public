// features/metro/wiring: the station card's hooks into the app (in the metro chunk, off the launch bundle): the map card's ✕ and buttons,
// the map's station taps, and switching both with the layer (taps and search find stations only while it shows in full).
import type { HitTarget, MetroSelection } from '../../renderer-api';
import type { MapCard } from '../../ui/map-card';
import type { MetroStations, MetroStationsDeps } from './controller';

/** What the station card needs from the app (app/metro-map hands it over). */
export interface MetroStationDeps extends Omit<MetroStationsDeps, 'card' | 'select' | 'lang'> {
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
  section(q: string): { html: string; count: number; top: boolean } | null;
  choose(i: number): void;
}

export function wireStations(
  make: (deps: MetroStationsDeps) => MetroStations,
  st: MetroStationDeps,
  app: {
    lang: MetroStationsDeps['lang'];
    select(sel: MetroSelection | null): void;
    setTaps?(hitsAt: ((c: readonly [number, number]) => readonly HitTarget[]) | null, onTap: ((complex: string) => void) | null): void;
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
  });
  let live = false;
  return {
    setLive: on => {
      if (!on) s.close();
      else s.relabel(); // the language may have changed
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
    choose: i => {
      st.used();
      s.openFromSearch(i);
    },
  };
}
