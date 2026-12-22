import { describe, expect, it } from 'vitest';
import { readSavedView, VIEW_MAX_AGE_MS } from '../src/core/launch-view';
import type { Camera } from '../src/core/scene';

const NOW = Date.UTC(2026, 10, 25);
const here: Camera = { center: [121.544, 25.052], zoom: 16, pitch: 0, bearing: 0 };
const saved = (camera: unknown, at = NOW - 1000) => JSON.stringify({ camera, at });

describe('launch view', () => {
  it('opens at the view you left', () => {
    expect(readSavedView(saved(here), NOW)).toEqual({ camera: here, at: NOW - 1000 });
  });
  it('opens at a view left anywhere in Taiwan, whose stops load when the map shows it', () => {
    const taichung = { ...here, center: [120.6483, 24.162] };
    expect(readSavedView(saved(taichung), NOW)?.camera).toEqual(taichung);
  });
  it('opens flat and north up, whatever the tilt and turn you left it at', () => {
    expect(readSavedView(saved({ ...here, pitch: 52, bearing: 130 }), NOW)?.camera).toEqual(here);
  });
  it('ignores a missing, old, out-of-area or malformed view', () => {
    for (const raw of [
      null,
      '',
      '{bad',
      saved(here, NOW - VIEW_MAX_AGE_MS - 1),
      saved({ ...here, center: [139.7, 35.7] }),
      saved({ ...here, zoom: Number.NaN }),
      saved({ center: [1] }),
    ])
      expect(readSavedView(raw, NOW)).toBeNull();
  });
});
