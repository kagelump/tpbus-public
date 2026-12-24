import { describe, expect, it } from 'vitest';
import { sideText } from '../src/core/side-text';
import type { StaticIndex } from '../src/core/types';

const stop = (name: string, nameEn: string) => ({ locationId: name, name, nameEn });
const index = {
  locations: { 甲: { bearing: 'E' }, 乙: {} },
  sequences: {
    'A:0': [stop('甲', 'First'), stop('丙(虛擬站不停靠)', 'Passed'), stop('乙', 'Second'), stop('丁(市府)', 'Third (City Hall)')],
  },
} as unknown as StaticIndex;
const ride = (boarding: number, locationId: string) => ({ routeId: 'A', direction: 0 as const, boarding, from: { locationId } });

describe('which side of the road a ride boards at', () => {
  it("names the ride's own next stop, past one the bus does not serve", () => {
    expect(sideText(index, ride(0, '甲'), 'zh-Hant')).toBe('往東 · 下一站 乙');
    expect(sideText(index, ride(0, '甲'), 'en')).toBe('Eastbound · next stop Second');
  });
  it('leaves out an unknown bearing and a name in brackets, and says nothing at the end of the line', () => {
    expect(sideText(index, ride(2, '乙'), 'zh-Hant')).toBe('下一站 丁');
    expect(sideText(index, ride(2, '乙'), 'en')).toBe('Next stop Third');
    expect(sideText(index, ride(3, '丁(市府)'), 'en')).toBe('');
    expect(sideText({}, ride(0, '甲'), 'en')).toBe('');
  });
});
