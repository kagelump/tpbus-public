import { describe, expect, it } from 'vitest';
import { nextStopLabel, directionPhrase } from '../src/core/label';
import { tabLabel } from '../src/ui/tabs';
import type { StaticIndex, RouteVisit } from '../src/core/types';

const v = (stop: string, loc: string, seq: number, name: string, nameEn?: string): RouteVisit => ({
  routeId: 'ntpc:R1',
  stopId: stop,
  direction: 0,
  seq,
  locationId: loc,
  name,
  ...(nameEn ? { nameEn } : {}),
});
const a = v('S1', 'L1', 1, '甲', 'Alpha'),
  b = v('S2', 'L2', 2, '乙(捷運)', 'Beta (MRT)');
const index = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  stats: { visits: 2, droppedVisits: 0, syntheticLocations: 0 },
  locations: {
    L1: { id: 'L1', name: '甲', address: '', lat: 25, lon: 121.5, bearing: 'N' },
    L2: { id: 'L2', name: '乙', address: '', lat: 25.001, lon: 121.5, bearing: 'N' },
  },
  routes: {},
  visitsByLocation: { L1: [a], L2: [b] },
  sequences: { 'ntpc:R1:0': [a, b] },
} as unknown as StaticIndex;

describe('boarding-side direction label', () => {
  it('names a side by its next stop, in both languages, with the parenthetical dropped from the short form', () => {
    const lab = nextStopLabel(index, 'L1');
    expect(directionPhrase(lab.short, lab, 'zh-Hant')).toBe('往 乙');
    expect(directionPhrase(lab.shortEn, lab, 'en')).toBe('to Beta');
    expect(directionPhrase(lab.next, lab, 'zh-Hant')).toBe('往 乙(捷運)');
  });
  it('capitalises a next stop the feed romanises in lower case', () => {
    const next = v('S2', 'L2', 2, '空軍總部', 'air force headquarters');
    const lab = nextStopLabel({ ...index, visitsByLocation: { L1: [a], L2: [next] }, sequences: { 'ntpc:R1:0': [a, next] } }, 'L1');
    expect(directionPhrase(lab.shortEn, lab, 'en', 'S')).toBe('Southbound to Air Force Headquarters');
  });
  it('puts the way buses travel in front when the side has a bearing', () => {
    const lab = nextStopLabel(index, 'L1');
    expect(directionPhrase('民權復興路口', lab, 'zh-Hant', 'W')).toBe('往西 民權復興路口');
    expect(directionPhrase('民權復興路口', lab, 'zh-Hant', 'SE')).toBe('往東南 民權復興路口');
    expect(directionPhrase('Beta', lab, 'en', 'NW')).toBe('Northwestbound to Beta');
    expect(directionPhrase('乙', lab, 'zh-Hant', '')).toBe('往 乙'); // no bearing in the feed
    expect(directionPhrase(null, { total: 1 }, 'zh-Hant', 'W')).toBe('終點站'); // never a bare compass word
  });
  it('says Terminus when every route ends at the side, never a raw compass letter like "to N"', () => {
    const lab = nextStopLabel(index, 'L2');
    expect(lab.next).toBeNull();
    expect(lab.total).toBe(1);
    expect(directionPhrase(lab.short, lab, 'zh-Hant')).toBe('終點站');
    expect(directionPhrase(lab.shortEn, lab, 'en')).toBe('Terminus');
    for (const lang of ['zh-Hant', 'en'] as const) {
      const t = tabLabel('L2', index, lang);
      expect(t.direction).not.toMatch(/\bN\b/);
      expect(t.direction).toBe(lang === 'en' ? 'Terminus' : '終點站');
    }
  });
  it('is empty (not "to ") for a side with no visits at all', () => {
    expect(directionPhrase(null, { total: 0 }, 'en')).toBe('');
    expect(directionPhrase('  ', { total: 0 }, 'zh-Hant')).toBe('');
  });
});
