import type { Place, Route, StaticIndex } from './types';
import { type Lang, englishName, nameFor, routeNameText, DEFAULT_LANG } from './i18n';
import { labelParts, type LabelParts } from './route-label';
import { formerNote, formerNumber } from './former-routes';
import { operatorText } from './operator-name';
import { COMPASS } from './label';
import { distM } from './geo';

export const norm = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/臺/g, '台')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase();
/** A train station's name with its word for "station" as one: 車站 for 火車站, "station" for Sta., Rail Sta. and Train Station. Riders and
 *  the feeds use them alike (桃園車站 is the stop 桃園火車站). */
export const oneStation = (s: string) =>
  s.replace(/火車站/g, '車站').replace(/\b((rail(way)?|train)\s+st[ation]*|sta(tion)?)\b\.?/gi, 'station');
export type SearchHit =
  | { kind: 'place'; placeId: string; label: string; sub: string; score: number; dropOffOnly?: true }
  | {
      kind: 'route';
      routeId: string;
      routeName: string;
      routeNameEn: string;
      routeIds: string[];
      label: string;
      sub: string;
      score: number;
    };
export interface SearchIndex {
  places: { p: Place; k: string; kEn: string; aliases: string[]; a: string }[];
  routes: {
    id: string;
    name: string;
    nameEn: string;
    k: string;
    kEn: string;
    /** Other names the route is found by: a trunk's former number in both languages (core/former-routes). */
    alt: string[];
    /** Keys read as abbreviations (abbreviationScore): the Chinese name, and for a route named by its two ends (林口-臺北車站) the
     *  ends swapped too, since riders name either end first. */
    short: string[];
    /** Its terminals as whole-name keys (terminalKeys): a query naming one finds the route, below every name match. */
    ends: string[];
    sub: string;
    subEn: string;
    parts: LabelParts[];
  }[];
}
export interface SearchOptions {
  /** Routes above stops (the bus route keypad is up); stops still follow. */
  routesFirst?: boolean;
  /** A small per-route boost (0–3, core/route-keys nearbyBoost): reorders routes of the same match quality, never above a better match. */
  routeBoost?: (routeId: string) => number;
  /** The city or county a stop is in (core/stop-city), when that is known: named on the stop rows when they span more than one. */
  cityOf?: (p: Place) => CityName | undefined;
  /** What a stop's Chinese-only name or address says of its spot, in English (core/stop-city): for English rows of one name. */
  spotEn?: (p: Place) => string;
  /** The street of a Chinese address, for English rows of one name; '' when it is not to be shown (core/stop-city). */
  streetEn?: (address?: string) => string;
}
export interface CityName {
  zh: string;
  en: string;
}

/** A label named by its ends: two or more parts joined by a dash outside brackets, each with a Chinese character (林口-臺北車站,
 *  汐止-台北101, 湯泉-十四張-大坪林). Not a departure-time variant (F151-0605), whose second part is a time, and not a dash inside a
 *  bracketed note (小9(台灣好行-北投竹子湖)). */
const HAN = /\p{Script=Han}/u;
/** Hyphen-minus, hyphen, non-breaking hyphen, en and em dash (NFKC already folds the full-width －). */
const DASHES = new Set(['-', '‐', '‑', '–', '—']);
function ends(name: string): string[] {
  const parts: string[] = [];
  let depth = 0,
    cur = '';
  for (const c of name.normalize('NFKC')) {
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && DASHES.has(c)) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  return parts;
}
/** An end named after an MRT (or light rail) station is said without its 捷運 / 輕軌 prefix as often as with it (捷運新店站-坪林 is
 *  新店坪林). A trailing 站 needs no rule: the abbreviation skips it. */
const MRT = /^(?:捷運|輕軌|[ml]rt)/;
function shortKeys(name: string): string[] {
  const k = norm(name);
  const e = ends(name);
  if (e.length < 2 || !e.every(p => HAN.test(p))) return [k];
  const bare = e.map(p => p.trim().replace(MRT, ''));
  return [...new Set([k, ...[e, bare].flatMap(parts => [norm(parts.join('')), norm([...parts].reverse().join(''))])])];
}

