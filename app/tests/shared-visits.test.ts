// core/shared-visits: an index read back from JSON gets one object per visit again (tpbus#148), its data unchanged.
import { describe, expect, it } from 'vitest';
import { shareVisits } from '../src/core/shared-visits';
import type { StaticIndex } from '../src/core/types';
import { sampleIndex } from './support/index-sample';

describe('shareVisits', () => {
  it('gives an index read back from JSON one object per visit again, without changing its data', () => {
    const index = sampleIndex();
    const copied: StaticIndex = JSON.parse(JSON.stringify(index));
    const v = copied.sequences['tpe:R1:0']![1]!;
    expect(copied.visitsByLocation[v.locationId]).not.toContain(v);
    const shared = shareVisits(copied);
    expect(shared).toEqual(copied);
    expect(shared.visitsByLocation[v.locationId]).toContain(shared.sequences['tpe:R1:0']![1]);
    expect(copied.sequences['tpe:R1:0']![1]).toBe(v); // the input is not changed
  });

  it('leaves an index that already shares, and a visit whose stop lists a different one, as they are', () => {
    const index = sampleIndex();
    expect(shareVisits(index)).toBe(index);
    const copied: StaticIndex = JSON.parse(JSON.stringify(index));
    copied.sequences['tpe:R1:0']![1]!.nameEn = 'Only here';
    const shared = shareVisits(copied);
    expect(shared.sequences['tpe:R1:0']![1]!.nameEn).toBe('Only here');
    expect(shared).toEqual(copied);
  });
});
