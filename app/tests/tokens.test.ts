// presentation/tokens.ts: the generated fixture is current, and the copies that cannot import the tokens agree with them.
// `npm run build:tokens` rewrites tests/fixtures/renderer/tokens.json (this file, with UPDATE_TOKENS=1).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUS_BOX_FALLBACK_HEX } from '../src/core/bus-box';
import { execFileSync } from 'node:child_process';
import { TOKENS } from '../src/presentation/tokens';
import { RIDE_STALE_S } from '../src/core/ride-banner';
import { PARAMS } from '../src/ui/tune';
import { PALS } from '../src/core/theme';
import { NEXT_BUS } from '../src/core/prediction/policy';
import { DEFAULT_APPEARANCE_TOKENS } from '../src/renderer-api/config';

const FIXTURE = new URL('./fixtures/renderer/tokens.json', import.meta.url);
const generated = () => ({
  $comment: 'Generated from app/src/presentation/tokens.ts by `npm run build:tokens`. Do not edit. For the Swift and Kotlin parity tests.',
  ...TOKENS,
});

describe('presentation tokens', () => {
  if (process.env.UPDATE_TOKENS === '1')
    it('writes the fixture', () => {
      writeFileSync(FIXTURE, JSON.stringify(generated(), null, 2) + '\n');
      execFileSync('npx', ['prettier', '--write', fileURLToPath(FIXTURE)], { stdio: 'ignore' });
    });

  it('the generated fixture matches tokens.ts (run `npm run build:tokens` after changing a token)', () => {
    expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual(generated());
  });

  it('come from their sources: the side palette, the next-bus rule, the renderer contract', () => {
    expect(TOKENS.palette).toEqual(PALS.map(p => p.c));
    expect(TOKENS.stop.atStopM).toBe(NEXT_BUS.atStopM);
    expect(TOKENS.bus.approachHex).toBe(DEFAULT_APPEARANCE_TOKENS.approachColorHex);
  });

  it('the copies outside presentation/ agree: the ride banner, the tuned lane defaults, the bus box fallback', () => {
    expect(RIDE_STALE_S).toBe(TOKENS.bus.staleAfterS);
    const def = (key: string) => PARAMS.find(p => p.key === key)?.def;
    expect(def('fadeLen')).toBe(TOKENS.lane.fadeLenM);
    expect(def('bayLen')).toBe(TOKENS.lane.bayM);
    expect(BUS_BOX_FALLBACK_HEX).toBe(TOKENS.bus.staleGreyHex);
  });

  it('nothing in src/ spells a token colour by hand again', () => {
    const SRC = fileURLToPath(new URL('../src/', import.meta.url));
    // The token's own sources, and the one core/ copy pinned above.
    const owners = new Set(['presentation/tokens.ts', 'renderer-api/config.ts', 'core/theme.ts', 'core/bus-box.ts']);
    const hexes = [TOKENS.bus.staleGreyHex, TOKENS.bus.approachHex].map(h => h.slice(1).toLowerCase());
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !owners.has(f));
    expect(files.length).toBeGreaterThan(50);
    for (const f of files) {
      const src = readFileSync(SRC + f, 'utf8').toLowerCase();
      for (const h of hexes) expect(src.includes(h), `${f} spells #${h}`).toBe(false);
    }
  });
});
