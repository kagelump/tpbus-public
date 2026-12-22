// The bus route keypad's engine: the route catalog seen as head + number + suffix, what each key does to the query, which
// non-numeric keys to offer, and which keys lead nowhere. Pure: no DOM, no map, no network.
//
// The query string is the only state. Every key maps the current query to a new one and every key view is derived from the query, so
// switching to the standard keyboard and back loses nothing, and text typed or pasted by other means is understood the same way.
// The engine works on labels in one language: Chinese labels and Chinese heads in the Chinese UI, the feed's English labels (R28,
// 605Express, Nanjing Metro Bus) in the English one. Search indexes both, so either finds the route.
import { isPassBy } from './pass-by';
import type { Id, Route, StaticIndex } from './types';
import { type Lang, nameFor, tr } from './i18n';
import { norm } from './search';
import { distM } from './geo';
import { labelParts, type LabelParts } from './route-label';
import { formerLabel, formerNumber } from './former-routes';

export { labelParts, type LabelParts };

/** The fixed top row: the Chinese head every route of that family starts with, the key's colour, and the English head the feed uses for
 *  the family (the fallback when the catalog has no route of it to read the head from). */
export const TOP_PREFIXES = [
  { zh: '紅', tone: 'red', en: 'red', enHead: 'R' },
  { zh: '藍', tone: 'blue', en: 'blue', enHead: 'BL' },
  { zh: '綠', tone: 'green', en: 'green', enHead: 'G' },
  { zh: '棕', tone: 'brown', en: 'brown', enHead: 'BR' },
  { zh: '橘', tone: 'orange', en: 'orange', enHead: 'O' },
  { zh: '小', tone: 'small', en: 'small bus', enHead: 'S' },
  { zh: 'F', tone: 'f', en: 'New Taipei F', enHead: 'F' },
] as const;

/** The 幹線 picker's fixed geographical order (the 三民主義 / 八德 road mnemonic). Names omit 幹線. Order only; membership comes from the
 *  catalog: a name with no route is not shown, and a trunk route not named here goes to a fallback group. */
export const TRUNK_GROUPS: readonly { id: string; zh: string; en: string; names: readonly string[] }[] = [
  { id: 'ew', zh: '東西向 · 北至南', en: 'East–west · north to south', names: ['民權', '民生', '南京', '忠孝', '仁愛', '信義', '和平'] },
  { id: 'ns', zh: '南北向 · 西至東', en: 'North–south · west to east', names: ['重慶', '承德', '中山', '松江新生', '復興', '敦化'] },
  { id: 'other', zh: '其他路廊', en: 'Other corridors', names: ['內湖', '基隆路', '羅斯福路', '北環', '東環', '南環'] },
];
const FALLBACK_TRUNK_GROUP = { id: 'more', zh: '其他幹線', en: 'More trunk routes' };
const TRUNK = '幹線';

/** Nearby boost bands (m): a boarding stop of the route this close to you. Beyond the last band a route is not "nearby". */
export const NEARBY_BANDS_M = [100, 300, 500] as const;
export const NEARBY_MAX_M = NEARBY_BANDS_M[NEARBY_BANDS_M.length - 1]!;
/** A fix older than this (unless the watch is still delivering it) or coarser than HOME_COARSE_M (core/zero-state) is not used to call
 *  routes nearby or to estimate walks. */
export const KEYPAD_FIX_MAX_AGE_MS = 5 * 60_000;
/** Adaptive keys: at most this many, and a token wider than this (CJK characters count 2) stays in the results instead; keys wrap to two lines. */
export const ADAPTIVE_SLOTS = 3;
export const MAX_TOKEN_WIDTH = 14;

/** A head the keypad can type: not an "A-B" endpoint name or a parenthesised note that happens to contain a digit. */
const keyableHead = (head: string) => !/[-–()（）]/u.test(head) && [...head].length <= 12;
const isTrunkName = (zh: string) => zh.endsWith(TRUNK) && !/\d/.test(zh);
/** Display width: CJK and other wide characters count 2. */
export const tokenWidth = (s: string) => [...s].reduce((w, c) => w + (/[⺀-￿]/u.test(c) ? 2 : 1), 0);