/** A route's terminals as whole-name keys, the way a rider names a place: 捷運市政府站, 捷運市政府, 市政府站 and 市政府 are all
 *  捷運市政府站; MRT Taipei City Hall Sta. is also Taipei City Hall. A bracketed note is not part of the name (捷運圓山站(圓山轉運站)
 *  is 捷運圓山站), and a terminal listing two stops (捷運芝山站、士林站) is both. Queries are reduced the same way. */
function terminalKey(name: string): string {
  return norm(name.trim().replace(/\bsta(tion|\.)?$/i, ''))
    .replace(MRT, '')
    .replace(/站$/, '');
}
function terminalKeys(...names: (string | undefined | null)[]): string[] {
  const keys = names.flatMap(n =>
    (n ?? '')
      .normalize('NFKC')
      .replace(/\([^)]*\)/gu, '')
      .split(/[、,]/u)
      .map(terminalKey),
  );
  return [...new Set(keys.filter(k => [...k].length >= 2))];
}

export function buildSearchIndex(index: StaticIndex, places: readonly Place[]): SearchIndex {
  const steps = searchIndexSteps(index, places);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Places (or routes) per step of searchIndexSteps: one step is ~10 ms on a phone, against ~300-570 ms for the whole build. */
export const SEARCH_INDEX_STEP = 250;
/** The route order: by source id, numbers by value. One collator for every build: localeCompare with options sets one up per call,
 *  and that made the sort the slowest part of the build. Same order as `a.localeCompare(b, 'en', { numeric: true })`. */
let routeIdOrder: Intl.Collator | undefined;
const routeIdCompare = (a: string, b: string) => (routeIdOrder ??= new Intl.Collator('en', { numeric: true })).compare(a, b);

/**
 * buildSearchIndex in steps, so a caller can spread it over short tasks (core/search-index-steps): it yields after every `slice`
 * places, after the route sort, and after every `slice` routes. Draining it gives exactly what buildSearchIndex gives.
 */
export function* searchIndexSteps(
  index: StaticIndex,
  places: readonly Place[],
  slice = SEARCH_INDEX_STEP,
): Generator<void, SearchIndex, void> {
  // A stop's aliases are the names of the routes that visit it: ~58k strings over ~6k distinct ones, so each is normalised once.
  const seen = new Map<string, string[]>();
  const alias = (s: string) => {
    let k = seen.get(s);
    if (!k) seen.set(s, (k = [s, oneStation(s)].map(norm)));
    return k;
  };
  // Both Chinese and English keys are always indexed: searching works in either language regardless of the UI locale.
  const placeKeys: SearchIndex['places'] = [];
  for (let i = 0; i < places.length; i++) {
    const p = places[i]!,
      k = norm(p.name),
      short = k.replace(OFFICE, '$1');
    placeKeys.push({
      p,
      k,
      kEn: norm((p.nameEn ?? '').trim()),
      aliases: [
        ...new Set(
          p.locations
            .flatMap(l => [l.nameEn, ...(index.visitsByLocation[l.id] ?? []).flatMap(v => [v.nameEn, v.name])])
            .concat(p.name, p.nameEn)
            .filter((s): s is string => !!s?.trim())
            .flatMap(alias)
            .concat(short === k ? [] : short),
        ),
      ],
      a: norm(p.locations.map(l => l.address).join('|')),
    });
    if ((i + 1) % slice === 0 && i + 1 < places.length) yield;
  }
  yield;
  // One route result per exact source id. Same-name routes from different operators/branches are never folded together: their rows
  // tell them apart by operator and ends; the source code is for support, in the route's info (ui/route-detail), not in a result row.
  const routes = Object.values(index.routes).sort((a, b) => routeIdCompare(a.id, b.id));
  yield;
  const routeKeys: SearchIndex['routes'] = [];
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i]!;
    routeKeys.push(routeKey(r));
    if ((i + 1) % slice === 0 && i + 1 < routes.length) yield;
  }
  return { places: placeKeys, routes: routeKeys };
}

/** A district's office is said without its 區: 士林行政中心 is 士林區行政中心, 新店公所 is 新店區公所. */
const OFFICE = /^((?:捷運)?..)區(?=公所|行政)/u;

