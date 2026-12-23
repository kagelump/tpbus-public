// Taipei and New Taipei city buses (公車聯營 and 新北市區公車): one section-fare scheme over both cities' fare feeds.
//
// Rules, as published (checked 2026-12-11):
// - NT$15 per section for adults, cash or card; students NT$12 by registered card (NT$15 cash); children, seniors (65+, Indigenous
//   55+), people with disabilities and one companion NT$8. The prices come from the feeds, not from this file.
//   https://ebus.gov.taipei/RelatedLinks/TicketInfo · https://www.busgroup.org.tw/fare
// - A ride that crosses a buffer zone is charged one more section (section-fare.ts).
// - MRT ↔ bus within 60 minutes on the same card: NT$8 off (student card NT$6), on Taipei Metro, the Circular and Sanying lines and the
//   Danhai and Ankeng light rail; not the Taoyuan Airport MRT, which lists no bus transfer discount (checked 2026-12-19).
//   https://pto.gov.taipei/News_Content.aspx?n=6B4D38874E971F4B&s=368ADCCC65AB0818
//   https://www.ntmetro.com.tw/basic/?mode=detail&node=509 · https://www.i-pass.com.tw/Preferential/Detail/GMZTMNQWERQDL64mh9Ji
// - Taipei's bus ↔ bus transfer discount covers *designated* routes only (臺北市聯營公車轉乘優惠補貼作業要點, 2018), and no feed lists
//   them: shown as possible, never applied.
// - 基北北桃 TPASS (NT$1,200 / 30 days) covers both cities' city buses.
// - Senior and disability welfare cards pay their own city's buses with monthly points (Taipei: 8 points a section). Whether a card's
//   points pay the other city's buses is not confirmed: possible, not applied.
//
// The route's own fare note (GetRoute ticketPriceDescriptionZh, kept as `Route.fareNotes`) cross-checks the feed: it catches routes the
// fare feed prices as ordinary sections that are free, distance-priced (1717) or night buses at 1.5 sections (212夜, 265夜, 39夜).
// Where the note states more sections than the feed lists boundaries for (about one route in ten on 2026-12-23, mostly freeway routes:
// 969 坪林-礁溪 is 五段票 with none listed), the unlisted boundaries may fall anywhere, several between two stops: any ride may cross
// them, so its fare runs up to that many more sections.
// Where the note states fewer, the feed has often cut one buffer zone into pieces (675, 299, 小8; 616 and 295副 are cut one way and
// whole the other): the pieces count as one zone when that gives the note's sections (joinSplitZones). Routes noted 一段票 with a
// boundary in the feed (261, 208區) keep the feed's: nothing published says which is right.
import type { Id } from '../types';
import type { FareScheme } from './scheme';
import { provenanceOf } from './scheme';
import { joinSplitZones, maxSections, sectionsCrossed, type BranchFare, type SectionFareData } from './section-fare';
import type { FareLegInput, FareReason, LegFare, Range, RiderProfile } from './types';

export const GREATER_TAIPEI_AUTHORITIES = ['tpe', 'ntpc'] as const;
/** Train lines (TDX LineID) whose rides get the bus ↔ MRT transfer discount: all but the Airport MRT (A). */
export const BUS_TRANSFER_LINES = ['BL', 'BR', 'G', 'O', 'R', 'Y', 'LB', 'V', 'K'] as const;
/** Bump when the rules below change (not when the feeds' data does). */
export const GREATER_TAIPEI_VERSION = 'gtp-2026-12-23';

/** What a route's fare note says, in the cases that matter to pricing. */
export type FareNote = { kind: 'sections'; n: number } | { kind: 'free' } | { kind: 'distance' } | { kind: 'special' } | { kind: 'other' };
const NUM: Record<string, number> = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
export function parseFareNote(text: string): FareNote {
  const t = text.replace(/\s+/g, '');
  if (/^免費/.test(t)) return { kind: 'free' };
  if (/里程/.test(t)) return { kind: 'distance' };
  if (/倍|票價表/.test(t)) return { kind: 'special' };
  const m = /^([一二兩三四五六七八九十])段票$/.exec(t);
  if (m) return { kind: 'sections', n: NUM[m[1]!]! };
  return { kind: 'other' };
}

export interface GreaterTaipeiInput {
  /** The parsed fare feeds, one per authority. */
  feeds: readonly SectionFareData[];
  /** The route's fare notes (`Route.fareNotes`); undefined when the index predates them. */
  notes(routeId: Id): readonly string[] | undefined;
}

const authorityOf = (routeId: Id): string => routeId.slice(0, routeId.indexOf(':'));