export interface KeyRoute {
  id: Id;
  /** The label in the catalog's language: what keys type and results show. */
  label: string;
  /** The Chinese source name (trunk names, the fixed order). */
  zh: string;
  head: string;
  stem: string;
  suffix: string;
  /** Reachable by keys: has a number and a keyable head. */
  keyable: boolean;
  trunk: boolean;
}
export interface PrefixKey {
  zh: string;
  tone: string;
  /** Head as typed and shown in this language (紅 / R). */
  head: string;
}
export interface WordKey {
  /** Head as typed (市民小巴, Sanying ), and the trimmed label for the key. */
  head: string;
  label: string;
  count: number;
}
export interface RouteKeyCatalog {
  lang: Lang;
  routes: KeyRoute[];
  prefixes: PrefixKey[];
  /** 更多: word heads that are not on the top row, most routes first. */
  words: WordKey[];
  trunks: KeyRoute[];
  /** norm()ed head -> the head as typed, for every head a key types ('' included). */
  heads: Map<string, string>;
  /** `${norm(head)}|${stem}` -> routes, catalog order. */
  byHeadStem: Map<string, KeyRoute[]>;
  /** Every norm()ed prefix of every keyable label: a key whose result is not in here leads to no route. */
  prefixSet: Set<string>;
}

const hsKey = (head: string, stem: string) => `${norm(head)}|${stem}`;

