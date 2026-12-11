// The signals channel's wire heads (presentation/signal-channel.ts): binary heads for native renderers, and for a `signalDetail` renderer
// (the web map) each head's look, unknown heads included, and the key that says when the heads show something new.
import { describe, expect, it } from 'vitest';
import { headLook, nativeSignalHeads, signalLookKey } from '../src/presentation/signal-channel';
import type { DirFeature } from '../src/core/signals/heads';
import { validSignalHead } from '../src/renderer-api/scene-validation';

const NOW = 1_000_000;
const feature = (over: Partial<DirFeature> = {}): DirFeature => ({
  id: 'd:A',
  k: 'h',
  icon: 'dc-v-ggg-mS',
  icon2: 'dh-v-AAA-r-mS',
  tr: 90,
  hd: 92,
  lon: 121.5,
  lat: 25.05,
  ...over,
});

describe('headLook', () => {
  it('reads the balls, every movement and the route use from the head keys', () => {
    expect(headLook(feature({ ru: 1 }))).toEqual({
      ball: { state: 'red' },
      movements: [
        { move: 'L', state: 'green' },
        { move: 'S', state: 'green' },
        { move: 'R', state: 'green' },
      ],
      routeUse: true,
    });
    expect(headLook(feature({ icon: 'dc-u-f-u', icon2: 'dh-u-----F', ru: 0 }))).toEqual({
      ball: { state: 'red', flashing: true },
      movements: [
        { move: 'L', state: 'amber', flashing: true },
        { move: 'R', state: 'unknown' },
      ],
      routeUse: false,
    });
    expect(headLook(feature({ icon2: 'dh-v-ooo-u' }))!.ball).toEqual({ state: 'unknown' });
    expect(headLook(feature())).not.toHaveProperty('routeUse'); // no route selected
    expect(headLook(feature({ icon: 'sig-j-h' }))).toBeNull();
  });
});

describe('nativeSignalHeads', () => {
  const opts = { nowMs: NOW, deviceNowMs: NOW + 500, ride: false };

  it('leaves a head whose balls are unknown out for a native renderer, and sends it to a detail renderer with no phases', () => {
    const unknown = feature({ icon: 'dc-v-uuu', icon2: 'dh-v-ooo-u' });
    expect(nativeSignalHeads([unknown], opts).heads).toEqual([]);
    const [h] = nativeSignalHeads([unknown], { ...opts, detail: true }).heads;
    expect(h).toMatchObject({ id: 'd:A:90', phases: [], arrowLamps: [{ move: 'L' }, { move: 'S' }, { move: 'R' }] });
    expect(h!.look!.ball).toEqual({ state: 'unknown' });
  });

  it('keeps the native fields as they were, and adds the look only for a detail renderer', () => {
    const native = nativeSignalHeads([feature()], opts).heads[0]!,
      detail = nativeSignalHeads([feature()], { ...opts, detail: true }).heads[0]!;
    expect(native.look).toBeUndefined();
    const { look, ...rest } = detail;
    expect(rest).toEqual(native);
    expect(look).toBeTruthy();
    expect(native.phases).toEqual([{ state: 'red', validUntilEpochMs: NOW + 30_500 }]);
    expect(native.emphasisMove).toBe('S');
  });

  it("stands a detail renderer's ride heads on kerb posts, as the web map draws a ride", () => {
    const ride = { ...opts, ride: true };
    const placed = feature({ ru: 1, s: 120, cd: { s: 12, atMs: NOW + 11_400, go: false } }),
      inView = feature({ id: 'd:B', ru: 1 });
    const native = nativeSignalHeads([placed, inView], ride).heads,
      detail = nativeSignalHeads([placed, inView], { ...ride, detail: true }).heads;
    expect(native.map(h => h.placement)).toEqual(['kerbPost', undefined]);
    expect(detail.map(h => h.placement)).toEqual(['kerbPost', 'kerbPost']);
    expect(detail[0]).toMatchObject({ showCountdown: true, phases: [{ state: 'red', validUntilEpochMs: NOW + 11_900 }] });
  });
});

describe('signalLookKey', () => {
  const heads = (now: number, cdAt?: number) =>
    nativeSignalHeads([feature(cdAt ? { ru: 1, s: 1, cd: { s: 9, atMs: cdAt, go: true } } : {})], {
      nowMs: now,
      deviceNowMs: now,
      ride: !!cdAt,
      detail: true,
    }).heads;

  it("ignores a window's end, but not a countdown's or a light's", () => {
    expect(signalLookKey(heads(NOW))).toBe(signalLookKey(heads(NOW + 1000)));
    expect(signalLookKey(heads(NOW, NOW + 9000))).toBe(signalLookKey(heads(NOW + 1000, NOW + 9000)));
    expect(signalLookKey(heads(NOW, NOW + 9000))).not.toBe(signalLookKey(heads(NOW, NOW + 19_000)));
    const green = nativeSignalHeads([feature({ icon2: 'dh-v-AAA-g-mS' })], { nowMs: NOW, deviceNowMs: NOW, ride: false, detail: true });
    expect(signalLookKey(green.heads)).not.toBe(signalLookKey(heads(NOW)));
  });
});

describe('validSignalHead with a look', () => {
  const head = nativeSignalHeads([feature()], { nowMs: NOW, deviceNowMs: NOW, ride: false, detail: true }).heads[0]!;
  it('takes a look with known states, each movement once', () => {
    expect(validSignalHead(head)).toBe(true);
    const look = head.look!;
    expect(validSignalHead({ ...head, look: { ...look, movements: [...look.movements, { move: 'L', state: 'red' }] } })).toBe(false);
    expect(validSignalHead({ ...head, look: { ...look, ball: { state: 'blue' as never } } })).toBe(false);
    expect(validSignalHead({ ...head, look: { ...look, movements: [{ move: 'U' as never, state: 'red' }] } })).toBe(false);
  });
});
