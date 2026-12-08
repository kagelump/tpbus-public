// Issue #139: a stop opened while it is off the map must reveal the map AT that stop when the sheet is dragged down,
// not wherever the camera was left. Covers the search path (real UI), a #/stop launch link, and the control case:
// a stop already on screen keeps the user's own map view. Back from a searched stop still returns to the search camera.
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/stop-reveal.mjs http://127.0.0.1:5197
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5197/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];
const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111320 * Math.cos((25 * Math.PI) / 180), (a[1] - b[1]) * 110574);
const center = page => page.evaluate(() => window.__tpbus.view.camera().center);
const ready = page => page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });

async function newPage(hash = '') {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href + hash);
  await ready(page);
  return page;
}

/** The place farthest from `from` that has arrivals to show. */
const farPlace = (page, from) =>
  page.evaluate(([lng, lat]) => {
    const t = window.__tpbus;
    let best = null,
      bd = -1;
    for (const p of t.places) {
      const d = Math.hypot(p.lon - lng, p.lat - lat);
      if (d > bd && t.index.visitsByLocation[p.locations[0].id]) [bd, best] = [d, { id: p.id, name: p.name, at: [p.lon, p.lat] }];
    }
    return best;
  }, from);

/** Wait for the stop sheet, then drag it all the way down to the map and return where the map ends up. */
async function revealMap(page) {
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.ctl.p < 0.05, null, { timeout: 15000 });
  await page.evaluate(() => window.__tpbus.ctl.settle(1));
  await page.waitForFunction(() => window.__tpbus.ctl.p > 0.98, null, { timeout: 15000 });
  await page.waitForTimeout(800);
  return center(page);
}

try {
  // 1. Search for a stop far from the current map view and open it from the results list.
  {
    const page = await newPage();
    const before = await center(page);
    const far = await farPlace(page, before);
    assert.ok(metres(before, far.at) > 2000, `fixture needs a stop off screen (farthest is ${Math.round(metres(before, far.at))} m)`);
    await page.fill('#q', far.name);
    const hit = page.locator(`#results .search-hit[data-focus-key^="search:${far.id}:"]`).first();
    await hit.waitFor({ timeout: 10000 });
    await hit.click();
    const d = metres(await revealMap(page), far.at);
    console.log(`search: "${far.name}" is ${Math.round(d)} m from the revealed map centre`);
    assert.ok(d < 400, `search: map revealed ${Math.round(d)} m from the stop`);
    // Back returns through the search frame to the map the user left, not the stop's map.
    await page.evaluate(() => window.__tpbus.ctl.settle(0));
    await page.waitForFunction(() => window.__tpbus.ctl.p < 0.05, null, { timeout: 15000 });
    const backTo = async () => {
      await page.evaluate(() => window.__tpbus.back());
      await page.waitForTimeout(900);
      return page.evaluate(() => window.__tpbus.navigation.current.kind);
    };
    assert.equal(await backTo(), 'search', 'the first Back returns to the search');
    assert.equal(await backTo(), 'map', 'the second Back returns to the map');
    const back = metres(await center(page), before);
    console.log(`search: Back left the map ${Math.round(back)} m from where the search started`);
    assert.ok(back < 400, `search: Back returned ${Math.round(back)} m from the original map view`);
    await page.close();
  }

  // 1b. Close (✕) on a searched stop leaves the map at that stop, the same place the drag reveals.
  {
    const page = await newPage();
    const far = await farPlace(page, await center(page));
    await page.fill('#q', far.name);
    const hit = page.locator(`#results .search-hit[data-focus-key^="search:${far.id}:"]`).first();
    await hit.waitFor({ timeout: 10000 });
    await hit.click();
    await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.ctl.p < 0.05, null, { timeout: 15000 });
    await page.evaluate(() => window.__tpbus.closePlace());
    await page.waitForFunction(() => !window.__tpbus.place && window.__tpbus.screen === 'map', null, { timeout: 15000 });
    await page.waitForTimeout(800);
    const d = metres(await center(page), far.at);
    console.log(`search close: map left ${Math.round(d)} m from the closed stop`);
    assert.ok(d < 400, `search close: map left ${Math.round(d)} m from the stop`);
    await page.close();
  }

  // 2. A #/stop launch link to a stop outside the launch view.
  {
    const probe = await newPage();
    const far = await farPlace(probe, await center(probe));
    await probe.close();
    const page = await newPage(`#/stop/${encodeURIComponent(far.id)}`);
    // The map frame under the opened stop is the launch view: the stop must have started outside it.
    const launch = await page.evaluate(() => window.__tpbus.navigation.stack.at(-1));
    assert.equal(launch?.kind, 'map', 'the link opened over the launch map');
    const off = metres(launch.camera.center, far.at);
    assert.ok(off > 2000, `the linked stop starts outside the launch view (${Math.round(off)} m away)`);
    const d = metres(await revealMap(page), far.at);
    console.log(`stop link: "${far.name}" is ${Math.round(d)} m from the revealed map centre`);
    assert.ok(d < 400, `stop link: map revealed ${Math.round(d)} m from the stop`);
    await page.close();
  }

  // 3. Control: a stop already on screen (a map tap) keeps the user's own map view when revealed.
  {
    const page = await newPage();
    const near = await page.evaluate(() => {
      const t = window.__tpbus,
        v = t.view,
        [lng, lat] = v.camera().center,
        box = document.getElementById('map').getBoundingClientRect(),
        onScreen = p => {
          const q = v.project([p.lon, p.lat]);
          return q.x >= 0 && q.x <= box.width && q.y >= 0 && q.y <= box.height;
        };
      let best = null,
        bd = Infinity;
      for (const p of t.places) {
        const d = Math.hypot(p.lon - lng, p.lat - lat);
        if (onScreen(p) && t.index.visitsByLocation[p.locations[0].id] && d < bd) [bd, best] = [d, p.id];
      }
      return best;
    });
    assert.ok(near, 'a stop is visible in the launch view');
    const before = await center(page);
    await page.evaluate(id => window.__tpbus.selectPlace(id), near);
    const d = metres(await revealMap(page), before);
    console.log(`on-screen stop: revealed map is ${Math.round(d)} m from the user's view`);
    assert.ok(d < 50, `on-screen stop: the user's map view moved ${Math.round(d)} m`);
    await page.close();
  }

  assert.deepEqual(errors, []);
  console.log('issue139 stop reveal flow passed');
} finally {
  await browser.close();
}
