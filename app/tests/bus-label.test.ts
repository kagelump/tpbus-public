import { describe, it, expect } from 'vitest';
import { busRouteLabel } from '../src/core/busLabel';

const index = {
  routes: {
    'tpe:R1': { id: 'tpe:R1', name: '敦化幹線', nameEn: 'Dunhua Metro Bus', departure: '', destination: '', operator: '' },
    'tpe:R2': { id: 'tpe:R2', name: '307', departure: '', destination: '', operator: '' },
  },
} as any;
describe('busRouteLabel', () => {
  it('follows the UI language, falling back to Chinese when there is no English name', () => {
    expect(busRouteLabel(index, 'zh-Hant', 'tpe:R1')).toBe('敦化幹線');
    expect(busRouteLabel(index, 'en', 'tpe:R1')).toBe('Dunhua Metro Bus');
    expect(busRouteLabel(index, 'en', 'tpe:R2')).toBe('307');
  });
  it('shows the bare number for a route the index does not know', () => {
    expect(busRouteLabel(index, 'en', 'tpe:R999')).toBe('999');
    expect(busRouteLabel(index, 'en', 'ntpc:R5')).toBe('5');
  });
});