function routeKey(r: Route): SearchIndex['routes'][number] {
  const nameEn = englishName(r.nameEn),
    departureEn = englishName(r.departureEn),
    destinationEn = englishName(r.destinationEn);
  const parts = [r.operator, `${r.departure} ⇄ ${r.destination}`].map(s => (s ?? '').trim()).filter(Boolean);
  const partsEn = [r.operator && operatorText('en', r.operator), `${departureEn || r.departure} ⇄ ${destinationEn || r.destination}`]
    .map(s => (s ?? '').trim())
    .filter(Boolean);
  if ((r.variants?.length ?? 0) > 1) {
    parts.push(`${r.variants!.length} 個分支`);
    partsEn.push(`${r.variants!.length} branch${r.variants!.length === 1 ? '' : 'es'}`);
  }
  // A trunk is also found by the number it replaced (285 finds 敦化幹線), and says so first.
  const former = formerNumber(r);
  if (former) {
    parts.unshift(formerNote(former, 'zh-Hant'));
    partsEn.unshift(formerNote(former, 'en'));
  }
  const labels = nameEn && nameEn !== r.name ? [r.name, nameEn] : [r.name];
  if (former) labels.push(...new Set([former.zh, former.en]));
  return {
    id: r.id,
    name: r.name,
    nameEn: nameEn || r.name,
    k: norm(r.name),
    kEn: norm(nameEn),
    alt: former ? [...new Set([norm(former.zh), norm(former.en)])] : [],
    short: shortKeys(r.name),
    ends: terminalKeys(r.departure, r.destination, departureEn, destinationEn),
    sub: parts.join(' · '),
    subEn: partsEn.join(' · '),
    parts: labels.map(labelParts),
  };
}
/** A hit whose name (or another name of it) is the query or starts with it, not one that only contains it: the scores of `score`, a
 *  route's with its 5 added (an abbreviation reaches 64). MRT stations that only contain the query go after these. */
export const startsWithQuery = (h: SearchHit) => h.score >= (h.kind === 'route' ? 65 : 59.5);
/** A stop whose name (or another name of it) is the query: a drop-off-only one is ranked 0.5 lower. */
export const isQuery = (h: SearchHit) => h.score >= 99.5;
/** The query is, or starts, the stop's own name in either language, the one its row shows, not only another name routes have for it. */
export const startsName = (p: Place, query: string) =>
  [norm, (s: string) => norm(oneStation(s))].some(n => bestScore(n(p.name), n(p.nameEn ?? ''), n(query)) >= 60);
const score = (k: string, q: string) => (k === q ? 100 : k.startsWith(q) ? 80 - Math.min(20, k.length - q.length) : k.includes(q) ? 50 : 0);
const bestScore = (zh: string, en: string, q: string) => Math.max(score(zh, q), en ? score(en, q) : 0);
const count = (s: string) => [...s].length;
/** A route label read as head + number + suffix against a query read the same way (core/route-label). The number decides:
 *  - same head and number: the bare route is the exact match (100); a variant of it (605 -> 605副) ranks above longer numbers (6050);
 *  - a bare number with another head (28 -> 紅28, 紅28直) ranks just above longer numbers too (280 …), so a prefix tapped next is in view.
 *  0 when the number differs or the query has its own suffix (plain text matching handles those). */
function numberScore(p: LabelParts, q: LabelParts, qHead: string): number {
  if (!q.stem || q.suffix.trim() || p.stem !== q.stem) return 0;
  const head = norm(p.head);
  if (head === qHead) return p.suffix ? 90 - Math.min(9, count(p.suffix)) : 100;
  return qHead ? 0 : 82 - Math.min(5, count(p.head) + count(p.suffix));
}
/** A bare number found only inside a departure time is not a match: 605 is not F151-0605. Other suffixes still match (812 finds
 *  三鶯2線(原812)). */
const TIME_SUFFIX = /^\s*[-–]\s*\d/u;
const numberInsideTime = (parts: LabelParts[], q: string) =>
  parts.every(p => TIME_SUFFIX.test(p.suffix) && !norm(p.head + p.stem).includes(q));

/** A query read as an abbreviation of a route name, the way riders shorten the long family names: 內科17 for 內科通勤專車17, 市民8
 *  for 市民小巴8, 懷恩31 for 懷恩專車S31, 南軟中和 for 南軟通勤專車中和線, 汐止101 for 汐止-台北101, 台北車站林口 for
 *  林口-臺北車站(承德). Both are normalised keys. The query's characters appear in the key in order, starting with its first
 *  character; a run of digits in the query matches a whole number in the key (內科1 is not 內科通勤專車17, 內科17 is not
 *  內科通勤專車170). Returns how many key characters were skipped up to the last match, or -1 for no match. */
