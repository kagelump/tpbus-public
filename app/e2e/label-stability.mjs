// Issue #107: the stop view's direction labels (".tagwrap" pills) must not jump between frames. Uses real MapLibre projection
// over the fixture's stops and lanes (basemap tiles are blocked so the run does not depend on them).
// - Idle: 25 s of unchanged-scene refreshes (GPS jitter, cloned lanes, reordered headings, bus relabels, same-camera jumps)
//   run the label solver zero times and leave every label where it was.
// - A real conflict (the you-dot on a pill) moves that pill; a pan and zoom re-solves with the right reasons.
// - Every label stays on screen, above the sheet, tappable, clear of the others, with its leader matching its offset:
//   portrait, after a side change in English, iPhone landscape and a landscape detent round trip.
// The solver itself is unit-tested in tests/labelplace.test.ts.
// Renderer-neutral: the map is read through window.__tpbus.view (ui/view-hook.ts), not AppMap; the labels through the page's own
// label overlay (`view.stopLabels()`, backends/gl-js/labels.ts), which places them over a GL JS map.
//   npm run dev -- --host 127.0.0.1 --port 5180 --strictPort
//   node e2e/label-stability.mjs http://127.0.0.1:5180
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5180/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
await page.route('https://tiles.openfreemap.org/**', route => route.abort());
await page.addInitScript(() => {
  // The debug field makes the label solver log each layout it runs; count them.
  localStorage.setItem('tpbus.debugField', '1');
  window.labelLayouts = [];
  const debug = console.debug.bind(console);
  console.debug = (title, data, ...rest) => {
    if (title === '[tpbus] stop label layout') window.labelLayouts.push(data);
    debug(title, data, ...rest);
  };
});
// Long enough to include at least one real 15 s bus-feed poll and an arrivals refresh, which must not move labels either.
const IDLE_MS = 25_000;
const waitForLabels = () =>
  page.waitForFunction(
    () => {
      const t = window.__tpbus;
      return t.ctl.p === 0 && t.view?.camera().pitch >= 50 && document.querySelectorAll('.tagwrap:not(.pending):not([inert])').length === 3;
    },
    null,
    { timeout: 30_000 },
  );
const layoutCount = () => page.evaluate(() => window.labelLayouts.length);
const waitForLayout = count => page.waitForFunction(count => window.labelLayouts.length > count, count);
const waitForSettledLayout = () =>
  page.waitForFunction(() => {
    const v = window.__tpbus.view,
      labels = v.stopLabels();
    return !v.moving() && labels.timer === undefined && labels.lastInput?.cameraKey === JSON.stringify(labels.cameraGeometry());
  });
async function checkPositions(stage) {
  const state = await page.evaluate(() => {
    const wraps = [...document.querySelectorAll('.tagwrap:not(.pending):not([inert])')];
    const boxes = wraps.map(w => w.querySelector('button').getBoundingClientRect());
    return {
      width: innerWidth,
      sheetTop: document.querySelector('#sheet').getBoundingClientRect().top,
      boxes: boxes.map(r => r.toJSON()),
      leads: wraps.map(w => parseFloat(w.querySelector('.lead').style.width)),
      offsets: window.__tpbus.view.stopLabels().items.map(item => {
        const { x, y } = item.marker.getOffset();
        return [x, y];
      }),
      tappable: boxes.map((r, i) => wraps[i].contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2))),
    };
  });
  const detail = `${stage}\n${JSON.stringify(state)}`;
  assert.equal(state.boxes.length, 3, detail);
  assert.ok(state.tappable.every(Boolean), detail);
  for (let i = 0; i < state.boxes.length; i++) {
    const a = state.boxes[i];
    assert.ok(a.left >= 0 && a.right <= state.width && a.top >= 0 && a.bottom <= state.sheetTop, detail);
    assert.ok(Math.abs(state.leads[i] - Math.hypot(...state.offsets[i])) < 0.01, detail);
    for (const b of state.boxes.slice(i + 1))
      assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, detail);
  }
  return state.offsets;
}

