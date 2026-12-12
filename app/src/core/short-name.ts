// Short display names for bus routes in the arrival grid.
// Pure and self-contained (no imports) so scripts/short-names.mjs can load it directly under Node.
//
// Display only: search, route detail and accessibility labels keep the full source name. The aim is to drop
// words riders don't use ("通勤專車") without losing the part that identifies the bus. 幹線 is kept.
//
// Text rules, first match wins (see shortenText):
//   exact            307西藏三民 → 307                       the bus itself shows only the number
//   number-only      花季專車124 → 124                        likewise
//   drop-code        懷恩專車S31 → 懷恩專車                   the S-code isn't shown on the bus
//   shuttle          內科通勤專車22 → 內科專車22              stays distinct from 內科快線N
//                    南軟通勤專車中和線 → 南軟中和, 兒樂1號線 → 兒樂1
//   alias            臺北觀光巴士紅線 → 觀光紅線
//   via              265經中央路 → 265中央
//   drop-qualifier   a trailing "(…)" of 3+ characters is dropped: 小9(台灣好行-北投竹子湖) → 小9.
//                    Short marks such as (快) are kept because they change what the bus is.
//                    Routes from region timetables keep it (keepQualifier): there the builder writes it only to tell apart
//                    variants that would otherwise look alike, 14 and 14(9人小巴), 12 and 12(延駛飛機路).
//   as-is            everything else
//
// Layout of the result:
//   split    a leading number plus a short qualifier: big "304", small "承德" (also 262區, 606通勤)
//   postfix  a name plus a small qualifier, for routes that would otherwise look identical:
//            貓空左線(動物園) and 貓空左線(指南宮) → "貓空左線" + "動物園" / "指南宮". POSTFIX_QUALIFIER lists them;
//            a test checks the list stays complete against the route catalogue. A region route with a short name
//            (4 characters or less) keeps its qualifier the same way; a longer one wraps, the qualifier on the second line.
//   wrap     8+ characters: two lines.
//   plain    everything else, sized by length (`size`: ≤4 → 4 … 7 → 7, one step smaller each).

export type NameLayout = 'plain' | 'split' | 'postfix' | 'wrap';
export type NameSize = 4 | 5 | 6 | 7;

export interface ShortName {
  /** The short name as plain text. Labels still use the full route name. */
  text: string;
  layout: NameLayout;
  /** Font-size step for plain names: ≤4 characters → 4 (largest) … 7 (smallest). Wrapped names use 7. */
  size: NameSize;
  /** `split` only: the leading number (big). */
  id?: string;
  /** `split` and `postfix`: the small text after the name. */
  qualifier?: string;
  /** `wrap` only: the two lines. */
  lines?: [string, string];
  /** A trailing parenthetical that was dropped from the name, if any. */
  droppedQualifier?: string;
  /** The rule that produced `text` (for the mapping CSV and for tests). */
  rule: string;
}

/** Names that map to a fixed short name. */
export const EXACT: Readonly<Record<string, string>> = { '307西藏三民': '307' };
/** Routes that keep their qualifier as a postfix because the short name alone would be ambiguous (see header). */
export const POSTFIX_QUALIFIER: ReadonlySet<string> = new Set(['貓空左線(動物園)', '貓空左線(指南宮)']);

const chars = (s: string) => [...s].length;

/** Apply the text rules to a Chinese route name. Returns the shortened text and which rule fired. */
export function shortenText(name: string): { text: string; rule: string; droppedQualifier?: string } {
  const n = name.trim();
  const exact = EXACT[n];
  if (exact !== undefined) return { text: exact, rule: 'exact' };
  let m: RegExpExecArray | null;
  if ((m = /^花季專車(\d+)$/.exec(n))) return { text: m[1]!, rule: 'number-only' };
  if ((m = /^(懷恩專車)S\d+$/.exec(n))) return { text: m[1]!, rule: 'drop-code' };
  if ((m = /^內科通勤專車(\d+)$/.exec(n))) return { text: `內科專車${m[1]}`, rule: 'shuttle' };
  if ((m = /^南軟通勤專車(.+)線$/.exec(n))) return { text: `南軟${m[1]}`, rule: 'shuttle' };
  if ((m = /^兒樂(\d+)號線$/.exec(n))) return { text: `兒樂${m[1]}`, rule: 'shuttle' };
  if ((m = /^臺北觀光巴士(.+)$/.exec(n))) return { text: `觀光${m[1]}`, rule: 'alias' };
  if ((m = /^(\d+)經(.+?)路?$/.exec(n))) return { text: `${m[1]}${m[2]}`, rule: 'via' };
  // A trailing parenthetical of 3+ characters is a qualifier (a place name), not part of the identity.
  if ((m = /^(.+?)\(([^()]{3,})\)$/.exec(n))) return { text: m[1]!, rule: 'drop-qualifier', droppedQualifier: m[2]! };
  return { text: n, rule: 'as-is' };
}

