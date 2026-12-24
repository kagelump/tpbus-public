/**
 * The MRT layer's wiring (contract §21): whether this install may show it (core/metro-gate), how the screen wants it (normal, dim or
 * hidden), the Settings switch, and handing the map its style. The GL map gets the style once the first view has drawn, so the
 * network is read off the launch's path; the native map compiles it into its base style at start (renderers/native-metro.ts).
 */
import { metroLayerAllowed, metroLayerState, type MetroFocus } from '../core/metro-gate';
import type { HitTarget, MetroLayerState, MetroSelection } from '../renderer-api';
import type { MetroStyle } from '../core/metro-style';
import { provideNativeMetro } from '../renderers/native-metro';
import { tr, type Lang } from '../core/i18n';

import type { GeoFetch, MetroStationDeps, MetroStationWiring } from '../features/metro';
import type { MetroNetwork } from '../core/metro';

export interface MetroMapDeps {
  readonly map: {
    readonly kind: 'native' | 'gl';
    setMetro(state: MetroLayerState): void;
    setMetroStyle(style: MetroStyle | null): void;
    setMetroTaps?(hitsAt: ((c: readonly [number, number]) => readonly HitTarget[]) | null, onTap: ((markId: string) => void) | null): void;
  };
  /** The station card and search (step 3); absent: the layer only. */
  readonly stations?: MetroStationDeps;
  readonly fetch: GeoFetch;
  readonly lang: () => Lang;
  readonly showMetro: () => boolean;
  /** The app's native version, or null on the web. */
  readonly nativeVersion: (() => Promise<string | null>) | null;
  readonly focus: () => MetroFocus;
  readonly el: (id: string) => HTMLElement;
}

export interface MetroMap {
  /** Registers the native map's style hook; call before the map starts. */
  provideNative(): void;
  /** The first view has drawn: the GL map may take its style from now on. */
  mapUp(): void;
  /** Brings the layer, the Settings section and the GL style in line with the switch and the screen. */
  sync(): void;
  /** Paints the Settings switch. */
  paint(): void;
  /** MRT stations in search (null until the stations are in, and while the layer is off). */
  searchSection(q: string): { html: string; count: number; at: 'first' | 'near' | 'last' } | null;
  /** A station chosen in search: its card opens and the map goes there. */
  searchChoose(i: number): void;
  /** Plan a trip to a station found in search. */
  searchPlan(i: number): void;
  /** The open station card's station as a trip end (null: no card). */
  openEnd(): ReturnType<MetroStationWiring['end']>;
  /** The network for the trip planner, whatever the layer switch says; null where the MRT may not show yet (an older native build). */
  network(): Promise<MetroNetwork | null>;
}

export function wireMetroMap(d: MetroMapDeps): MetroMap {
  let allowedP: Promise<boolean> | null = null;
  const allowed = () =>
    (allowedP ??= d.nativeVersion
      ? d
          .nativeVersion()
          .then(v => metroLayerAllowed(true, v))
          .catch(() => false)
      : Promise.resolve(true));
  /** The language of the style handed to the GL map (null: none handed over). */
  let glLang: Lang | null = null;
  let up = false;
  /** The open station's ring and exits. */
  let selected: MetroSelection | undefined;
  /** The station card, taps and search (features/metro/wiring), loaded once the layer first shows in full. */
  let stations: MetroStationWiring | null = null;
  let stationsP: Promise<unknown> | null = null;
  let live = false;
  const loadStations = (st: MetroStationDeps) =>
    (stationsP ??= import('../features/metro')
      .then(m =>
        m.startMetroStations(d.fetch, st, {
          lang: d.lang,
          setTaps: d.map.setMetroTaps?.bind(d.map),
          native: d.map.kind === 'native',
          select: sel => {
            selected = sel ?? undefined;
            void allowed().then(ok => d.map.setMetro(metroLayerState(ok && d.showMetro(), d.focus(), selected)));
          },
        }),
      )
      .then(w => {
        if (!w) return (stationsP = null); // unreadable: asked for again on the next change
        stations = w;
        w.setLive(live);
      })
      .catch(() => (stationsP = null)));
  const sync = () => {
    void allowed().then(ok => {
      const on = ok && d.showMetro();
      d.el('layerstitle').hidden = d.el('layers').hidden = !ok;
      live = on && up && d.focus() === 'normal';
      if (live && d.stations) void loadStations(d.stations);
      stations?.setLive(live);
      d.map.setMetro(metroLayerState(on, d.focus(), selected));
      if (d.map.kind !== 'gl' || !up) return;
      const lang = on ? d.lang() : null;
      if (lang === glLang) return;
      glLang = lang;
      if (!lang) return d.map.setMetroStyle(null);
      void import('../features/metro')
        .then(m => m.metroStyle(d.fetch, lang))
        .then(style => {
          if (glLang !== lang) return;
          if (style) d.map.setMetroStyle(style);
          else glLang = null; // unreadable: the next change tries again
        })
        .catch(() => {
          if (glLang === lang) glLang = null; // only the latest request's failure: the next change tries again
        });
    });
  };
  return {
    provideNative: () =>
      provideNativeMetro({
        version: __APP_VERSION__,
        wanted: () => ({ on: d.showMetro(), lang: d.lang() }),
        build: async lang => ((await allowed()) ? (await import('../features/metro')).nativeMetroFragment(d.fetch, lang as Lang) : null),
      }),
    mapUp: () => {
      up = true;
      sync();
    },
    sync,
    searchSection: q => stations?.section(q) ?? null,
    searchPlan: i => stations?.plan(i),
    openEnd: () => stations?.end() ?? null,
    network: () => allowed().then(ok => (ok ? import('../features/metro').then(m => m.loadMetroNetwork(d.fetch)) : null)),
    // Search can close back onto an open stop or route (focus not the free map): the card would sit there with no ring, so it does not open.
    searchChoose: i => {
      if (d.focus() === 'normal') stations?.choose(i);
    },
    paint: () => {
      const b = d.el('metrobtn');
      b.querySelector('.lab-name')!.textContent = tr(d.lang(), '捷運', 'MRT');
      b.setAttribute('aria-checked', String(d.showMetro()));
      d.el('layerstitle').textContent = tr(d.lang(), '地圖圖層', 'Map layers');
    },
  };
}
