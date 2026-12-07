// @vitest-environment happy-dom
// The phone compass adapter (data/heading.ts): which source it listens to (the native TPBusLocation heading, Android Chrome's absolute
// orientation, iOS's webkitCompassHeading), when it starts (at once, or after the iOS permission on the first tap), and the 2° filter.
// deviceorientation events are dispatched on the window as the browser would (#389, #387).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  available: false,
  onHeading: null as ((deg: number) => void) | null,
  stop: vi.fn(),
}));
vi.mock('../src/data/location', () => ({
  hasNativeLocationService: () => native.available,
  watchNativeHeading: (fn: (deg: number) => void) => {
    native.onHeading = fn;
    return native.stop;
  },
}));
import { armHeadingOnGesture, headingSupported } from '../src/data/heading';

const ABS = 'ondeviceorientationabsolute';
/** The page's DeviceOrientationEvent: absent, plain (Android, desktop), or with iOS's requestPermission. */
function orientationApi(kind: 'none' | 'plain' | 'ios', answer?: Promise<'granted' | 'denied'>) {
  const w = window as unknown as Record<string, unknown>;
  delete w.DeviceOrientationEvent;
  if (kind === 'none') return null;
  const requestPermission = vi.fn(() => answer ?? Promise.resolve('granted' as const));
  const ctor = kind === 'ios' ? Object.assign(class {}, { requestPermission }) : class {};
  w.DeviceOrientationEvent = ctor;
  return requestPermission;
}
const orient = (type: 'deviceorientation' | 'deviceorientationabsolute', props: Record<string, unknown>) =>
  window.dispatchEvent(Object.assign(new Event(type), props));
const tap = () => document.dispatchEvent(new Event('pointerup'));
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  native.available = false;
  native.onHeading = null;
  native.stop.mockReset();
  delete (window as unknown as Record<string, unknown>)[ABS];
});
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).DeviceOrientationEvent;
  delete (window as unknown as Record<string, unknown>)[ABS];
});

describe('headingSupported', () => {
  it('follows the DeviceOrientationEvent API', () => {
    orientationApi('none');
    expect(headingSupported()).toBe(false);
    orientationApi('plain');
    expect(headingSupported()).toBe(true);
  });
});

describe('armHeadingOnGesture', () => {
  it('iOS Safari: listens only after the permission asked on the first tap is granted, and asks once', async () => {
    const ask = orientationApi('ios')!;
    const seen: number[] = [];
    armHeadingOnGesture(h => seen.push(h));
    orient('deviceorientation', { webkitCompassHeading: 30 });
    expect(ask).not.toHaveBeenCalled(); // no prompt without a gesture
    expect(seen).toEqual([]);
    tap();
    tap();
    expect(ask).toHaveBeenCalledTimes(1);
    await flush();
    orient('deviceorientation', { webkitCompassHeading: 30 });
    orient('deviceorientation', { webkitCompassHeading: 31 }); // under 2°: no repaint
    orient('deviceorientation', { webkitCompassHeading: 33 });
    orient('deviceorientation', { webkitCompassHeading: 361 }); // wraps: 1° is 32° from 33°
    orient('deviceorientation', { alpha: 100 }); // no north on a relative event: ignored
    expect(seen).toEqual([30, 33, 1]);
  });
  it('iOS Safari: a denied or failed permission never listens', async () => {
    for (const answer of [Promise.resolve('denied' as const), Promise.reject(new Error('NotAllowedError'))]) {
      answer.catch(() => {});
      orientationApi('ios', answer);
      const seen: number[] = [];
      armHeadingOnGesture(h => seen.push(h));
      tap();
      await flush();
      orient('deviceorientation', { webkitCompassHeading: 90 });
      expect(seen).toEqual([]);
    }
  });
  it('Android Chrome: listens at once to the absolute event, which carries north (alpha counter-clockwise)', () => {
    orientationApi('plain');
    (window as unknown as Record<string, unknown>)[ABS] = null;
    const seen: number[] = [];
    armHeadingOnGesture(h => seen.push(h));
    orient('deviceorientationabsolute', { alpha: 90, absolute: true });
    orient('deviceorientation', { alpha: 10, absolute: false }); // the relative event is not listened to
    orient('deviceorientationabsolute', { alpha: 89, absolute: true }); // 1°: filtered
    orient('deviceorientationabsolute', { alpha: 0, absolute: true });
    orient('deviceorientationabsolute', { alpha: null, absolute: true });
    expect(seen).toEqual([270, 0]);
  });
  it('desktop or Android without the absolute event: listens at once to deviceorientation', () => {
    orientationApi('plain');
    const seen: number[] = [];
    armHeadingOnGesture(h => seen.push(h));
    orient('deviceorientation', { alpha: 45, absolute: true });
    orient('deviceorientation', { alpha: 45, absolute: false });
    expect(seen).toEqual([315]);
  });
  it('no orientation API: nothing listens and nothing is asked', () => {
    orientationApi('none');
    const fn = vi.fn();
    armHeadingOnGesture(fn);
    tap();
    orient('deviceorientation', { webkitCompassHeading: 10 });
    expect(fn).not.toHaveBeenCalled();
  });
  it('native app: uses the TPBusLocation heading (no browser events, no prompt), with the same 2° filter and wrap', () => {
    native.available = true;
    const ask = orientationApi('ios')!;
    const seen: number[] = [];
    armHeadingOnGesture(h => seen.push(h));
    expect(native.onHeading).not.toBeNull();
    tap();
    expect(ask).not.toHaveBeenCalled();
    orient('deviceorientation', { webkitCompassHeading: 200 });
    for (const d of [359, 0.5, 2, 362]) native.onHeading!(d);
    expect(seen).toEqual([359, 2]); // 0.5 is 1.5° from 359; 362 wraps to 2
  });
});