export function greaterTaipeiScheme(input: GreaterTaipeiInput): FareScheme {
  const byAuthority = new Map(input.feeds.map(f => [f.authority, f] as const));
  const scheme: FareScheme = {
    id: 'greater-taipei-city-bus',
    version: GREATER_TAIPEI_VERSION,
    authorities: GREATER_TAIPEI_AUTHORITIES,
    legFare: (leg, rider) => legFare(leg, rider),
    transfers: [
      {
        id: 'gtp-mrt-bus-transfer',
        from: { mode: 'metro', lines: BUS_TRANSFER_LINES },
        to: { mode: 'bus', authorities: GREATER_TAIPEI_AUTHORITIES },
        withinMin: 60,
        payment: 'card',
        discount: { adult: 8, student: 6 },
      },
      {
        id: 'gtp-bus-mrt-transfer',
        from: { mode: 'bus', authorities: GREATER_TAIPEI_AUTHORITIES },
        to: { mode: 'metro', lines: BUS_TRANSFER_LINES },
        withinMin: 60,
        payment: 'card',
        discount: { adult: 8, student: 6 },
      },
      {
        id: 'tpe-designated-bus-bus-transfer',
        from: { mode: 'bus' },
        to: { mode: 'bus', authorities: ['tpe'] },
        withinMin: 60,
        payment: 'card',
        discount: {},
        designatedOnly: true,
      },
    ],
    passes: [
      { id: 'tpass-kbnt', covers: leg => leg.mode === 'bus' && (GREATER_TAIPEI_AUTHORITIES as readonly string[]).includes(leg.authority) },
    ],
    welfare: { issuers: GREATER_TAIPEI_AUTHORITIES, classes: ['senior', 'disabled'] },
  };

  function legFare(leg: FareLegInput, rider: RiderProfile): LegFare {
    const feed = byAuthority.get(leg.authority);
    const provenance = provenanceOf(scheme, feed ? [feed.source] : []);
    const unknown = (...reasons: FareReason[]): LegFare => ({ status: 'unknown', reasons, provenance });
    if (leg.mode !== 'bus' || authorityOf(leg.routeId) !== leg.authority) return unknown('noScheme');
    const table = feed?.routes[leg.routeId];
    if (!table || !table.branches.length) return unknown('noFareData');

    const rawNotes = input.notes(leg.routeId);
    const notes = (rawNotes ?? []).map(parseFareNote);
    if (notes.some(n => n.kind === 'distance')) return unknown('distanceBased');
    if (notes.some(n => n.kind === 'special')) return unknown('specialFare');

    // A branch the feed prices some other way (by origin–destination pair, by distance) is not a section fare.
    if (table.branches.some(b => b.pricing && b.pricing !== 'SectionFare')) return unknown('specialFare');

    const reasons: FareReason[] = [];
    // Only a note that states free or a number of sections checks the feed; anything else ('分段收費', …) checks nothing.
    if (!notes.some(n => n.kind === 'sections' || n.kind === 'free')) reasons.push('noCrossCheck');

    const freeBranches = table.branches.filter(b => b.free).length;
    const noteFree = notes.some(n => n.kind === 'free');
    const notePaid = notes.some(n => n.kind === 'sections');
    if (freeBranches === table.branches.length) {
      if (notePaid) return unknown('freeBus', 'sourcesDisagree');
      return { status: reasons.length ? 'estimated' : 'exact', price: { min: 0, max: 0 }, reasons: ['freeBus', ...reasons], provenance };
    }
    if (noteFree && !notePaid) return unknown('freeBus', 'sourcesDisagree');
    if (freeBranches) return unknown('freeBus', 'branchesDisagree');

    // Boundaries of this direction the note counts and the feed does not list. A turnaround zone (loopZones) is listed, though no
    // one-direction ride crosses it.
    const declared = notes.flatMap(n => (n.kind === 'sections' ? [n.n] : []));
    const listed = Math.max(...table.branches.map(b => maxSections(b, leg.direction) + (b.loopZones ?? 0)));
    const unlisted = Math.max(0, ...declared.map(n => n - listed));
    const mostDeclared = Math.max(0, ...declared);

    let price: Range | undefined, sections: Range | undefined;
    let unplaced = 0;
    for (const b of table.branches) {
      const perSection = b.prices[rider.fareClass]?.[rider.payment];
      if (perSection === undefined) return unknown('noPriceForClass');
      const split = mostDeclared > 1 && mostDeclared < maxSections(b, leg.direction);
      const zones = split ? joinSplitZones(b.zones, leg.direction, leg.stopIds, mostDeclared) : b.zones;
      const c = sectionsCrossed(zones, leg.direction, leg.stopIds, leg.boarding, leg.alighting);
      unplaced += c.unplaced;
      const max = c.sections.max + unlisted;
      sections = widen(sections, { min: c.sections.min, max });
      price = widen(price, { min: c.sections.min * perSection, max: max * perSection });
    }
    if (unplaced) reasons.push('zoneNotOnPattern');
    else if (sections!.min !== sections!.max - unlisted) reasons.push('branchesDisagree');

    // The note's section count must match the feed's boundaries on some branch and direction.
    if (unlisted) reasons.push('sourcesDisagree');
    else if (declared.length) {
      // A through ride also crosses the turnaround zones (feed Direction 2) that no one-direction ride can.
      const counts = table.branches.flatMap((b: BranchFare) =>
        [maxSections(b, 0), maxSections(b, 1)].map(n => [n, n + (b.loopZones ?? 0)]).flat(),
      );
      if (!declared.some(n => counts.includes(n))) reasons.push('sourcesDisagree');
    }
    return { status: reasons.length ? 'estimated' : 'exact', price, sections, reasons, provenance };
  }
  return scheme;
}

const widen = (a: Range | undefined, b: Range): Range => (a ? { min: Math.min(a.min, b.min), max: Math.max(a.max, b.max) } : { ...b });
