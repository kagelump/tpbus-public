// Issue #49: merged branches and repeated stops in the route view, on synthetic routes over the fixture.
// - Variant names only: Route info lists them (no filter buttons) with the branch note, and every link is drawn dashed.
// - Duplicated seq values: both rows carry a 分支 tag, and only the links touching them are dashed (casing filter, dash array).
//   The solid link carries the direction chevrons (`rt-chev`); the dashed ones do not.
// - A loop: the terminal is one map square; tapping it selects the later visit without moving the camera, with one pill.
// The short branch notice above the stop list was removed on purpose in 54b2a30 (tests/route-detail.test.ts asserts its absence);
// the branch note now lives in Route info. Row tags and map features are also unit-tested in route-detail and route-map tests.
// Renderer-neutral: the route overlay is read as the app asked for it, through window.__tpbus.view (ui/view-hook.ts).
// How GL JS draws it (casing filter, dash array, chevron layer, the loop square's hit layers) is checked on `view.gl` only, by layer id.
//   npm run dev -- --host 127.0.0.1 --port 5351 --strictPort
//   node e2e/route-branches.mjs http://127.0.0.1:5351
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5351/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const context = await browser.newContext({
  viewport: { width: 375, height: 667 },
  isMobile: true,
  hasTouch: true,
  locale: 'zh-TW',
  reducedMotion: 'reduce',
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
const routeId = 'tpe:R-issue49';
const sheet = page.locator('#route-sheet');
const tags = name => sheet.locator(`.rd-tag.${name}-tag`);
const markerData = () =>
  page.evaluate(() => {
    const { gl, routeScene } = window.__tpbus.view;
    const scene = routeScene();
    return {
      stops: scene.stops,
      solid: scene.line,
      dashed: scene.approx,
      gl: gl && { casing: gl.getFilter('rt-casing'), dash: gl.getPaintProperty('rt-line-approx', 'line-dasharray') },
    };
  });

/** Open a synthetic five-stop route: 'variants' (names only), 'duplicate' (two rows share a seq) or 'loop' (ends where it starts). */
async function open(kind, withContext = false) {
  const start = await page.evaluate(
    ({ routeId, kind, withContext }) => {
      const t = window.__tpbus;
      t.clearRoute();
      const labels = kind === 'variants' ? { variants: ['經甲', '經乙'], variantsEn: ['Via A', 'Via B'] } : {};
      t.index.routes[routeId] = { id: routeId, name: '49', departure: '起點', destination: '終點', operator: '', ...labels };
      const sequence = Array.from({ length: 5 }, (_, i) => {
        const id = `tpe:issue49-l${kind === 'loop' && i === 4 ? 0 : i}`,
          name = `測試站${i}`;
        if (kind !== 'loop' || i !== 4)
          t.index.locations[id] = { id, name, address: '', bearing: '', lat: 25.02 + (i % 2) * 0.00045, lon: 121.5 + i * 0.00055 };
        return { routeId, direction: 0, seq: kind === 'duplicate' && i > 1 ? i - 1 : i, stopId: `tpe:issue49-s${i}`, locationId: id, name };
      });
      t.index.sequences[`${routeId}:0`] = sequence;
      if (withContext) t.openRouteDetail(routeId, 0, { contextLocationId: sequence[0].locationId, contextStopId: sequence[0].stopId });
      else t.openRouteDetail(routeId, 0);
      return sequence[0].locationId;
    },
    { routeId, kind, withContext },
  );
  await page.waitForFunction(routeId => {
    const { route, ctl, view } = window.__tpbus;
    return (
      route?.routeId === routeId &&
      route.detent === 'half' &&
      ctl.p === 0 &&
      !ctl.isSettling() &&
      !ctl.isCameraMoving() &&
      !view.moving() &&
      view.routeScene()?.stops.length > 0 &&
      (!view.gl || view.gl.isSourceLoaded('route-stops'))
    );
  }, routeId);
  return start;
}

try {
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.view && !document.getElementById('loading'), null, { timeout: 60000 });

  await open('variants');
  assert.equal(await tags('branch').count(), 0, 'variant names alone do not tag rows');
  await sheet.locator('[data-route-info] summary').click();
  assert.match(await sheet.locator('.rd-variants').textContent(), /經甲、經乙/);
  assert.match(await sheet.locator('[data-route-info] .detail-branch').textContent(), /站序可能混合不同分支/);
  assert.equal(
    await sheet
      .locator('button')
      .filter({ hasText: /經甲|經乙/ })
      .count(),
    0,
    'no branch filter buttons',
  );
  const variants = await markerData();
  assert.equal(variants.solid.length, 0);
  assert.equal(variants.dashed.length, 4);
  await page.evaluate(() => window.__tpbus.ctl.settle(1));
  await page.waitForFunction(() => window.__tpbus.route.detent === 'peek');
  assert.match(await page.locator('#routecaption').textContent(), /近似/);
  console.log('#49 variant names and the branch note are in Route info, without filters; every link is dashed');

  await open('duplicate');
  assert.equal(await sheet.locator('.rd-variants').count(), 0);
  assert.deepEqual(await tags('branch').evaluateAll(els => els.map(el => Number(el.closest('.rd-stop').dataset.occurrence))), [1, 2]);
  assert.equal(await sheet.getByRole('button', { name: /分支站序不確定/ }).count(), 2);
  const duplicate = await markerData();
  assert.deepEqual(
    duplicate.dashed.map(f => f.branch),
    [1, 1, 1],
  );
  assert.deepEqual(
    duplicate.solid.map(f => f.branch),
    [0],
  );
  if (duplicate.gl) {
    // GL JS: the dashed links are drawn dashed, and the casing leaves them out
    assert.deepEqual(duplicate.gl.dash, [0.5, 1.6]);
    assert.deepEqual(duplicate.gl.casing, ['!=', ['get', 'branch'], 1]);
    // and the casing's own lines carry the branch flag (on gl, the renderer contract's `branch`), so no casing is drawn under them
    const casingBranches = await page.waitForFunction(
      () => {
        const b = window.__tpbus.view.gl.querySourceFeatures('route-casing').map(f => f.properties.branch);
        return b.length && b;
      },
      null,
      { timeout: 10000 },
    );
    assert.deepEqual([...new Set(await casingBranches.jsonValue())].sort(), [0, 1], 'the casing source flags the branch stretches');
  }
  console.log('#49 duplicate-sourced rows are tagged and their links are dashed');
  if (duplicate.gl) {
    // GL JS: direction chevrons sit on the solid link only (the `route` source), never on the dashed ones.
    // Symbols are placed a frame or more after the source loads, so wait for them to show up.
    await page.waitForFunction(() => window.__tpbus.view.gl.queryRenderedFeatures({ layers: ['rt-chev'] }).length > 0, null, {
      timeout: 10000,
    });
    const chevrons = await page.evaluate(() => {
      const map = window.__tpbus.view.gl;
      return {
        source: map.getLayer('rt-chev')?.source,
        drawn: map.queryRenderedFeatures({ layers: ['rt-chev'] }).map(f => f.properties.branch),
      };
    });
    assert.equal(chevrons.source, 'route');
    assert.ok(chevrons.drawn.length > 0, 'the solid link shows direction chevrons');
    assert.ok(
      chevrons.drawn.every(b => b === 0),
      'chevrons only on the solid link',
    );
    console.log('#49 direction chevrons are drawn on the solid link');
  }

  const location = await open('loop', true);
  assert.equal(await sheet.locator('.rd-stop').count(), 5);
  assert.equal(await tags('repeat').textContent(), '第 2 次停靠');
  assert.deepEqual(
    (await markerData()).stops.filter(f => f.loc === location).map(f => [f.loop, f.terminal, f.occ]),
    [[1, 1, 4]],
  );
  await page.evaluate(location => {
    const t = window.__tpbus,
      { lat, lon } = t.index.locations[location];
    // Place the terminal and its context pill comfortably inside the live map band before tapping it.
    t.view.jumpTo({ center: [lon, lat], zoom: 16, pitch: 0, bearing: 0 }, { user: true });
    t.refreshOpenRoute();
  }, location);
  const point = await page.waitForFunction(
    location => {
      const { view } = window.__tpbus;
      const at = view.routeScene()?.stopAt[location];
      if (!at || view.moving()) return false;
      const { x, y } = view.project(at);
      if (!view.routeFocusVisible() || !document.elementFromPoint(x, y)?.closest('#map')) return false;
      if (view.gl) {
        // GL JS: the tap target is there, and the shared end is drawn as one square (the contract's `isLoop`), not as round markers.
        const hit = view.gl.queryRenderedFeatures([x, y], { layers: ['rt-hit'] });
        if (!hit.some(f => f.properties.loc === location)) return false;
        const square = view.gl.queryRenderedFeatures([x, y], { layers: ['rt-loop'] });
        if (!square.some(f => f.properties.loc === location)) return false;
      }
      return { x, y };
    },
    location,
    { timeout: 10000 },
  );
  if (await page.evaluate(() => !!window.__tpbus.view.gl)) {
    // GL JS: the round marker layers leave the shared end out (they filter `loop` 0), so its only marker is the square
    const round = await page.evaluate(
      ({ x, y, location }) =>
        window.__tpbus.view.gl
          .queryRenderedFeatures([x, y], { layers: ['rt-stop', 'rt-context', 'rt-selected'] })
          .filter(f => f.properties.loc === location).length,
      { ...(await point.jsonValue()), location },
    );
    assert.equal(round, 0, "the loop's shared end has no round marker");
    console.log("#637 the loop's shared end is drawn as one square on gl");
  }
  const before = await page.evaluate(() => window.__tpbus.view.camera());
  const { x, y } = await point.jsonValue();
  await page.touchscreen.tap(x, y);
  await page.waitForFunction(() => window.__tpbus.route?.selectedOccurrence === 4);
  assert.equal(await sheet.locator('.rd-stop[aria-current="true"]').getAttribute('data-occurrence'), '4');
  assert.deepEqual(await page.evaluate(() => window.__tpbus.view.camera()), before);
  assert.equal(await page.locator('.rt-pill.sel').getAttribute('data-occurrence'), '4');
  assert.equal(await page.locator('.rt-pill').count(), 1);
  assert.deepEqual(errors, []);
  console.log('#49 one loop square selects the later visit without moving the camera');
} finally {
  await browser.close();
}