export function abbreviationGap(key: string, query: string): number {
  // Code points, not UTF-16 units: a rarer character outside the BMP is one character, matched whole.
  const k = [...key],
    q = [...query];
  if (!q.length || k[0] !== q[0]) return -1;
  const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';
  let i = 0,
    j = 0;
  while (j < q.length) {
    if (isDigit(q[j])) {
      let e = j;
      while (isDigit(q[e])) e++;
      // The next whole number in the key equal to the query's.
      let at = -1;
      for (let s = i; s + e - j <= k.length && at < 0; s++) {
        if (isDigit(k[s - 1]) || isDigit(k[s + e - j])) continue;
        let n = 0;
        while (n < e - j && k[s + n] === q[j + n]) n++;
        if (n === e - j) at = s;
      }
      if (at < 0) return -1;
      i = at + e - j;
      j = e;
    } else {
      const at = k.indexOf(q[j]!, i);
      if (at < 0) return -1;
      i = at + 1;
      j++;
    }
  }
  return i - q.length;
}
/** Abbreviations score 54–56, fewer skipped characters first: below a name that starts with the query (60+) and above one that
 *  only contains it (50), with room for the nearby boost (0–3) inside the tier, so a boost never lifts a match over a better one. Three query characters at least and four skipped at most: looser matches too much by accident (建國路 is
 *  not 中原中平路口-建國中學). The longest family name, 內科通勤專車, still abbreviates to 內科17. */
const ABBREVIATION_MIN = 3,
  ABBREVIATION_MAX_GAP = 4;
const abbreviationScore = (keys: readonly string[], q: string) => {
  let best = 0;
  for (const k of keys) {
    const gap = abbreviationGap(k, q);
    if (gap >= 0 && gap <= ABBREVIATION_MAX_GAP) best = Math.max(best, 56 - gap / 2);
  }
  return best;
};

/** A route found only by a terminal ranks below every stop or route whose name matches (50+), nearby boost included, and above a
 *  stop found only by its address (20): the stops of that name come first, then the routes that end there. */
const TERMINAL_SCORE = 40;
/** A bus station found by the name of the train station beside it: below every stop whose name matches, above those routes. */
const HUB_SCORE = 46;
/** At most this many terminal-only routes are listed (the nearest first when a nearby boost is given): 26 routes end at 捷運市政府站,
 *  and a full run of them would push the places and address matches off the first screen. A few show the kind of match; the
 *  station's own stop lists every route that serves it. */
const TERMINAL_MAX = 3;

/** Stops of one name this close (metres) are one place, as in the trip planner's picker (features/plan/picker-stops, kept apart: sharing it
 *  grows the launch script). */
const ONE_PLACE_M = 300;

/** A city or county as addresses write it (not the 縣 of a county road, 南投縣道). core/stop-city's NOT_IN_EN has its own copy. */
const CITY = '(?:..縣(?!道)|(?:[臺台][北中南]|新[北竹]|桃園|高雄|基隆|嘉義)市)';
/** The start of an address: a postcode, 臺灣, and its city, which some feeds write twice with the district between (嘉義市西區嘉義市西區). */
const CITY_START = new RegExp(`^\\s*\\d*(?:[臺台]灣省?)?(?:${CITY}.{1,3}[區鄉鎮市](?=${CITY}))?${CITY}`, 'u');
/** An address without what every row around it shares: its city, its village and neighbourhood (only between a district and a road, and
 *  never the road's own start: 八里區八里大道, 番路鄉阿里山公路), a district written twice, and the way its buses go, (向西). */
