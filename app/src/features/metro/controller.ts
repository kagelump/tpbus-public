// features/metro/controller: the MRT stations once the network is in (its own chunk): taps on their discs (the page finds them from the
// tap's coordinate, contract §21), the station card, the ring and exits on the map, and the stations in search.
import { tr, type Lang } from '../../core/i18n';
import type { MetroNetwork } from '../../core/metro';
import {
  metroFullName,
  metroMarksNear,
  metresPerPt,
  metroStationSheet,
  metroSectionAt,
  searchMetroStations,
  wantsMetro,
  type MetroSearchRow,
} from '../../core/metro-station';
import { metroMarks, type MetroMark } from '../../core/metro-style';
import type { HitTarget, MetroSelection } from '../../renderer-api';
import { METRO_DIRECT_PT } from '../../renderer-api/interaction';
import { goButtonHtml } from '../../ui/search';
import { CARD_REFRESH_MS, STATION_ZOOM, metroAnnounce, metroCardHtml, metroHitHtml, metroSelection } from './station';

/** A station as one end of a trip. */
export type StationEnd = { name: string; lat: number; lon: number; station: string; anyPlatform?: boolean };

export interface MetroStationsDeps {
  lang(): Lang;
  now(): number;
  /** The bottom card over the map (ui/map-card), by shape. */
  card: { showMetro(html: string): void; close(): void; isOpen(): boolean; readonly kind: string | null };
  /** The open station's ring and exits for the map (null: none). */
  select(sel: MetroSelection | null): void;
  /** The map's camera now, and the band its centre is the middle of (`framing`: what the chrome covers at the top and bottom). */
  camera(): { center: readonly [number, number]; zoom: number; bearing: number; pitch: number; framing: { top: number; bottom: number } };
  /** The screen's height and the open card's top edge on it (points): the station shows between the top chrome and the card. `fovDeg`:
   *  the map's vertical field of view. */
  room(): { height: number; cardTop: number; fovDeg: number };
  /** Calls `then` once the card has stopped moving with the sheet under it. */
  settled(then: () => void): void;
  /** Moves the map (the card is up when this is called). */
  reveal(center: [number, number], zoom: number): void;
  announce(text: string): void;
  /** Plan a trip to a point (null: the planner is not available, so no button). */
  planTo: ((p: StationEnd) => void) | null;
  /** The card's directions button: to the station, or from it when the rider is there; and its name now (absent: `planTo`). */
  planAt?: {
    go(p: StationEnd): void;
    label(p: StationEnd): string;
    /** A search row's button, by the same rule. */ row(p: StationEnd): void;
  };
  /** The rider's fix, for the nearest exit. */
  fix(): { lat: number; lon: number } | null;
  /** A station's card opened (search or a tap): where it is, for the home sheet to rank around; null: it closed. */
  opened?(at: { lat: number; lon: number } | null): void;
}

export interface MetroStations {
  /** `metroStation` targets near a tap (§21). */
  hitsAt(coordinate: readonly [number, number]): HitTarget[];
  /** A station's disc was tapped (`markId`: the tapped mark's, from its hit target): open its card, or close it when it is the open one. */
  tap(markId: string): void;
  /** Open a station's card from search: the map goes to it. */
  openFromSearch(i: number): void;
  /** The search section for `q`, or null. */
  section(q: string): { html: string; count: number; at: 'first' | 'near' | 'last' } | null;
  /** Plan a trip to the `i`th row of the last section. */
  planFromSearch(i: number): void;
  /** The open card's station (null: none). */
  readonly open: string | null;
  /** The open card's station as a trip end (null: no card). */
  end(): StationEnd | null;
  /** Close the card (a stop or route opened, the layer hidden). */
  close(): void;
  /** The card went away on its own (its ✕, an empty-map tap, another card): drop the ring and exits. */
  closed(): void;
  /** A click in the open card (other than ✕): its plan-a-trip-here button. */
  click(target: HTMLElement): void;
  /** The UI language changed: redraw the open card, and its name on the map. */
  relabel(): void;
}

type Tilt = { pitch: number; bearing: number };

/** The map centre that shows `at` `pt` points above the centre of the screen at `zoom` (`eye`: the camera's distance). */
function above(at: { lon: number; lat: number }, zoom: number, pt: number, cam: Tilt, eye: number): [number, number] {
  const k = Math.PI / 180,
    p = cam.pitch * k,
    b = cam.bearing * k,
    // Along the ground: tilted, the same distance on screen is a longer way, the more so the higher up.
    m = (pt / Math.max(0.2, Math.cos(p) - (pt * Math.sin(p)) / eye)) * metresPerPt(zoom, at.lat);
  // The centre lies straight down the screen from the station: the bearing's opposite.
  const east = -m * Math.sin(b),
    north = -m * Math.cos(b);
  return [at.lon + east / (111_320 * Math.cos(at.lat * k)), at.lat + north / 110_574];
}

/** The room the open station takes round its centre (points): its ring, and its name under it. */
const STATION_ROOM_PT = 44;

/** How far above the map's centre `at` is on screen (points; negative: below it): `above`, the other way round. */
function heightAbove(at: { lon: number; lat: number }, c: Tilt & { center: readonly [number, number]; zoom: number }, eye: number) {
  const k = Math.PI / 180,
    p = c.pitch * k,
    b = c.bearing * k,
    east = (at.lon - c.center[0]) * 111_320 * Math.cos(at.lat * k),
    north = (at.lat - c.center[1]) * 110_574,
    g = (north * Math.cos(b) + east * Math.sin(b)) / metresPerPt(c.zoom, at.lat);
  return (g * Math.cos(p)) / Math.max(0.2, 1 + (g * Math.sin(p)) / eye);
}