export function buildRouteKeyCatalog(routes: Iterable<Route>, lang: Lang): RouteKeyCatalog {
  const sorted = [...routes].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const list: KeyRoute[] = sorted.map(r => {
    const label = nameFor(lang, r.name, r.nameEn).normalize('NFKC');
    const p = labelParts(label);
    return {
      id: r.id,
      label,
      zh: r.name,
      ...p,
      keyable: p.stem !== '' && keyableHead(p.head),
      trunk: isTrunkName(r.name),
    };
  });
  // The top row in this language: for each Chinese head, the head its routes carry in this language's labels (紅 -> R in English).
  const zhHeads = new Map(sorted.map(r => [r.id, labelParts(r.name).head] as const));
  const prefixes: PrefixKey[] = TOP_PREFIXES.map(p => {
    const seen = new Map<string, number>();
    for (const r of list) if (r.keyable && zhHeads.get(r.id) === p.zh) seen.set(r.head, (seen.get(r.head) ?? 0) + 1);
    const head = [...seen].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? (lang === 'en' ? p.enHead : p.zh);
    return { zh: p.zh, tone: p.tone, head };
  });
  const top = new Set(prefixes.map(p => norm(p.head)));
  const words = new Map<string, WordKey>();
  for (const r of list) {
    const k = norm(r.head);
    if (!r.keyable || !k || top.has(k)) continue;
    const w = words.get(k);
    if (w) w.count++;
    else words.set(k, { head: r.head, label: r.head.trim(), count: 1 });
  }
  const heads = new Map<string, string>([['', '']]);
  for (const p of prefixes) heads.set(norm(p.head), p.head);
  for (const [k, w] of words) heads.set(k, w.head);
  // A trunk's former number (285 for 敦化幹線, core/former-routes) types like a route of its own, so its keys stay lit and 232 offers 副.
  // It leads to the trunk's id; it is not a trunk key and not in `routes`.
  const formers: KeyRoute[] = sorted.flatMap(r => {
    const f = formerNumber(r);
    if (!f) return [];
    const label = formerLabel(f, lang).normalize('NFKC');
    const p = labelParts(label);
    return [{ id: r.id, label, zh: r.name, ...p, keyable: p.stem !== '' && keyableHead(p.head), trunk: false }];
  });
  const byHeadStem = new Map<string, KeyRoute[]>();
  const prefixSet = new Set<string>(['']);
  for (const r of [...list, ...formers]) {
    if (!r.keyable) continue;
    const k = hsKey(r.head, r.stem);
    const a = byHeadStem.get(k);
    if (a) a.push(r);
    else byHeadStem.set(k, [r]);
    const n = [...norm(r.label)];
    for (let i = 1; i <= n.length; i++) prefixSet.add(n.slice(0, i).join(''));
  }
  return {
    lang,
    routes: list,
    prefixes,
    words: [...words.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-Hant')),
    trunks: list.filter(r => r.trunk),
    heads,
    byHeadStem,
    prefixSet,
  };
}

export interface QueryParts extends LabelParts {
  /** The head is one a key types ('' included), so the query reads as head + number + suffix. */
  known: boolean;
}
export function parseQuery(q: string, cat: RouteKeyCatalog): QueryParts {
  const p = labelParts(q);
  return { ...p, known: cat.heads.has(norm(p.head)) };
}

/** Routes sharing this query's head and number. */
function stemRoutes(p: QueryParts, cat: RouteKeyCatalog): KeyRoute[] {
  return p.known && p.stem ? (cat.byHeadStem.get(hsKey(p.head, p.stem)) ?? []) : [];
}
const fold = (s: string) => s.normalize('NFKC').toLowerCase();

export const pressDigit = (q: string, d: string): string => q + d;
export const pressSuffix = (q: string, token: string): string => q + token;

/** A head key (top row or 更多): the head goes in front of the number, replacing the head already there (28 + 紅 -> 紅28). The suffix is
 *  kept only when the new head + number has it too; otherwise it is dropped (and the query shows that). */
export function pressHead(q: string, head: string, cat: RouteKeyCatalog): string {
  const p = parseQuery(q, cat);
  if (!p.known) return head + q; // free text typed another way: keep it, the head goes in front
  if (norm(p.head) === norm(head)) return q;
  const base = head + p.stem;
  return p.suffix && cat.prefixSet.has(norm(base + p.suffix)) ? base + p.suffix : base;
}

/** ⌫ removes the last thing a key typed: a suffix or a head as a whole (605新台五 -> 605, 紅 -> ''), a digit on its own. Text that does
 *  not read as a route loses one character, as in any text field. */
export function backspace(q: string, cat: RouteKeyCatalog): string {
  if (!q) return '';
  if (cat.trunks.some(r => fold(r.label) === fold(q.trim()))) return ''; // a trunk key typed the whole name: it goes as a whole
  const p = parseQuery(q, cat);
  const chars = [...q.normalize('NFKC')];
  if (p.known && p.stem && p.suffix) {
    const valid = new Set(stemRoutes(p, cat).map(r => fold(r.suffix)));
    const s = [...p.suffix];
    if (valid.has(fold(p.suffix))) {
      // Back to the longest shorter suffix a route has (287區預 -> 287區), else to the bare number.
      for (let i = s.length - 1; i > 0; i--) if (valid.has(fold(s.slice(0, i).join('')))) return p.head + p.stem + s.slice(0, i).join('');
      return p.head + p.stem;
    }
    return chars.slice(0, -1).join('');
  }
  if (p.known && !p.stem && p.head) return '';
  return chars.slice(0, -1).join('');
}

export interface AdaptiveKey {
  kind: 'suffix' | 'trunk';
  /** What the key types: a suffix token, or a trunk's whole label. */
  text: string;
  /** What the key shows. */
  label: string;
  routeIds: Id[];
  /** Shown as nearby: a boarding stop of the route is within NEARBY_MAX_M of a usable fix. */
  nearby: boolean;
}

/** Search context frozen when a search session opens: where the person is (a usable fix), distances from there, and the trunks for an
 *  empty query. The keypad and the result list's walking times both read it, so nothing moves while the session lasts. */
export interface KeypadContext {
  /** The usable fix the session opened with; null without one. */
  at: { lat: number; lon: number } | null;
  /** Route id -> metres to its nearest boarding stop, for routes within a short walk (core/walk WALK_MAX_STRAIGHT_M). Only those within
   *  NEARBY_MAX_M count as nearby (nearbyBoost). Empty without a usable fix. */
  distM: ReadonlyMap<Id, number>;
  /** Trunk route ids for the empty-query keys, best first, and whether they are there for being nearby. */
  emptyTrunks: readonly { id: Id; nearby: boolean }[];
}
export const EMPTY_CONTEXT: KeypadContext = { at: null, distM: new Map(), emptyTrunks: [] };

/** Whether a fix can say where the person is for a search session: not coarse, and either still coming from the running watch (a phone
 *  standing still sends no new fixes, so a live fix does not age out) or measured within KEYPAD_FIX_MAX_AGE_MS. */
export function keypadFixUsable(fix: { accuracy: number | null; at: number } | null, now: number, live: boolean, coarseM: number): boolean {
  if (!fix || (fix.accuracy !== null && fix.accuracy > coarseM)) return false;
  return live || now - fix.at <= KEYPAD_FIX_MAX_AGE_MS;
}

/** The suffix tokens that continue this query to a real route (605 -> 副 快 新台五; 287區 -> 預). A token is the shortest step: 287 offers
 *  區, not 區預, when 287區 exists. Times (-0600), digits and tokens too wide for a key stay in the results. */
export function suffixKeys(q: string, cat: RouteKeyCatalog, ctx: KeypadContext = EMPTY_CONTEXT): AdaptiveKey[] {
  const p = parseQuery(q, cat);
  const routes = stemRoutes(p, cat);
  if (!routes.length) return [];
  const cur = fold(p.suffix);
  const ext = routes.filter(r => fold(r.suffix).startsWith(cur) && fold(r.suffix).length > cur.length);
  const tokens = new Map<string, { text: string; ids: Id[]; first: number; boost: number }>();
  ext.forEach((r, i) => {
    const rs = r.suffix.normalize('NFKC');
    // The shortest real suffix between the query and this one: the step this route is reached through.
    let step = rs;
    for (const o of ext) {
      const os = o.suffix.normalize('NFKC');
      if (os.length < step.length && fold(rs).startsWith(fold(os))) step = os;
    }
    const text = step.slice(p.suffix.length);
    const k = fold(text);
    const t = tokens.get(k) ?? { text, ids: [], first: i, boost: 0 };
    t.ids.push(r.id);
    t.boost = Math.max(t.boost, nearbyBoost(ctx.distM.get(r.id)));
    tokens.set(k, t);
  });
  return [...tokens.values()]
    .filter(t => t.text.trim() && !/^\s*[-–~:]?\s*\d/u.test(t.text) && tokenWidth(t.text.trim()) <= MAX_TOKEN_WIDTH)
    .sort((a, b) => b.boost - a.boost || a.first - b.first)
    .slice(0, ADAPTIVE_SLOTS)
    .map(t => ({ kind: 'suffix' as const, text: t.text, label: t.text.trim(), routeIds: t.ids, nearby: t.boost > 0 }));
}

/** The three adaptive keys for a query: trunks for an empty one, suffixes after a number, otherwise none (blank, never filled with
 *  ordinary numbered routes: the results list has those). */
export function adaptiveKeys(q: string, cat: RouteKeyCatalog, ctx: KeypadContext = EMPTY_CONTEXT): AdaptiveKey[] {
  if (q.trim()) return suffixKeys(q, cat, ctx);
  const byId = new Map(cat.trunks.map(r => [r.id, r] as const));
  return ctx.emptyTrunks.flatMap(t => {
    const r = byId.get(t.id);
    return r ? [{ kind: 'trunk' as const, text: r.label, label: trunkKeyLabel(r, cat.lang), routeIds: [r.id], nearby: t.nearby }] : [];
  });
}

/** Whether each digit and each head key leads to at least one route. Dimmed keys still type: positions never change. */
export function liveKeys(q: string, cat: RouteKeyCatalog): { digits: boolean[]; heads: Map<string, boolean> } {
  const digits = Array.from({ length: 10 }, (_, d) => cat.prefixSet.has(norm(pressDigit(q, String(d)))));
  const heads = new Map<string, boolean>();
  for (const h of [...cat.prefixes.map(p => p.head), ...cat.words.map(w => w.head)])
    heads.set(h, cat.prefixSet.has(norm(pressHead(q, h, cat))));
  return { digits, heads };
}

/** A trunk's key label: the name without 幹線 (南京), or the English name without "Metro Bus" (Nanjing). */
export function trunkKeyLabel(r: KeyRoute, lang: Lang): string {
  if (lang === 'en' && r.label !== r.zh) return r.label.replace(/\s*Metro\s*Bus\s*$/iu, '').trim() || r.label;
  return r.zh.endsWith(TRUNK) ? r.zh.slice(0, -TRUNK.length) : r.zh;
}

export interface TrunkGroup {
  id: string;
  title: string;
  routes: KeyRoute[];
}
/** The 幹線 picker: the fixed groups in their fixed order, only names the catalog has, then any trunk the table does not name. */
export function trunkGroups(cat: RouteKeyCatalog): TrunkGroup[] {
  const byName = new Map(cat.trunks.map(r => [r.zh.slice(0, -TRUNK.length), r] as const));
  const placed = new Set<Id>();
  const groups: TrunkGroup[] = TRUNK_GROUPS.map(g => {
    const routes = g.names.flatMap(n => {
      const r = byName.get(n);
      if (r) placed.add(r.id);
      return r ? [r] : [];
    });
    return { id: g.id, title: tr(cat.lang, g.zh, g.en), routes };
  });
  const rest = cat.trunks.filter(r => !placed.has(r.id)).sort((a, b) => a.zh.localeCompare(b.zh, 'zh-Hant') || (a.id < b.id ? -1 : 1));
  if (rest.length)
    groups.push({ id: FALLBACK_TRUNK_GROUP.id, title: tr(cat.lang, FALLBACK_TRUNK_GROUP.zh, FALLBACK_TRUNK_GROUP.en), routes: rest });
  return groups.filter(g => g.routes.length);
}
/** Trunk ids in the picker's fixed order: the tie-break wherever trunks are listed. */
export const trunkOrder = (cat: RouteKeyCatalog): Id[] => trunkGroups(cat).flatMap(g => g.routes.map(r => r.id));

/** 0 beyond NEARBY_MAX_M (or unknown), up to NEARBY_BANDS_M.length for the closest band. */
export function nearbyBoost(d: number | undefined): number {
  if (d === undefined || !Number.isFinite(d)) return 0;
  const i = NEARBY_BANDS_M.findIndex(b => d <= b);
  return i < 0 ? 0 : NEARBY_BANDS_M.length - i;
}

/** Metres from a point to each route's nearest boarding stop, for routes with one within maxM. Every location is checked (about 12k):
 *  run once when a search session opens, never per keystroke. */
export function routeDistances(
  index: Pick<StaticIndex, 'locations' | 'visitsByLocation'>,
  at: { lat: number; lon: number },
  maxM: number = NEARBY_MAX_M,
): Map<Id, number> {
  const out = new Map<Id, number>();
  const dLat = maxM / 111_000;
  for (const l of Object.values(index.locations)) {
    if (Math.abs(l.lat - at.lat) > dLat || isPassBy(l)) continue;
    const d = distM(at.lat, at.lon, l.lat, l.lon);
    if (d > maxM) continue;
    for (const v of index.visitsByLocation[l.id] ?? []) {
      const best = out.get(v.routeId);
      if (best === undefined || d < best) out.set(v.routeId, d);
    }
  }
  return out;
}

/** The empty-query trunk keys. With a usable fix: trunks with a boarding stop nearby, closest band first, then distance, then the
 *  picker order; they are marked nearby. Otherwise (or when none is nearby): trunks serving saved stops, in the picker order, not marked
 *  nearby. Otherwise none. */
export function emptyStateTrunks(
  cat: RouteKeyCatalog,
  distances: ReadonlyMap<Id, number> | null,
  savedRouteIds: Iterable<Id>,
): KeypadContext['emptyTrunks'] {
  const order = trunkOrder(cat);
  const rank = new Map(order.map((id, i) => [id, i] as const));
  if (distances) {
    const near = order
      .filter(id => nearbyBoost(distances.get(id)) > 0)
      .sort(
        (a, b) =>
          nearbyBoost(distances.get(b)) - nearbyBoost(distances.get(a)) ||
          distances.get(a)! - distances.get(b)! ||
          rank.get(a)! - rank.get(b)!,
      );
    if (near.length) return near.slice(0, ADAPTIVE_SLOTS).map(id => ({ id, nearby: true }));
  }
  const saved = new Set(savedRouteIds);
  return order
    .filter(id => saved.has(id))
    .slice(0, ADAPTIVE_SLOTS)
    .map(id => ({ id, nearby: false }));
}
