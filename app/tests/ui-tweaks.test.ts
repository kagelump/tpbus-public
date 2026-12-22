import { describe, it, expect } from 'vitest';
import { SettingsStore, parseSettings, SETTINGS_KEY, DEFAULT_SETTINGS } from '../src/core/settings';
import { compassHeading, angleDelta, normDeg } from '../src/core/heading';
import { ageLabel } from '../src/core/source';
import { inCoverage, inTaiwan, nearestWithin } from '../src/core/nearby';
import type { StorageLike } from '../src/core/home-store';

const memory = (): StorageLike & { raw: Map<string, string> } => {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: k => raw.get(k) ?? null,
    setItem: (k, v) => {
      raw.set(k, v);
    },
  };
};

describe('settings store', () => {
  it('starts from the defaults and persists a change', () => {
    const mem = memory(),
      s = new SettingsStore(mem);
    expect(s.get()).toEqual(DEFAULT_SETTINGS);
    s.set('keypadSide', 'left');
    expect(JSON.parse(mem.getItem(SETTINGS_KEY)!)).toEqual({ ...DEFAULT_SETTINGS, keypadSide: 'left' });
    expect(new SettingsStore(mem).get().keypadSide).toBe('left');
  });
  it('ignores the retired side-buttons switch either way, and the next save drops it', () => {
    for (const on of [true, false]) {
      const mem = memory();
      mem.setItem(SETTINGS_KEY, JSON.stringify({ showSideTabs: on, showBuses: true }));
      const s = new SettingsStore(mem);
      expect(s.get()).toEqual({ ...DEFAULT_SETTINGS, showBuses: true });
      s.set('lowPowerRide', true);
      expect(JSON.parse(mem.getItem(SETTINGS_KEY)!)).not.toHaveProperty('showSideTabs');
    }
  });
  it('keeps the experimental live buses off until the user opts in, and remembers the choice', () => {
    const mem = memory(),
      s = new SettingsStore(mem);
    expect(s.get().showBuses).toBe(false);
    s.set('showBuses', true);
    expect(new SettingsStore(mem).get().showBuses).toBe(true);
    expect(DEFAULT_SETTINGS).toMatchObject({ showBuses: false, bus3d: false, map3d: false, mapTheme: 'sage', stopTheme: 'sage' });
    expect(parseSettings('{"mapTheme":"grey","stopTheme":"classic"}')).toMatchObject({ mapTheme: 'grey', stopTheme: 'classic' });
    expect(parseSettings('{"mapTheme":"neon","stopTheme":7}')).toMatchObject({ mapTheme: 'sage', stopTheme: 'sage' }); // unknown: default
  });
  it('tells subscribers of each real change, after saving it, with the previous settings', () => {
    const mem = memory(),
      s = new SettingsStore(mem),
      seen: [string, boolean, boolean, string | undefined][] = [];
    const off = s.subscribe((now, prev) => seen.push(['a', now.showBuses, prev.showBuses, mem.getItem(SETTINGS_KEY) ?? undefined]));
    s.subscribe((now, prev) => seen.push(['b', now.showBuses, prev.showBuses, undefined]));
    s.set('showBuses', true);
    s.set('showBuses', true); // no change: no one is told
    expect(seen).toEqual([
      ['a', true, false, JSON.stringify({ ...DEFAULT_SETTINGS, showBuses: true })],
      ['b', true, false, undefined],
    ]);
    off();
    s.set('showBuses', false);
    expect(seen.slice(2)).toEqual([['b', false, true, undefined]]);
  });
  it('queues writes from subscribers and gives later subscribers the snapshots for each change', () => {
    const mem = memory();
    const s = new SettingsStore(mem);
    const seen: [boolean, boolean, boolean, boolean][] = [];
    s.subscribe((now, prev) => {
      if (now.showBuses && !prev.showBuses) s.set('bus3d', true);
    });
    s.subscribe((now, prev) => {
      seen.push([prev.showBuses, now.showBuses, prev.bus3d, now.bus3d]);
    });
    s.set('showBuses', true);
    expect(seen).toEqual([
      [false, true, false, false],
      [true, true, false, true],
    ]);
    expect(new SettingsStore(mem).get()).toMatchObject({ showBuses: true, bus3d: true });
  });
  it('a subscriber added while others are told waits for the next change', () => {
    const s = new SettingsStore(memory()),
      calls: string[] = [];
    s.subscribe(() => {
      calls.push('first');
      if (calls.length === 1) s.subscribe(() => calls.push('late'));
    });
    s.set('bus3d', true);
    expect(calls).toEqual(['first']);
    s.set('bus3d', false);
    expect(calls).toEqual(['first', 'first', 'late']);
  });
  it('a throwing subscriber does not stop the others; its error reaches the caller after the round', () => {
    const s = new SettingsStore(memory()),
      seen: string[] = [];
    s.subscribe(() => {
      throw new Error('boom');
    });
    s.subscribe((now, prev) => seen.push(`${prev.bus3d}->${now.bus3d}`));
    expect(() => s.set('bus3d', true)).toThrow('boom');
    expect(seen).toEqual(['false->true']);
    expect(s.get().bus3d).toBe(true);
  });
  it('puts the route keypad digits on the right by default and remembers the side', () => {
    const mem = memory(),
      s = new SettingsStore(mem);
    expect(s.get().keypadSide).toBe('right');
    s.set('keypadSide', 'left');
    expect(new SettingsStore(mem).get().keypadSide).toBe('left');
    expect(parseSettings('{"keypadSide":"up"}').keypadSide).toBe('right'); // unknown: default
  });
  it('keeps the experimental 3D buses off until turned on, and reads a saved choice', () => {
    const mem = memory(),
      s = new SettingsStore(mem);
    expect(s.get().bus3d).toBe(false);
    s.set('bus3d', true);
    expect(new SettingsStore(mem).get().bus3d).toBe(true);
    expect(parseSettings('{"showBuses":true,"bus3d":"yes"}').bus3d).toBe(false);
  });
  it('keeps the low-power follow mode off until turned on, and reads a saved choice', () => {
    const mem = memory(),
      s = new SettingsStore(mem);
    expect(s.get().lowPowerRide).toBe(false);
    s.set('lowPowerRide', true);
    expect(new SettingsStore(mem).get().lowPowerRide).toBe(true);
    expect(parseSettings('{"lowPowerRide":1}').lowPowerRide).toBe(false);
  });
  it('ignores junk and survives storage that throws', () => {
    for (const raw of ['{', 'null', '[]', '{"showBuses":"no"}', '7']) expect(parseSettings(raw)).toEqual(DEFAULT_SETTINGS);
    const bad: StorageLike = {
      getItem() {
        throw new Error('x');
      },
      setItem() {
        throw new Error('y');
      },
    };
    const s = new SettingsStore(bad);
    expect(() => s.set('showBuses', true)).not.toThrow();
    expect(s.get().showBuses).toBe(true);
  });
});

