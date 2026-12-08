import { describe, expect, it } from 'vitest';
import { countdownKey, parseCountdownKey } from '../src/backends/gl-js/signal-heads-draw';

describe('countdown badge keys', () => {
  it('round-trips the colour and seconds', () => {
    for (const k of [
      { go: true, s: 7 },
      { go: false, s: 42 },
      { go: false, s: 199 },
    ])
      expect(parseCountdownKey(countdownKey(k.go, k.s))).toEqual(k);
  });
  it('rejects keys that are not countdowns', () => {
    for (const k of ['cd-g-0', 'cd-y-5', 'cd-r-1000', 'cd-r-05', 'dh-v-----g', 'cd-g-5-x', 'cd-r-42-e'])
      expect(parseCountdownKey(k)).toBeNull();
  });
});