/** Split a name that starts with digits into its number and a short qualifier, e.g. 304承德 → 304 + 承德. */
export function splitNumber(text: string): { id: string; qualifier: string } | null {
  const m = /^(\d+)([^\d]{1,3})$/.exec(text);
  return m ? { id: m[1]!, qualifier: m[2]! } : null;
}

const sizeFor = (len: number): NameSize => (len <= 4 ? 4 : len === 5 ? 5 : len === 6 ? 6 : 7);

function wrapLines(text: string): [string, string] {
  const p = text.indexOf('(');
  if (p > 0) return [text.slice(0, p), text.slice(p)];
  const h = text.indexOf('-');
  if (h > 0) return [text.slice(0, h + 1), text.slice(h + 1)];
  const cs = [...text],
    mid = Math.ceil(cs.length / 2);
  return [cs.slice(0, mid).join(''), cs.slice(mid).join('')];
}

/**
 * Short display name and layout for one route name. `keepQualifier` (region timetable routes) never drops a trailing "(…)": it is
 * shown small after a short name, or wrapped under a long one.
 */
export function shortRouteName(name: string, keepQualifier = false): ShortName {
  const { text, rule, droppedQualifier } = shortenText(name);
  const base = { text, rule, ...(droppedQualifier ? { droppedQualifier } : {}) };
  if (droppedQualifier && (POSTFIX_QUALIFIER.has(name.trim()) || (keepQualifier && chars(text) <= 4)))
    return { ...base, layout: 'postfix', size: sizeFor(chars(text)), qualifier: droppedQualifier };
  if (droppedQualifier && keepQualifier) {
    const full = name.trim();
    return { text: full, rule: 'as-is', layout: 'wrap', size: 7, lines: [text, `(${droppedQualifier})`] };
  }
  const split = splitNumber(text);
  if (split) return { ...base, layout: 'split', size: 4, ...split };
  const len = chars(text);
  if (len >= 8) return { ...base, layout: 'wrap', size: 7, lines: wrapLines(text) };
  return { ...base, layout: 'plain', size: sizeFor(len) };
}

/**
 * Whether the name is short enough for the three-column grid (~90px of room beside the ETA): a bare number or at most
 * three characters, with no wrapping. Anything longer sends the whole grid to two columns.
 */
export const fitsThreeColumns = (s: ShortName): boolean => s.layout === 'plain' && chars(s.text) <= 3;

// ---- catalog-level: names that become identical after shortening ----

export interface RouteLike {
  id: string;
  name: string;
}
export interface CatalogEntry extends ShortName {
  routeId: string;
  fullName: string;
  /** Other route ids that share this exact short name. */
  sharedWith: string[];
}

export function buildShortNames(routes: Iterable<RouteLike>): Map<string, CatalogEntry> {
  const out = new Map<string, CatalogEntry>(),
    byText = new Map<string, string[]>();
  for (const r of routes) {
    const s = shortRouteName(r.name);
    out.set(r.id, { ...s, routeId: r.id, fullName: r.name, sharedWith: [] });
    (byText.get(s.text) ?? byText.set(s.text, []).get(s.text)!).push(r.id);
  }
  for (const ids of byText.values()) if (ids.length > 1) for (const id of ids) out.get(id)!.sharedWith = ids.filter(x => x !== id);
  return out;
}

/** Routes that collide with another only because a qualifier was dropped, yet are not in POSTFIX_QUALIFIER. Should be empty. */
export const unpostfixedCollisions = (cat: Map<string, CatalogEntry>): CatalogEntry[] =>
  [...cat.values()].filter(e => e.sharedWith.length > 0 && e.droppedQualifier && e.layout !== 'postfix');