/** Below this zoom only a tap on a station's disc itself opens it (§21). */
export const METRO_NEAR_TAP_ZOOM = 14;

export function createMetroStations(net: MetroNetwork, d: MetroStationsDeps): MetroStations {
  const marks = metroMarks(net);
  const complexOfMark = (m: MetroMark) => net.stationById.get(m.stations[0]!)?.complex ?? m.stations[0]!;
  /** A mark's id in hit targets: its first station's (each station is in one mark), so a tap rings the disc tapped, not its complex's
   *  biggest (the Airport MRT's 台北車站 is 400 m from the BL/R one). */
  const markById = new Map(marks.map(m => [m.stations[0]!, m]));
  /** `byName`: opened from search, not by its disc. */
  let open: { complex: string; mark: MetroMark; name: string; byName: boolean } | null = null;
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
    d.card.showMetro(metroCardHtml(sheet, lang, d.planTo && (d.planAt?.label(end()!) || tr(lang, '到這裡的路線', 'Routes to here'))));
    return sheet;
  };
  const select = () => open && d.select(metroSelection(net, open.mark, open.complex, d.fix(), d.lang()));
  const show = (complex: string, mark: MetroMark, frame: boolean) => {
    open = { complex, mark, name: '', byName: frame };
    const sheet = render();
    if (!sheet) return;
    select();
    d.opened?.({ lat: mark.lat, lon: mark.lon });
    d.announce(metroAnnounce(sheet, d.lang()));
    clearInterval(timer);
    timer = setInterval(render, CARD_REFRESH_MS);
    // Once the card is where it stays: the home sheet under it takes the station's stops, and its new height moves the card.
    d.settled(() => open?.mark === mark && clear(mark, frame));
  };
  /** Moves the map so that the station shows between the top chrome and the card: always from search or from far out; close in, a tap
   *  leaves the map where it is unless one of them covers the station. */
  const clear = (mark: MetroMark, frame: boolean) => {
    const cam = d.camera(),
      { height, cardTop, fovDeg } = d.room(),
      eye = height / 2 / Math.tan((fovDeg * Math.PI) / 360),
      { top, bottom } = cam.framing,
      centre = (top + height - bottom) / 2,
      y = centre - heightAbove(mark, cam, eye),
      far = frame || cam.zoom < STATION_ZOOM - 1;
    if (far || y > cardTop - STATION_ROOM_PT || y < top + STATION_ROOM_PT) {
      const zoom = far ? Math.max(cam.zoom, STATION_ZOOM) : cam.zoom;
      d.reveal(above(mark, zoom, centre - (top + cardTop) / 2, cam, eye), zoom);
    }
  };
  /** The card went away (✕, another card, a stop opened): the ring and exits go with it. */
  const closed = () => {
    if (!open) return;
    open = null;
    clearInterval(timer);
    d.select(null);
    d.opened?.(null);
  };
  const close = () => {
    if (!open) return;
    if (d.card.isOpen() && d.card.kind === 'metro') d.card.close(); // calls back closed()
    closed();
  };

  const end = (): StationEnd | null =>
    open && {
      name: metroFullName(open.name, d.lang()),
      lat: open.mark.lat,
      lon: open.mark.lon,
      station: open.mark.stations[0]!,
      ...(open.byName ? { anyPlatform: true } : {}),
    };

  return {
    hitsAt: coordinate => {
      const z = d.camera().zoom;
      return (
        metroMarksNear(marks, coordinate, z)
          // At city zooms a station's touch area covers much of the map: off its disc a tap there is a bare-map tap (it closes a card).
          .filter(({ pt }) => z >= METRO_NEAR_TAP_ZOOM || pt <= METRO_DIRECT_PT)
          .map(({ mark, pt }) => ({ kind: 'metroStation' as const, id: mark.stations[0]!, screenDistancePt: pt }))
      );
    },
    tap: markId => {
      const mark = markById.get(markId);
      if (!mark) return;
      const complex = complexOfMark(mark);
      if (open?.complex === complex && open.mark === mark) return close();
      show(complex, mark, false);
    },
    openFromSearch: i => {
      const r = rows[i];
      const m = r && marks.find(x => x.stations.includes(r.station));
      if (r && m) show(r.complex, m, true);
    },
    planFromSearch: i => {
      const r = rows[i];
      if (r)
        (d.planAt?.row ?? d.planTo)?.({
          name: metroFullName(r.name, d.lang()),
          lat: r.lat,
          lon: r.lon,
          station: r.station,
          anyPlatform: true,
        });
    },
    section: q => {
      if (!wantsMetro(q)) return ((rows = []), null);
      const lang = d.lang();
      rows = searchMetroStations(net, marks, q, lang, d.fix());
      if (!rows.length) return null;
      const items = rows
        .map(
          (r, i) =>
            `<li class="m go"><button type="button" class="search-hit metro-hit" data-m="${i}">${metroHitHtml(r, lang)}</button>${goButtonHtml(metroFullName(r.name, lang), `metro:${r.complex}`, lang, d.planAt?.label({ name: r.name, lat: r.lat, lon: r.lon, station: r.station }))}</li>`,
        )
        .join('');
      return { html: items, count: rows.length, at: metroSectionAt(rows) };
    },
    get open() {
      return open?.complex ?? null;
    },
    end,
    close,
    closed,
    click: t => {
      const to = t.closest('.ms-plan') && end();
      if (!to || !d.planTo) return;
      close();
      (d.planAt?.go ?? d.planTo)(to);
    },
    relabel: () => {
      if (render()) select(); // its name on the map too
    },
  };
}
