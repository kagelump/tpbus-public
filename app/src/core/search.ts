import type { Place, StaticIndex } from './types';
import { type Lang, nameFor, DEFAULT_LANG } from './i18n';
import { labelParts, type LabelParts } from './route-label';
import { formerNote, formerNumber } from './former-routes';

export const norm = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/臺/g, '台')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase();
export type SearchHit =
  | { kind: 'place'; placeId: string; label: string; labelEn: string; sub: string; subEn: string; score: number }
  | {
      kind: 'route';
      routeId: string;
      routeName: string;
      routeNameEn: string;
      routeIds: string[];
      label: string;
      labelEn: string;
      sub: string;
      subEn: string;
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
}

/** Human-readable but stable part of a namespaced id, for telling same-name routes apart. */
const idCode = (id: string) => id.replace(/^(?:tpe|ntpc):R/, '');
const english = (s: string | undefined | null) => (s ?? '').trim();

export function buildSearchIndex(index: StaticIndex, places: readonly Place[]): SearchIndex {
  // One route result per exact source id. Same-name routes from different operators/branches are never folded together.
  const routes = Object.values(index.routes).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const nameCount = new Map<string, number>();
  for (const r of routes) nameCount.set(r.name, (nameCount.get(r.name) ?? 0) + 1);
  return {
    // Both Chinese and English keys are always indexed: searching works in either language regardless of the UI locale.
    places: places.map(p => ({
      p,
      k: norm(p.name),
      kEn: norm(p.nameEn ? english(p.nameEn) : ''),
      aliases: [
        ...new Set(
          p.locations
            .flatMap(l => [l.nameEn, ...(index.visitsByLocation[l.id] ?? []).map(v => v.nameEn)])
            .filter((s): s is string => !!s?.trim())
            .map(norm),
        ),
      ],
      a: norm(p.locations.map(l => l.address).join('|')),
    })),
    routes: routes.map(r => {
      const nameEn = english(r.nameEn),
        departureEn = english(r.departureEn),
        destinationEn = english(r.destinationEn);
      const parts = [r.operator, `${r.departure} ⇄ ${r.destination}`].map(s => (s ?? '').trim()).filter(Boolean);
      const partsEn = [r.operator, `${departureEn || r.departure} ⇄ ${destinationEn || r.destination}`]
        .map(s => (s ?? '').trim())
        .filter(Boolean);
      if ((r.variants?.length ?? 0) > 1) {
        parts.push(`${r.variants!.length} 個分支`);
        partsEn.push(`${r.variants!.length} branch${r.variants!.length === 1 ? '' : 'es'}`);
      }
      if ((nameCount.get(r.name) ?? 0) > 1) {
        parts.push(`來源代碼 ${idCode(r.id)}`);
        partsEn.push(`source code ${idCode(r.id)}`);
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
        sub: parts.join(' · '),
        subEn: partsEn.join(' · '),
        parts: labels.map(labelParts),
      };
    }),
  };
}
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

export function search(si: SearchIndex, query: string, limit = 20, lang: Lang = DEFAULT_LANG, opts: SearchOptions = {}): SearchHit[] {
  const q = norm(query);
  if (!q) return [];
  const qp = labelParts(query.trim()),
    qHead = norm(qp.head),
    bareNumber = !!qp.stem && !qHead && !qp.suffix.trim();
  const hits: SearchHit[] = [];
  for (const r of si.routes) {
    let s = Math.max(bestScore(r.k, r.kEn, q), ...r.alt.map(k => score(k, q)));
    if (s === 50 && bareNumber && numberInsideTime(r.parts, q)) s = 0;
    for (const p of r.parts) s = Math.max(s, numberScore(p, qp, qHead));
    if (s)
      hits.push({
        kind: 'route',
        routeId: r.id,
        routeName: r.name,
        routeNameEn: r.nameEn,
        routeIds: [r.id],
        label: nameFor(lang, r.name, r.nameEn),
        labelEn: r.nameEn,
        sub: lang === 'en' ? r.subEn : r.sub,
        subEn: r.subEn,
        score: s + 5 + Math.max(0, Math.min(3, opts.routeBoost?.(r.id) ?? 0)),
      });
  }
  for (const e of si.places) {
    let s = Math.max(bestScore(e.k, e.kEn, q), ...e.aliases.map(k => score(k, q)));
    if (!s && q.length >= 2 && e.a.includes(q)) s = 20;
    if (!s) continue;
    const bearings = [...new Set(e.p.locations.map(l => l.bearing).filter(Boolean))].join(' ') || e.p.locations[0]?.address || '';
    const sub = `${e.p.locations.length} 個站位 · ${bearings}`;
    const subEn = `${e.p.locations.length} boarding side${e.p.locations.length === 1 ? '' : 's'} · ${bearings}`;
    hits.push({
      kind: 'place',
      placeId: e.p.id,
      label: nameFor(lang, e.p.name, e.p.nameEn),
      labelEn: nameFor('en', e.p.name, e.p.nameEn),
      sub: lang === 'en' ? subEn : sub,
      subEn,
      score: s + Math.min(4, e.p.locations.length) * 0.1,
    });
  }
  const first = (h: SearchHit) => (opts.routesFirst && h.kind === 'place' ? 1 : 0);
  return hits
    .sort(
      (a, b) =>
        first(a) - first(b) ||
        b.score - a.score ||
        (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) ||
        ((a.kind === 'place' ? a.placeId : a.routeId) < (b.kind === 'place' ? b.placeId : b.routeId) ? -1 : 1),
    )
    .slice(0, limit);
}