/** A name for text lists (no room constraints): the short name, with a postfix qualifier kept so look-alikes stay distinct. */
export function plainLabel(name: string, keepQualifier = false): string {
  const s = shortRouteName(name, keepQualifier);
  return s.layout === 'postfix' ? `${s.text}(${s.qualifier})` : s.text;
}

/**
 * Pairs of different routes that are meant to look identical in the grid: 307西藏三民 is the same bus line as 307 (the bus
 * shows just "307"), and the four 懷恩專車 routes share a destination and don't show their S-code on the bus.
 */
export function isIntendedLookalike(a: string, b: string): boolean {
  if ((a === '307' && b === '307西藏三民') || (a === '307西藏三民' && b === '307')) return true;
  return /^懷恩專車S\d+$/.test(a) && /^懷恩專車S\d+$/.test(b);
}

// ---- the ride card's bus pill (Android Live Update) ----
//
// The system draws the bus at most 40 × 20 dp, so a name gets one line of about four characters, or two lines of about four and a
// half in smaller type: about eight characters in all. A longer name is cut down further than the arrival grid's short name, keeping what
// is painted on the bus: a timed F-route variant is its route number (F151-0655、1040 → F151), an origin–destination route drops
// 捷運 and 站 and puts one end on each line (捷運景安站-三峽臺北大學 → 景安 / 三峽臺北…), and whatever still overflows ends in "…".

/** Width in CJK characters: a Chinese character is one, a digit or Latin letter about 0.6 in the pill's heavy type. */
const labelWidth = (s: string): number => [...s].reduce((w, c) => w + (c.codePointAt(0)! >= 0x2e80 ? 1 : 0.6), 0);
/** Most a line of two holds. */
const PILL_LINE = 4.6;
/** Widest name kept on one line: wider, two lines give type as large. */
const PILL_ONE_LINE = 4;

function fitLine(s: string): string {
  if (labelWidth(s) <= PILL_LINE) return s;
  let cs = [...s];
  while (cs.length > 1 && labelWidth(cs.join('') + '…') > PILL_LINE) cs = cs.slice(0, -1);
  return cs.join('') + '…';
}

/** One end of an origin–destination name: 捷運景安站 → 景安; a place in brackets is dropped (林口(文化三路) → 林口). */
const placeName = (s: string): string => {
  const plain = s.replace(/\([^()]*\)/g, '');
  const metro = /^捷運(.+?)站$/.exec(plain);
  return (metro ? metro[1] : plain) || s;
};

/** Splits text in two with the lines as even as they can be, the second the longer: 貢寮區學生專車 → 貢寮區 / 學生專車. */
function balanced(text: string): string[] {
  const cs = [...text];
  let best = 1;
  for (let cut = 1; cut < cs.length; cut++) {
    const worst = (k: number) => Math.max(labelWidth(cs.slice(0, k).join('')), labelWidth(cs.slice(k).join('')) - 0.01);
    if (worst(cut) < worst(best)) best = cut;
  }
  return [fitLine(cs.slice(0, best).join('')), fitLine(cs.slice(best).join(''))];
}

/** The route on the ride card's bus: one or two lines (see above). */
export function rideRouteLabel(name: string): string[] {
  const s = shortRouteName(name);
  if (s.layout === 'postfix' && s.qualifier) return [fitLine(s.text), fitLine(s.qualifier)];
  let text = s.text;
  const timed = /^([A-Z]?\d+[A-Z]?)-\d{4}/.exec(text);
  if (timed) text = timed[1]!;
  if (labelWidth(text) <= PILL_ONE_LINE) return [text];
  // Origin–destination: one end a line (a loop that comes back names the middle instead).
  const ends = text.split('-').filter(Boolean);
  if (ends.length >= 2) {
    const first = placeName(ends[0]!);
    let last = placeName(ends[ends.length - 1]!);
    if (last === first && ends.length > 2) last = placeName(ends[1]!);
    return [fitLine(first), fitLine(last)];
  }
  // A route number and what follows it (629汐東捷運先導公車, 紅37行經海洋都心社區), or a name and its number (市民小巴12).
  const parts = /^([紅藍綠棕橘黃小]?[A-Z]?\d+[A-Z]?)(\D.*)$/.exec(text) ?? /^(\D+?)(\d+)$/.exec(text) ?? /^(.+)(幹線)$/.exec(text);
  if (parts) return [fitLine(parts[1]!), fitLine(parts[2]!)];
  return balanced(text);
}
