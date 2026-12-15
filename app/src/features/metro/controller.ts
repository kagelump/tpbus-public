// features/metro/controller: the MRT stations once the network is in (its own chunk): taps on their discs (the page finds them from the
// tap's coordinate, contract §21), the station card, the ring and exits on the map, and the stations in search.
import { tr, type Lang } from '../../core/i18n';
import type { MetroNetwork } from '../../core/metro';
import { metroMarksNear, metroStationSheet, searchMetroStations, wantsMetro, type MetroSearchRow } from '../../core/metro-station';
import { metroMarks, type MetroMark } from '../../core/metro-style';
import type { HitTarget, MetroSelection } from '../../renderer-api';
import { esc } from '../../ui/cards';
import { CARD_REFRESH_MS, STATION_ZOOM, lineDisc, metroAnnounce, metroCardHtml, metroSelection } from './station';

export interface MetroStationsDeps {
  lang(): Lang;
  now(): number;
  /** The bottom card over the map (ui/map-card), by shape. */
  card: { showMetro(html: string): void; close(): void; isOpen(): boolean; readonly kind: string | null };
  /** The open station's ring and exits for the map (null: none). */
  select(sel: MetroSelection | null): void;
  /** The map's zoom now. */
  zoom(): number;
  /** Moves the map to the station (the camera director's `reveal`). */
  reveal(center: [number, number], zoom: number): void;
  announce(text: string): void;
  /** Plan a trip to a point (null: the planner is not available, so no button). */
  planTo: ((p: { name: string; lat: number; lon: number }) => void) | null;
  /** The rider's fix, for the nearest exit. */
  fix(): { lat: number; lon: number } | null;
}

export interface MetroStations {
  /** `metroStation` targets near a tap (§21). */
  hitsAt(coordinate: readonly [number, number]): HitTarget[];
  /** A station's disc was tapped (`complex`: its complex id): open its card, or close it when it is the open one. */
  tap(complex: string): void;
  /** Open a station's card from search: the map goes to it. */
  openFromSearch(i: number): void;
  /** The search section for `q`, or null. */
  section(q: string): { html: string; count: number; top: boolean } | null;
  /** The open card's station (null: none). */
  readonly open: string | null;
  /** Close the card (a stop or route opened, the layer hidden). */
  close(): void;
  /** The card went away on its own (its ✕, an empty-map tap, another card): drop the ring and exits. */
  closed(): void;
  /** A click in the open card (other than ✕): its plan-a-trip-here button. */
  click(target: HTMLElement): void;
  /** The UI language changed: redraw the open card. */
  relabel(): void;
}

export function createMetroStations(net: MetroNetwork, d: MetroStationsDeps): MetroStations {
  const marks = metroMarks(net);
  const complexOfMark = (m: MetroMark) => net.stationById.get(m.stations[0]!)?.complex ?? m.stations[0]!;
  /** A complex's biggest mark (its interchange disc), for the ring and the camera. */
  const markOf = (complex: string): MetroMark | null => {
    const ids = new Set((net.complexes.get(complex) ?? []).map(s => s.id));
    return [...marks].filter(m => m.stations.some(id => ids.has(id))).sort((a, b) => b.stations.length - a.stations.length)[0] ?? null;
  };
  let open: { complex: string; mark: MetroMark; name: string } | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let rows: MetroSearchRow[] = [];

  const render = () => {
    if (!open) return;
    const lang = d.lang();
    const sheet = metroStationSheet(net, open.complex, d.now(), lang);
    if (!sheet) {
      close();
      return null;
    }
    open.name = sheet.name;
    d.card.showMetro(metroCardHtml(sheet, lang, !!d.planTo));
    return sheet;
  };
  const show = (complex: string, mark: MetroMark, frame: boolean) => {
    open = { complex, mark, name: '' };
    const sheet = render();
    if (!sheet) return;
    d.select(metroSelection(net, mark, complex, d.fix()));
    d.announce(metroAnnounce(sheet, d.lang()));
    clearInterval(timer);
    timer = setInterval(render, CARD_REFRESH_MS);
    const z = d.zoom();
    if (frame || z < STATION_ZOOM - 1) d.reveal([mark.lon, mark.lat], Math.max(z, STATION_ZOOM));
  };
  /** The card went away (✕, another card, a stop opened): the ring and exits go with it. */
  const closed = () => {
    if (!open) return;
    open = null;
    clearInterval(timer);
    d.select(null);
  };
  const close = () => {
    if (!open) return;
    if (d.card.isOpen() && d.card.kind === 'metro') d.card.close(); // calls back closed()
    closed();
  };

  return {
    hitsAt: coordinate =>
      metroMarksNear(marks, coordinate, d.zoom()).map(({ mark, pt }) => ({
        kind: 'metroStation',
        id: complexOfMark(mark),
        screenDistancePt: pt,
      })),
    tap: complex => {
      if (open?.complex === complex) return close();
      const near = markOf(complex);
      if (near) show(complex, near, false);
    },
    openFromSearch: i => {
      const r = rows[i];
      const m = r && markOf(r.complex);
      if (r && m) show(r.complex, m, true);
    },
    section: q => {
      if (!wantsMetro(q)) return ((rows = []), null);
      const lang = d.lang();
      rows = searchMetroStations(net, marks, q, lang);
      if (!rows.length) return null;
      const chip = tr(lang, '捷運', 'MRT');
      const items = rows
        .map((r, i) => {
          const spoken = `${tr(lang, `捷運${r.name}站`, `${r.name} station`)}${tr(lang, '，', ', ')}${r.lines
            .map(l => (lang === 'en' && l.nameEn) || l.nameZh)
            .join(tr(lang, '、', ', '))}`;
          return `<li class="m"><button type="button" class="search-hit metro-hit" data-m="${i}" aria-label="${esc(spoken)}"><em aria-hidden="true">${esc(
            chip,
          )}</em><span class="search-hit-text" aria-hidden="true">${esc(r.name)}<small class="ms-hit-lines">${r.lines
            .map(l => lineDisc(l, 'ms-disc is-hit'))
            .join('')}</small></span></button></li>`;
        })
        .join('');
      return { html: items, count: rows.length, top: rows[0]!.score <= 1 };
    },
    get open() {
      return open?.complex ?? null;
    },
    close,
    closed,
    click: t => {
      if (!open || !d.planTo || !t.closest('.ms-plan')) return;
      const to = { name: tr(d.lang(), `捷運${open.name}站`, `${open.name} station`), lat: open.mark.lat, lon: open.mark.lon };
      close();
      d.planTo(to);
    },
    relabel: () => void render(),
  };
}