try {
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.places?.length && !document.getElementById('loading'), null, { timeout: 60_000 });
  await page.evaluate(() => window.__tpbus.selectPlace('place:tpe:L1000393', 'tpe:L1000398'));
  await waitForLabels();
  // The fixture's three boarding sides at 民權大龍街口, by destination.
  const titles = ['往東 民權中山路口', '往西 民權大龍街口', '往西 大龍街口'];
  assert.deepEqual(await page.locator('.tagwrap .tag').allTextContents(), titles);
  assert.equal(await page.locator('.tagwrap .tag.sel').textContent(), titles[0]);
  let before = await layoutCount();
  await page.evaluate(() => {
    const v = window.__tpbus.view;
    const gps = v.unproject([18, document.getElementById('map').getBoundingClientRect().height * 0.84]);
    v.setYou(gps);
    window.labelTestGps = gps;
  });
  await waitForLayout(before);
  const first = await checkPositions('portrait');
  const idle = await page.evaluate(async idleMs => {
    const v = window.__tpbus.view,
      labels = v.stopLabels();
    const camera = v.camera();
    const gps = v.project(window.labelTestGps);
    const original = labels.place.bind(labels),
      count = window.labelLayouts.length;
    let callbacks = 0,
      frames = 0,
      tick = 0;
    const render = () => frames++;
    v.gl?.on('render', render);
    labels.place = () => {
      callbacks++;
      original();
    };
    const timer = setInterval(() => {
      const dx = [-5, 2, -2, 5, 0][tick++ % 5];
      v.setYou(v.unproject([gps.x + dx, gps.y]));
      labels.setLanes(structuredClone(labels.lanes));
      labels.setHeadings(new Map([...labels.heads].reverse()));
      v.refreshFleetLabels();
      v.jumpTo(camera);
      v.gl?.triggerRepaint();
    }, 250);
    await new Promise(resolve => setTimeout(resolve, idleMs));
    clearInterval(timer);
    await new Promise(resolve => setTimeout(resolve, 250));
    labels.place = original;
    v.gl?.off('render', render);
    return { callbacks, layouts: window.labelLayouts.length - count, frames: v.gl ? frames : null, tick };
  }, IDLE_MS);
  // GL JS: the map really drew frames meanwhile
  assert.ok((idle.frames === null || idle.frames > 0) && idle.tick > 10, JSON.stringify(idle));
  assert.equal(idle.layouts, 0, JSON.stringify(idle));
  assert.equal(idle.callbacks, 0, JSON.stringify(idle));
  assert.deepEqual(await checkPositions('idle'), first);
  before = await layoutCount();
  await page.evaluate(() => {
    const v = window.__tpbus.view;
    v.setYou(window.labelTestGps);
    v.stopLabels().schedule(0);
  });
  await waitForSettledLayout();
  assert.equal(await layoutCount(), before, 'an unchanged scene must skip the solver');

  // A real conflict: the you-dot jitters on top of a pill, which must move off it.
  before = await layoutCount();
  await page.evaluate(() => {
    const v = window.__tpbus.view;
    const pill = v.stopLabels().items[1].marker;
    const pin = v.project(pill.getLngLat().toArray()),
      offset = pill.getOffset();
    const x = pin.x + offset.x,
      y = pin.y + offset.y;
    let shift = -2;
    const update = () => {
      shift = -shift;
      v.setYou(v.unproject([x + shift, y]));
    };
    update();
    window.labelConflictTimer = setInterval(update, 25);
  });
  try {
    await page.waitForFunction(count => window.labelLayouts.length > count, before, { timeout: 2000 });
  } finally {
    await page.evaluate(() => clearInterval(window.labelConflictTimer));
  }
  assert.notDeepEqual((await checkPositions('real GPS conflict'))[1], first[1]);

  before = await layoutCount();
  await page.evaluate(() => {
    const v = window.__tpbus.view;
    v.setYou(null);
    const camera = v.camera(),
      center = v.project(camera.center);
    v.easeTo({ center: v.unproject([center.x + 15, center.y]), zoom: camera.zoom + 0.08 }, 300);
  });
  await waitForLayout(before);
  const panReasons = await page.evaluate(() => window.labelLayouts.at(-1).reasons);
  assert.ok(panReasons.includes('gps') && panReasons.includes('moveend'), JSON.stringify(panReasons));
  await checkPositions('portrait pan and zoom');

  await page.locator('.tagwrap .tag').nth(1).click();
  await page.waitForFunction(() => window.__tpbus.selLoc === 'tpe:L1000393');
  await page.evaluate(() => window.__tpbus.setLanguage('en'));
  await waitForLabels();
  await waitForSettledLayout();
  await checkPositions('side selection and English text');

  before = await layoutCount();
  await page.setViewportSize({ width: 852, height: 393 });
  await waitForLayout(before);
  await waitForSettledLayout();
  await checkPositions('iPhone landscape');
  await page.evaluate(() => window.__tpbus.ctl.settle(1));
  // MapAdapter (gl-legacy) fades the pills out with the stop view's stylisation, inert; a renderer keeps the map's own look (the
  // stylisation is dropped, step 3.6d), so its pills stay as they are.
  await page.waitForFunction(
    () =>
      window.__tpbus.ctl.p === 1 &&
      (window.__tpbus.view.backend !== 'gl-legacy' || document.querySelectorAll('.tagwrap[inert]').length === 3),
  );
  await page.evaluate(() => window.__tpbus.ctl.settle(0));
  await waitForLabels();
  await waitForSettledLayout();
  await checkPositions('landscape detent round-trip');

  assert.deepEqual(errors, []);
  console.log(`#107 stop labels stayed fixed through ${idle.tick} refreshes and passed portrait and landscape layout checks`);
} finally {
  await browser.close();
}
