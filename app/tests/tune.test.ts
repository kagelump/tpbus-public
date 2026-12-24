// ui/tune's defaults and the panel's sliders (ui/tune-params), which load apart: every parameter has one slider, whose range holds it.
import { expect, it } from 'vitest';
import { TUNE_DEFAULTS, tune } from '../src/ui/tune';
import { PARAMS } from '../src/ui/tune-params';

it('every parameter has one slider, with its default inside the range', () => {
  expect(PARAMS.map(p => p.key).sort()).toEqual(Object.keys(TUNE_DEFAULTS).sort());
  expect(tune).toEqual(TUNE_DEFAULTS);
  for (const p of PARAMS) {
    expect(p.def, p.key).toBe(TUNE_DEFAULTS[p.key]);
    expect(p.def, p.key).toBeGreaterThanOrEqual(p.min);
    expect(p.def, p.key).toBeLessThanOrEqual(p.max);
  }
});
