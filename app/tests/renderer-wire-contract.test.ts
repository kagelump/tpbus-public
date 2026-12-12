// Keeps the shared native wire fixtures (tests/fixtures/renderer/wire-contract/) equal to what NativeRendererClient sends. The Swift and Kotlin
// tests decode the same files, so a payload change reaches them only through these files. After an intended change, regenerate:
//   UPDATE_WIRE_CONTRACT=1 npx vitest run tests/renderer-wire-contract.test.ts
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildRejectFixtures,
  buildWireFixtures,
  type WireFixture,
  type WireRejectFixture,
} from './fixtures/renderer/wire-contract-fixtures';

const dir = join(__dirname, 'fixtures/renderer/wire-contract');
const update = process.env.UPDATE_WIRE_CONTRACT === '1';

interface ManifestEntry {
  file: string;
  entry: WireFixture['entry'];
  about: string;
  /** UTF-8 bytes of the payload as the client sends it (counted by channel). */
  bytes: number;
  /** Top-level parts of an update's `replace`, for reading the manifest. */
  parts?: string[];
  expect: 'accept' | 'reject';
  /** Reject fixtures only: the natives that refuse it, when not both. */
  rejectedBy?: readonly string[];
}

function entryOf(f: WireFixture | WireRejectFixture, expect: ManifestEntry['expect']): ManifestEntry {
  const o = JSON.parse(f.payload);
  const parts = o.kind === 'update' ? Object.keys(o.transaction.replace) : undefined;
  return {
    file: `${f.name}.json`,
    entry: f.entry,
    about: f.about,
    bytes: Buffer.byteLength(f.payload, 'utf8'),
    ...(parts ? { parts } : {}),
    expect,
    ...('rejectedBy' in f && f.rejectedBy ? { rejectedBy: f.rejectedBy } : {}),
  };
}

describe('native wire contract fixtures', async () => {
  const valid = await buildWireFixtures();
  const rejects = buildRejectFixtures(valid);
  const all = [...valid.map(f => ({ f, expect: 'accept' as const })), ...rejects.map(f => ({ f, expect: 'reject' as const }))];
  const manifest = { protocolVersion: JSON.parse(valid[0]!.payload).protocolVersion, fixtures: all.map(a => entryOf(a.f, a.expect)) };

  if (update) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const { f } of all) writeFileSync(join(dir, `${f.name}.json`), `${JSON.stringify(JSON.parse(f.payload), null, 2)}\n`);
    writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }

  it('the committed files are what the client sends (regenerate with UPDATE_WIRE_CONTRACT=1)', () => {
    expect(existsSync(join(dir, 'manifest.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))).toEqual(manifest);
    const files = readdirSync(dir)
      .filter(n => n !== 'manifest.json')
      .sort();
    expect(files).toEqual(all.map(a => `${a.f.name}.json`).sort());
    for (const { f } of all) {
      expect(JSON.parse(readFileSync(join(dir, `${f.name}.json`), 'utf8')), f.name).toEqual(JSON.parse(f.payload));
    }
  });

  it('cover the channels that change, in the wire shape the natives get', () => {
    const by = (name: string) => JSON.parse(valid.find(f => f.name === name)!.payload);
    // Route lines with a shape reference cross without points once the renderer reports road shapes; the initialize payload still has them.
    expect(by('update-context-stop').transaction.replace.context.routes[0].points).toEqual([]);
    expect(by('initialize').initialScene.context.routes[0].points.length).toBeGreaterThan(0);
    // Paths on a road shape go as the reference alone; tracks go with knots as columns.
    const fleetUpdate = by('update-fleet').transaction.replace.fleet;
    expect(fleetUpdate.paths[1]).toEqual({
      ref: fleetUpdate.paths[1].ref,
      shape: fleetUpdate.paths[1].shape,
      points: [],
      cumulativeMetres: [],
    });
    expect(fleetUpdate.tracks[0].knots).toBeUndefined();
    expect(fleetUpdate.tracks[0].motion.brk).toEqual([2]);
    const route = by('update-context-route').transaction.replace.context;
    expect(route.stops).toEqual([]); // protocol 2: route stop occurrences are their own part
    expect(route.routeStops.length).toBeGreaterThan(0);
    expect(route.routeStops.every((s: { routeOccurrence?: unknown }) => s.routeOccurrence)).toBe(true);
    expect(by('initialize').baseStyleJSON).toBeTypeOf('string');
  });

  it('every reject fixture differs from a valid one', () => {
    for (const r of rejects)
      expect(
        valid.some(v => v.payload === r.payload),
        r.name,
      ).toBe(false);
  });
});