describe('compass heading', () => {
  it('uses the iOS tilt-compensated heading, normalised', () => {
    expect(compassHeading({ webkitCompassHeading: 90 })).toBe(90);
    expect(compassHeading({ webkitCompassHeading: 360 })).toBe(0);
  });
  it('turns an absolute alpha (counter-clockwise) into a clockwise heading, and rejects relative events', () => {
    expect(compassHeading({ alpha: 90, absolute: true })).toBe(270);
    expect(compassHeading({ alpha: 0, absolute: true })).toBe(0);
    expect(compassHeading({ alpha: 90, absolute: false })).toBeNull();
    expect(compassHeading({ alpha: null, absolute: true })).toBeNull();
    expect(compassHeading({})).toBeNull();
  });
  it('shortest signed turn across north', () => {
    expect(angleDelta(350, 10)).toBe(20);
    expect(angleDelta(10, 350)).toBe(-20);
    expect(normDeg(-30)).toBe(330);
  });
});

describe('age label', () => {
  const t = Date.UTC(2026, 10, 15, 2, 58, 25);
  it('is relative to the source clock in both languages', () => {
    expect(ageLabel(t, t + 20_000).text).toBe('剛剛');
    expect(ageLabel(t, t + 75_000).text).toBe('1分前');
    expect(ageLabel(t, t + 75_000, 'en').text).toBe('1m ago');
    expect(ageLabel(t, t + 61 * 60_000).stale).toBe(true);
    expect(ageLabel(t, t + 61 * 60_000).text).toBe('1小時前');
    expect(ageLabel(t, t + 90_000).stale).toBe(false);
  });
  it('says nothing when the source clock is missing or the device clock is behind it', () => {
    expect(ageLabel(null, t).text).toBe('');
    expect(ageLabel(Number.NaN, t).text).toBe('');
    expect(ageLabel(t, t - 120_000).text).toBe('');
  });
});

describe('launch helpers', () => {
  it('recognises Greater Taipei and rejects faraway or invalid fixes', () => {
    expect(inCoverage(25.033, 121.565)).toBe(true);
    expect(inCoverage(24.99, 121.46)).toBe(true);
    expect(inCoverage(37.77, -122.42)).toBe(false);
    expect(inCoverage(Number.NaN, 121.5)).toBe(false);
  });
  it('recognises all of Taiwan and its outer islands, for where the launch map may centre', () => {
    for (const [lat, lon] of [
      [25.033, 121.565], // Taipei
      [24.162, 120.6483], // Taichung
      [21.95, 120.78], // Kenting
      [24.4375, 118.3186], // Kinmen
      [26.2, 119.99], // Matsu
      [23.57, 119.58], // Penghu
    ] as const)
      expect(inTaiwan(lat, lon)).toBe(true);
    expect(inTaiwan(22.3, 114.17)).toBe(false); // Hong Kong
    expect(inTaiwan(26.21, 127.68)).toBe(false); // Okinawa
    expect(inTaiwan(Number.NaN, 121.5)).toBe(false);
  });
  it('picks the nearest saved side within range, else nothing', () => {
    const origin = { lat: 25.033, lon: 121.5654 };
    const locs = [
      { id: 'far', lat: 25.043, lon: 121.5654 },
      { id: 'near', lat: 25.034, lon: 121.5654 },
      { id: 'bad', lat: Number.NaN, lon: 0 },
    ];
    expect(nearestWithin(origin, locs, 800)?.loc.id).toBe('near');
    expect(nearestWithin(origin, [locs[0]!], 800)).toBeNull();
    expect(nearestWithin({ lat: Number.NaN, lon: 0 }, locs, 800)).toBeNull();
    expect(nearestWithin(origin, [], 800)).toBeNull();
  });
});
