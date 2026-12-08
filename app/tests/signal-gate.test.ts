// The signal gate both maps use (step 3.4f): off a ride, heads show from TOKENS.signal.minZoom, for at most maxInView controllers inside
// the exact view bounds. Synthetic controllers only (no signal plans): `signalGate` picks the controllers, `signalFeatures` evaluates them.
import { describe, expect, it, vi } from 'vitest';
import { SIGNAL_MAX_IN_VIEW, SIGNAL_MIN_ZOOM, signalGate } from '../src/presentation/signal-channel';
import { TOKENS } from '../src/presentation/tokens';

const VIEW = { west: 121.5, south: 25.0, east: 121.6, north: 25.1 };
const at = (id: string, lo: number, la: number) => ({ id, lo, la });
const inView = () => VIEW,
  noBounds = () => null,
  z = (zoom: number) => () => zoom;
const grid = (n: number) =>
  Array.from({ length: n }, (_, i) => at(`c${i}`, 121.5 + ((i % 10) + 0.5) / 100, 25.0 + (Math.floor(i / 10) + 0.5) / 1000));

describe('signal gate', () => {
  it('is the native gate, held in the tokens: zoom 15.5, at most 60, the exact view', () => {
    expect(TOKENS.signal).toEqual({ minZoom: 15.5, maxInView: 60, boundsPad: 0 });
    expect(SIGNAL_MIN_ZOOM).toBe(TOKENS.signal.minZoom);
    expect(SIGNAL_MAX_IN_VIEW).toBe(TOKENS.signal.maxInView);
  });

  it('shows nothing below the min zoom, without reading the bounds; from it, the controllers in view', () => {
    const cs = [at('a', 121.55, 25.05)],
      bounds = vi.fn(() => VIEW);
    expect(signalGate(cs, z(15.49), bounds)).toEqual([]);
    expect(signalGate(cs, z(12), bounds)).toEqual([]);
    expect(bounds).not.toHaveBeenCalled();
    expect(signalGate(cs, z(15.5), bounds)).toEqual(cs);
    expect(signalGate(cs, z(19), bounds)).toEqual(cs);
  });

  it('no bounds yet: nothing', () => {
    expect(signalGate([at('a', 121.55, 25.05)], z(17), noBounds)).toEqual([]);
  });

  it('keeps only controllers inside the exact view bounds (edges included, no padding)', () => {
    const cs = [
      at('in', 121.55, 25.05),
      at('west-edge', 121.5, 25.05),
      at('ne-corner', 121.6, 25.1),
      at('just-west', 121.4999, 25.05),
      at('just-east', 121.6001, 25.05),
      at('just-south', 121.55, 24.9999),
      at('just-north', 121.55, 25.1001),
      // inside GL's old 25 % padded box, outside the view
      at('old-pad', 121.62, 25.05),
    ];
    expect(signalGate(cs, z(17), inView).map(c => c.id)).toEqual(['in', 'west-edge', 'ne-corner']);
  });

  it('caps the controllers in view at 60, in the order given, and counts only those in view', () => {
    const shown = grid(75),
      outside = Array.from({ length: 20 }, (_, i) => at(`o${i}`, 122 + i / 100, 25.05));
    const picked = signalGate([...outside, ...shown], z(16), inView);
    expect(picked).toHaveLength(60);
    expect(picked).toEqual(shown.slice(0, 60));
    expect(signalGate(grid(59), z(16), inView)).toHaveLength(59);
  });

  it('applies another gate when given one (padding grows the box by a fraction of its size)', () => {
    const cs = [at('in', 121.55, 25.05), at('pad', 121.62, 25.05), at('far', 121.7, 25.05)];
    expect(signalGate(cs, z(16), inView, { minZoom: 16, maxInView: 10, boundsPad: 0.25 }).map(c => c.id)).toEqual(['in', 'pad']);
    expect(signalGate(cs, z(15.9), inView, { minZoom: 16, maxInView: 10, boundsPad: 0.25 })).toEqual([]);
  });
});