export const localAddress = (a: string) =>
  a
    .normalize('NFKC')
    .replace(CITY_START, '')
    .replace(
      /^((?:前鎮|平鎮|左鎮|新市)區|.{1,3}?[區鄉鎮市])(?:\1)?(?:[^\d路街]{1,3}?[里村](?:\d+鄰)?(?![路街大村里山]|[一二三四五六七八九十]+[路街])(?=\D{1,6}[路街]))?/u,
      '$1',
    )
    .replace(/\(向.*/su, '')
    .trim();
/** Its district, road and lane, without the house number or what the stop faces. */
export const road = (a: string) => a.replace(/\d[\d\-‐~、之\s]*號.*|(?<=\d巷).*/su, '') || a;

export function search(si: SearchIndex, query: string, limit = 20, lang: Lang = DEFAULT_LANG, opts: SearchOptions = {}): SearchHit[] {
  const q = norm(query);
  if (!q) return [];
  const qp = labelParts(query.trim()),
    qHead = norm(qp.head),
    bareNumber = !!qp.stem && !qHead && !qp.suffix.trim();
  const qEnd = bareNumber ? '' : terminalKey(query);
  /** The query with one word for "station" (oneStation); a bare 火車站 stays as typed. */
  const q1 = norm(oneStation(query)),
    qSta = q1.replace(/^(?:車站|station)$/, q);
  /** The bus station of the place whose train station is asked for (宜蘭車站: 宜蘭轉運站); matches no stop for any other query (`null…`). */
  const place = /^.{2,}(?=(?:車站|station)$)/.exec(q1);
  const hub = new RegExp(`^${place}${/(轉運|公車|客運|trans.+|bus)(站|sta)/.source}`);
  const best = (ks: readonly string[], x: string) => Math.max(0, ...ks.map(k => score(k, x)));
  const rail = /rail|train/i.test(query);
  const hits: SearchHit[] = [];
  /** Routes found only by a terminal: they follow the stops even with routes first, since the query names a place. */
  const byTerminal = new Set<SearchHit>();
  for (const r of si.routes) {
    let s = Math.max(bestScore(r.k, r.kEn, q), best(r.alt, q));
    if (s === 50 && bareNumber && numberInsideTime(r.parts, q)) s = 0;
    for (const p of r.parts) s = Math.max(s, numberScore(p, qp, qHead));
    if (s < 51 && !bareNumber && count(q) >= ABBREVIATION_MIN) s = Math.max(s, abbreviationScore(r.short, q));
    const terminal = !s && !!qEnd && r.ends.includes(qEnd);
    if (terminal) s = TERMINAL_SCORE;
    if (!s) continue;
    const hit: SearchHit = {
      kind: 'route',
      routeId: r.id,
      routeName: r.name,
      routeNameEn: r.nameEn,
      routeIds: [r.id],
      label: routeNameText(lang, r.name, r.nameEn),
      sub: lang === 'en' ? r.subEn : r.sub,
      score: s + 5 + Math.max(0, Math.min(3, opts.routeBoost?.(r.id) ?? 0)),
    };
    hits.push(hit);
    if (terminal) byTerminal.add(hit);
  }
  const placeOf = new Map<SearchHit, Place>();
  for (const e of si.places) {
    const own = bestScore(e.k, e.kEn, q);
    // By the one word for "station" (oneStation). A stop that is no 車站 (新竹站, "Hsinchu Station") is not the train station asked for by
    // name: it comes after the bus station beside that.
    let s = Math.max(own, best(e.aliases, q)) || Math.min(best(e.aliases, qSta), rail && !e.k.includes('車站') ? HUB_SCORE - 1 : 100);
    // A route number is not looked up in addresses: 307 is a route, not the stops at No. 307 of some road.
    if (!s && q.length >= 2 && !bareNumber && e.a.includes(q)) s = 20;
    if (hub.test(e.k) || hub.test(e.kEn)) s = Math.max(s, HUB_SCORE);
    if (!s) continue;
    // A stop with no side says its address instead; the feeds' are Chinese, so an English row leaves such a one out.
    const sides = [...new Set(e.p.locations.map(l => l.bearing).filter(Boolean))],
      addr = sides.length ? '' : localAddress(e.p.locations[0]?.address ?? ''),
      bearings = sides.join(' ') || (HAN.test(addr) ? '' : addr),
      // In Chinese the sides read as the compass dial does (東 西, 東北), not as the feed's letters.
      bearingsZh = sides.map(b => COMPASS[b]?.[0] ?? b).join(' ') || addr;
    // A drop-off-only stop (Place.dropOffOnly) is still found, said so first, and ranked just under a same-named stop you can board at.
    const dropOff = !!e.p.dropOffOnly;
    const n = e.p.locations.length;
    const line = (...parts: string[]) => parts.filter(Boolean).join(' · ');
    const hit: SearchHit = {
      kind: 'place',
      placeId: e.p.id,
      label: nameFor(lang, e.p.name, e.p.nameEn),
      sub:
        lang === 'en'
          ? line(dropOff ? 'Drop-off only' : `${n} boarding side${n === 1 ? '' : 's'}`, bearings)
          : line(dropOff ? '僅下車' : `${n} 個站位`, bearingsZh),
      // Found by the name it shows before found as well by another: some routes' feeds call 福成橋頭 "Shilin".
      score: s + Math.min(4, e.p.locations.length) * 0.1 + (own && own === s ? 0.5 : 0) - (dropOff ? 0.5 : 0),
      ...(dropOff ? { dropOffOnly: true as const } : {}),
    };
    hits.push(hit);
    placeOf.set(hit, e.p);
  }
  let terminalShown = 0;
  const first = (h: SearchHit) => (opts.routesFirst && (h.kind === 'place' || byTerminal.has(h)) ? 1 : 0);
  const out = hits
    .sort(
      (a, b) =>
        first(a) - first(b) ||
        b.score - a.score ||
        (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) ||
        ((a.kind === 'place' ? a.placeId : a.routeId) < (b.kind === 'place' ? b.placeId : b.routeId) ? -1 : 1),
    )
    .filter(h => !byTerminal.has(h) || terminalShown++ < TERMINAL_MAX)
    .slice(0, limit);
  // Two stops of one name (西門 and 西門, in two towns): each row says where it is, so they read as two places: its district and road,
  // with the house number only when a namesake is on the same road. The feed's addresses are Chinese only: an English row names its
  // street in Chinese only when its sides (S N, E W), which it already lists, do not tell it apart (below).
  const address = (h: SearchHit) => localAddress(placeOf.get(h)?.locations[0]?.address ?? '');
  const twins = (h: SearchHit) => out.filter(o => o !== h && o.kind === 'place' && o.label === h.label);
  const where = new Map<SearchHit, string>();
  for (const h of out) {
    if (h.kind !== 'place') continue;
    const a = address(h),
      same = twins(h);
    if (same.length) where.set(h, same.some(o => road(address(o)) === road(a)) ? a : road(a));
  }
  const prefix = (h: SearchHit, own?: string) => {
    if (own && !h.sub.includes(own)) h.sub = `${own} · ${h.sub}`;
  };
  const spot = (h: SearchHit) => {
    const s = opts.spotEn?.(placeOf.get(h)!) ?? '';
    // "Drop-off area · 1 boarding side" would contradict itself.
    if (s.startsWith('Drop')) h.sub = h.sub.replace(/^\d+ boarding sides? · /, '');
    return s;
  };
  const cities = new Map<SearchHit, CityName>();
  for (const h of out) {
    const p = placeOf.get(h),
      c = p && opts.cityOf?.(p);
    if (c) cities.set(h, c);
  }
  if (new Set([...cities.values()].map(c => c.zh)).size < 2) cities.clear();
  /** English rows whose part of a terminal is said (Platform 8): that tells them apart. */
  const said = new Set<SearchHit>();
  for (const [h, a] of where) {
    const part = lang === 'en' && HAN.test(a) ? spot(h) : '';
    if (part) said.add(h);
    prefix(h, lang === 'en' && HAN.test(a) ? part : a);
  }
  // Other English rows of one name in one city: when they read the same, or stand apart, the Chinese street is named too, as a street sign
  // shows it (core/stop-city streetEn). The sides buses stop on (N S, E W) tell the two
  // sides of one road apart, not two places.
  const elsewhere = (h: SearchHit, o: SearchHit) => {
    const p = placeOf.get(h)!,
      t = placeOf.get(o)!;
    return !said.has(h) && distM(p.lat, p.lon, t.lat, t.lon) > ONE_PLACE_M;
  };
  if (lang === 'en')
    for (const h of out.filter(
      h => h.kind === 'place' && twins(h).some(o => (o.sub === h.sub || elsewhere(h, o)) && cities.get(o)?.en === cities.get(h)?.en),
    )) {
      prefix(h, opts.streetEn?.(where.get(h)));
    }
  // Stops in more than one city: each row says which, first.
  for (const [h, c] of cities) {
    h.sub = `${lang === 'en' ? c.en : c.zh} · ${h.sub}`;
  }
  return out;
}
