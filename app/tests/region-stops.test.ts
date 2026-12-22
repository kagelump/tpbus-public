// The iOS map's stop catalogs for the scheduled regions (core/stop-catalog.ts regionCatalogs, scripts/build-region-stops.mjs).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { groupPlaces, mapPlaces } from '../src/core/group';
import { withScheduled } from '../src/core/intercity';
import { regionManifest, regionsInView } from '../src/core/sched-regions';
import { buildRegionCatalog, buildStopCatalog } from '../src/core/stop-catalog';
// @ts-expect-error plain .mjs script, no types
import { buildRegionStops } from '../scripts/build-region-stops.mjs';
// @ts-expect-error plain .mjs script, no types
import { layTestRegion, REGION_STOP } from '../native-e2e/lib/region.mjs';
import { aaaBundle, bbbBundle, cityIndex, klBundle, manifest } from './fixtures/sched-regions';
import regionView from './fixtures/renderer/region-view.json';

describe('buildRegionCatalog', () => {
  const sides = (c: { sides: readonly unknown[][] }) => c.sides.map(s => s[1]);

  it('has the places the page draws with the region laid, and only those with a kerb of the region', () => {
    const catalog = buildRegionCatalog(cityIndex(), klBundle(), aaaBundle());
    const laid = withScheduled(cityIndex(), [klBundle(), aaaBundle()]);
    const drawn = mapPlaces(groupPlaces(Object.values(laid.locations))).flatMap(p => p.locations.map(l => l.id));
    expect(sides(catalog).length).toBeGreaterThan(0);
    for (const id of sides(catalog)) expect(drawn).toContain(id);
    expect(sides(catalog)).toContain('aaa:L1');
    expect(sides(catalog)).not.toContain('tpe:L1');
    expect(sides(catalog)).not.toContain('kl:L2');
  });

  it('leaves out kerbs where nobody can board, as the page does', () => {
    const laid = withScheduled(cityIndex(), [klBundle(), aaaBundle()]);
    const dropOff = Object.values(laid.locations).filter(l => l.dropOffOnly);
    expect(dropOff.map(l => l.id)).toContain('aaa:L2'); // the route ends there
    expect(sides(buildRegionCatalog(cityIndex(), klBundle(), aaaBundle()))).not.toContain('aaa:L2');
  });

  it('repeats a city side whose place the region adds a kerb to, with the joined place', () => {
    const bundle = aaaBundle();
    const near = { ...cityIndex().locations['tpe:L1']!, id: 'aaa:L1', lat: 25.0401 };
    const catalog = buildRegionCatalog(cityIndex(), null, { ...bundle, locations: { ...bundle.locations, 'aaa:L1': near } });
    const joined = catalog.sides.filter(s => s[4] === near.name);
    expect(joined.map(s => s[1]).sort()).toEqual(['aaa:L1', 'tpe:L1']);
    expect(new Set(joined.map(s => s[0])).size).toBe(1);
    expect(joined[0]![6]).toBeGreaterThan(buildStopCatalog(cityIndex()).sides[0]![6]);
  });
});

describe('buildStopCatalog', () => {
  it('leaves out the freeway points buses only drive past', () => {
    const index = cityIndex();
    const at = index.locations['tpe:L1']!;
    index.locations['ntpc:V1'] = { ...at, id: 'ntpc:V1', name: '國道3號42Km(虛擬站不停靠)' };
    expect(buildStopCatalog(index).sides.map(s => s[1])).toEqual(['tpe:L1']);
  });
});

describe('build-region-stops', () => {
  const dir = mkdtempSync(join(tmpdir(), 'region-stops-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const gz = (file: string, data: unknown) => writeFileSync(join(dir, file), gzipSync(JSON.stringify(data)));

  /** The Xcode build phase that stops an app without them. */
  const check = () => spawnSync('/bin/sh', ['ios/App/check-region-stops.sh', dir], { encoding: 'utf8' });

  it('writes one catalog a region beside its bundle, and none without scheduled data', async () => {
    mkdirSync(join(dir, 'geo/sched'), { recursive: true });
    expect(await buildRegionStops(dir)).toEqual([]);
    expect(check().status).toBe(0);
    const m = manifest();
    writeFileSync(
      join(dir, 'geo/sched/regions.json'),
      JSON.stringify({ ...m, regions: m.regions.map(r => ({ ...r, file: `geo/sched/${r.id}.json.gz` })) }),
    );
    gz('seed-static.json.gz', cityIndex());
    gz('geo/intercity.json.gz', klBundle());
    gz('geo/sched/aaa.json.gz', aaaBundle());
    gz('geo/sched/bbb.json.gz', bbbBundle());
    expect(check()).toMatchObject({ status: 1, stderr: expect.stringContaining('region aaa') });
    const written = await buildRegionStops(dir);
    expect(check().status).toBe(0);
    expect(written.map((w: { region: string }) => w.region)).toEqual(['kl', 'aaa', 'bbb']);
    expect(readdirSync(join(dir, 'geo/sched')).filter(f => f.startsWith('stops-'))).toEqual([
      'stops-aaa.json',
      'stops-bbb.json',
      'stops-kl.json',
    ]);
    expect(JSON.parse(readFileSync(join(dir, 'geo/sched/stops-aaa.json'), 'utf8'))).toEqual(
      buildRegionCatalog(cityIndex(), klBundle(), aaaBundle()),
    );
    gz('geo/sched/bbb.json.gz', aaaBundle());
    await expect(buildRegionStops(dir)).rejects.toThrow('region bbb');
    rmSync(join(dir, 'geo/sched/stops-bbb.json'));
    expect(check().stderr).toContain('region bbb');
  });

  it("makes the native gate's test region a catalog the size of a real one", async () => {
    layTestRegion(dir);
    const txg = (await buildRegionStops(dir)).find((w: { region: string }) => w.region === 'txg');
    expect(txg.sides).toBeGreaterThan(7000);
    const { sides } = JSON.parse(readFileSync(join(dir, 'geo/sched/stops-txg.json'), 'utf8'));
    expect(new Set(sides.filter((s: unknown[]) => s[4] === REGION_STOP.zh).map((s: unknown[]) => s[0])).size).toBe(1);
  });
});

it('the page asks for the regions the iOS map draws (StopRegionsTests.swift reads the same cases)', () => {
  const { regions } = regionManifest(regionView.manifest);
  for (const { name, view, zoom, expect: want } of regionView.cases) {
    const [west, south, east, north] = view as [number, number, number, number];
    expect(regionsInView(regions, { west, south, east, north }, zoom), name).toEqual(want);
  }
});
