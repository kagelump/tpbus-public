// npm run dev -- --host 127.0.0.1 --port 5347 --strictPort
// CHROME=/usr/bin/google-chrome node e2e/direction-switch.mjs http://127.0.0.1:5347
// Renderer-neutral: the route overlay is read as the app asked for it, through window.__tpbus.view (ui/view-hook.ts), not AppMap.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5347/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const proceed = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 15000 });
const panel = '#route-sheet';
const routeId = 'tpe:R-issue47';
const live = '#a11ystatus';
const dir = page => page.locator(`${panel} .rd-dir`);
const stop = (page, occurrence) => page.locator(`${panel} .rd-stop[data-occurrence="${occurrence}"]`);
const notice = page => page.locator(`${panel} .rd-direction-notice`);
const state = page => page.evaluate(() => window.__tpbus.route);
const mapFeatures = page =>
  // GL JS: the drawn sources hold what the app asked for. MapAdapter draws it as it is asked; GlJsRenderer at its next commit, so the
  // check waits a moment for it. GlJsRenderer draws the casing in the wire's route order, not the app's (the renderer contract carries
  // no casing order): the same features, compared in one order
  page
    .waitForFunction(
      () => {
        const { gl, routeScene, backend } = window.__tpbus.view,
          scene = routeScene();
        // (nor which stretches may mix branches: GlJsRenderer's casing has no `branch`)
        const inOrder = list => (backend === 'gl-legacy' ? list : list.map(f => JSON.stringify({ ...f, branch: undefined })).sort());
        const drawn = name =>
          gl
            .getSource(name)
            .serialize()
            .data.features.map(f => f.properties);
        const stops = scene?.stops ?? [],
          lines = scene?.casing ?? [];
        // and whether the selected stop is a route stop or only the route focus's marker follows the wire (its hidden focus stops), so
        // the selected stop is left out of the comparison there
        const routeStops = list => (backend === 'gl-legacy' ? list : list.filter(f => !f.sel));
        const same =
          !gl ||
          JSON.stringify([routeStops(drawn('route-stops')), inOrder(drawn('route-casing'))]) ===
            JSON.stringify([routeStops(stops), inOrder(lines)]);
        return same && { stops, lines };
      },
      null,
      { timeout: 3000, polling: 50 },
    )
    .then(h => h.jsonValue())
    .catch(() => {
      throw new Error('the drawn route differs from the route the app asked for');
    });
const mark = (page, type) =>
  page.evaluate(type => {
    return window.route47[type].splice(0);
  }, type);
const waitSettled = (page, p) =>
  proceed(
    page,
    p => {
      const { ctl, view, route } = window.__tpbus;
      const detent = p < -0.5 ? 'full' : p > 0.5 ? 'peek' : 'half';
      // The drawer's final frame schedules its route-camera fit; don't use map coordinates until that fit ends.
      return ctl.p === p && route?.detent === detent && !ctl.isSettling() && !ctl.isCameraMoving() && !view.moving();
    },
    p,
  );

async function fixture(run, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 780 },
    locale: 'zh-TW',
    isMobile: true,
    hasTouch: true,
    ...options,
  });
  const errors = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(url.href);
    await page.waitForFunction(() => window.__tpbus?.view && !document.getElementById('loading'), null, { timeout: 60000 });
    await page.evaluate(() => {
      const t = window.__tpbus,
        observations = { live: [], fits: [] };
      const status = document.getElementById('a11ystatus');
      new MutationObserver(mutations => {
        for (const _ of mutations) if (status.textContent) observations.live.push(status.textContent);
      }).observe(status, { childList: true, characterData: true, subtree: true });
      const fit = t.routeMap.fitRouteFrame;
      t.routeMap.fitRouteFrame = (...args) => {
        const result = fit(...args);
        observations.fits.push({ mode: args[1], context: args[3].contextOccurrence, center: result.camera?.center });
        return result;
      };
      window.route47 = observations;
    });
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function synthetic(page, match) {
  return page.evaluate(
    ({ routeId, match }) => {
      const t = window.__tpbus,
        index = t.index;
      const place = t.places.find(x => x.name === '信義敦化路口' && x.locations.length > 1);
      const [original, counterpart] = place.locations;
      const add = (id, name, north) => {
        index.locations[id] = { ...original, id, name, nameEn: name, lat: original.lat + north / 111195 };
        return id;
      };
      const candidate = add('tp47:candidate', 'Candidate stop', 2);
      const a = add('tp47:a', 'Stop A', 900),
        b = add('tp47:b', 'Stop B', 1200),
        c = add('tp47:c', 'Stop C', 1500);
      index.routes[routeId] = {
        id: routeId,
        name: '47',
        departure: '原端',
        destination: '終端',
        departureEn: 'Origin',
        destinationEn: 'Terminus',
        operator: '',
      };
      const make = (direction, ids) =>
        ids.map((id, seq) => ({
          routeId,
          direction,
          seq,
          stopId: `tp47:${direction}:${seq}`,
          locationId: id,
          name: index.locations[id].name,
          nameEn: index.locations[id].nameEn,
        }));
      const outbound = (index.sequences[`${routeId}:0`] = make(0, [a, original.id, b, original.id, c]));
      const inbound = (index.sequences[`${routeId}:1`] = make(
        1,
        match === 'samePlace' ? [c, candidate, counterpart.id, a] : [c, b, match === 'none' ? a : candidate, a],
      ));
      const entry =
        match === 'stale'
          ? { contextLocationId: original.id, contextStopId: outbound[0].stopId }
          : { contextLocationId: original.id, contextStopId: outbound[3].stopId };
      t.openRouteDetail(routeId, 0, entry);
      if (match === 'same') {
        // Change the index without calling refreshOpenRoute first. A toggle must build current rows and geometry.
        inbound[2] = { ...inbound[2], locationId: original.id, name: '更新後的原站', nameEn: 'Updated original stop' };
      }
      return { original: original.id, counterpart: counterpart.id, candidate };
    },
    { routeId, match },
  );
}

async function fallbackCases() {
  for (const scenario of ['same', 'samePlace', 'nearby', 'none', 'stale']) {
    await fixture(async page => {
      const ids = await synthetic(page, scenario);
      await waitSettled(page, 0);
      const header = page.locator('#rd-title'),
        badge = page.locator(`${panel} .rd-badge`);
      assert.equal(await header.evaluate(el => getComputedStyle(el).color), 'rgb(20, 109, 80)');
      assert.equal(await badge.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(20, 109, 80)');
      if (scenario === 'stale') {
        assert.equal((await state(page)).selectedOccurrence, null);
        assert.equal(await page.locator(`${panel} .rd-li.ctx`).count(), 0);
        assert.ok((await mapFeatures(page)).lines.every(f => f.op === 1));
      } else {
        assert.equal((await state(page)).selectedOccurrence, 3);
      }
      const stack = await page.evaluate(() => window.__tpbus.navigation.stack);
      if (scenario === 'same') {
        // Use a real map drag to take the follow lock, then switch using the keyboard.
        await page.mouse.move(200, 200);
        await page.mouse.down();
        await page.mouse.move(275, 235, { steps: 12 });
        await page.mouse.up();
        await proceed(page, () => window.__tpbus.route.follow === 'user');
        // Keep the follow-reset assertion deterministic; #46 separately covers the active map gesture.
        await proceed(page, () => !window.__tpbus.view.gestureActive() && !window.__tpbus.view.moving());
      }
      await mark(page, 'live');
      await mark(page, 'fits');
      if (scenario === 'same') {
        await dir(page).focus();
        await page.keyboard.press('Enter');
      } else await dir(page).click();
      await proceed(page, () => window.__tpbus.route.direction === 1);
      await waitSettled(page, 0);
      assert.equal(await header.evaluate(el => getComputedStyle(el).color), 'rgb(47, 95, 158)');
      assert.equal(await badge.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(47, 95, 158)');
      // The selected stop moves to its counterpart; with none (or none selected) nothing is selected.
      const noMatch = scenario === 'none' || scenario === 'stale';
      assert.equal((await state(page)).selectedOccurrence, noMatch ? null : 2);
      assert.equal((await state(page)).selectedExpanded, false);
      assert.equal((await state(page)).follow, 'auto');
      assert.deepEqual(await page.evaluate(() => window.__tpbus.navigation.stack), stack);

      const { lines, stops } = await mapFeatures(page);
      assert.ok(lines.length > 0 && lines.every(f => f.dir === 1));
      const exact = scenario === 'same';
      assert.deepEqual(
        stops.filter(s => s.ctx).map(s => s.occ),
        exact ? [2] : [],
      );
      assert.deepEqual(
        lines.map(f => f.op),
        exact ? [0.45, 0.45, 1] : [1, 1, 1],
      );
      assert.equal(await page.locator(`${panel} .rd-li.ctx`).count(), exact ? 1 : 0);
      const fit = (await mark(page, 'fits')).at(-1);
      // A selected stop frames its next bus, or the whole route while none is known.
      assert.deepEqual([fit.mode, fit.context], ['whole', noMatch ? null : 2]);
      assert.deepEqual((await state(page)).camera.center, fit.center, 'switch did not install the new fit');

      if (exact) {
        assert.match(await stop(page, 2).textContent(), /更新後的原站/);
        assert.equal(stops[2].loc, ids.original);
        assert.equal(await dir(page).evaluate(el => el === document.activeElement), true);
      } else if (scenario === 'samePlace') {
        assert.equal(stops[2].loc, ids.counterpart);
      } else if (scenario === 'nearby') {
        assert.equal(stops[2].loc, ids.candidate);
      }
      assert.equal(await notice(page).count(), 0, 'the direction banner was removed');

      assert.equal(await page.locator(live).getAttribute('aria-live'), 'polite');
      const announcements = await mark(page, 'live');
      assert.equal(announcements.length, 1, 'one live update per explicit switch');
      assert.match(announcements[0], /^已切換為往 原端/);
      if (scenario === 'nearby') assert.match(announcements[0], /附近候選站/);
      if (scenario === 'samePlace') assert.match(announcements[0], /對側上車/);
      await page.evaluate(() => {
        window.__tpbus.refreshOpenRoute();
        window.__tpbus.refreshOpenRoute();
      });
      assert.deepEqual(await mark(page, 'live'), [], 'refresh did not re-announce the switch');

      if (scenario === 'nearby' || scenario === 'samePlace') {
        await page.evaluate(() => window.__tpbus.ctl.settle(1));
        await waitSettled(page, 1);
        assert.match(await page.locator(`${panel} .rd-pin-main span`).textContent(), /已選取/);
      }
      await dir(page).click();
      await proceed(page, () => window.__tpbus.route.direction === 0);
      const exactReturn = scenario === 'stale' ? [] : [3];
      // Your stop is selected again, so its one pill carries the selected style.
      const pills = await page
        .locator('.rt-pill')
        .evaluateAll(pills => pills.map(p => [Number(p.dataset.occurrence), p.classList.contains('sel')]));
      // GlJsRenderer's pill names its marker's own visit (the renderer contract carries no visit a pill opens: the host resolves a tap
      // on it), MapAdapter's the selected visit
      const legacy = (await page.evaluate(() => window.__tpbus.view.backend)) === 'gl-legacy';
      assert.deepEqual(
        legacy ? pills : pills.map(([, sel]) => sel),
        exactReturn.map(occurrence => (legacy ? [occurrence, true] : true)),
      );
      if (!legacy && exactReturn.length) console.log("not-run: the selected pill's visit (the renderer draws the marker's own)");
      // The shared marker keeps context styling at this location. Its tap identity is the first visit
      // because no visits to the location come after the restored context at occurrence 3.
      assert.deepEqual(
        (await mapFeatures(page)).stops.filter(s => s.ctx).map(s => [s.loc, s.occ]),
        scenario === 'stale' ? [] : [[ids.original, 1]],
      );
      // Reversing again returns to your own stop, also after a direction with no counterpart.
      assert.equal((await state(page)).selectedOccurrence, scenario === 'stale' ? null : 3);
      assert.equal(await notice(page).count(), 0);
    });
    console.log(`#47 ${scenario}: fit, context confidence, colour, one announcement and round trip passed`);
  }
}

async function unavailableArrival() {
  await fixture(async page => {
    await page.evaluate(() => {
      const t = window.__tpbus;
      t.selectPlace(t.places.find(p => p.name === '信義敦化路口').id);
    });
    const availableOnOpen = await proceed(page, () => {
      const t = window.__tpbus;
      const card = [...document.querySelectorAll('#card-content button.bus')].find(card => {
        const id = card.dataset.routeId,
          d = Number(card.dataset.direction);
        const detail = t.buildRouteDetail(id);
        return detail?.directions[d === 0 ? 1 : 0].available;
      });
      return card && { routeId: card.dataset.routeId, direction: Number(card.dataset.direction) };
    });
    const { routeId, direction } = await availableOnOpen.jsonValue();
    await page.evaluate(
      ({ routeId, direction }) => {
        window.__tpbus.index.sequences[`${routeId}:${direction}`] = [];
      },
      { routeId, direction },
    );
    // Reacquire by stable identity after the data mutation; cards may rerender while an ETA request settles.
    await page.locator(`#card-content button.bus[data-route-id="${routeId}"][data-direction="${direction}"]`).first().click();
    await proceed(page, () => window.__tpbus.screen === 'route');
    await waitSettled(page, 0);
    assert.equal((await state(page)).direction, direction, 'arrival silently changed the requested direction');
    assert.equal((await mapFeatures(page)).stops.length, 0);
    assert.match(await page.locator(`${panel} .rd-empty`).textContent(), /此方向沒有站序資料/);
    await page.evaluate(() => window.__tpbus.ctl.settle(1));
    await waitSettled(page, 1);
    const fallback = page.locator(`${panel} .rd-dir-alternative`);
    assert.match(await fallback.textContent(), /^看往 /);
    await fallback.click();
    const other = direction === 0 ? 1 : 0;
    await proceed(page, d => window.__tpbus.route.direction === d, other);
    assert.equal(await dir(page).isDisabled(), true);
    assert.equal(await dir(page).getAttribute('aria-disabled'), 'true');
    assert.equal(await fallback.count(), 0);
    assert.ok((await mapFeatures(page)).stops.length > 0);
    await page.locator('#routeback').click();
    await proceed(page, () => window.__tpbus.screen === 'stop');
  });
  console.log('#47 unavailable arrival: explicit alternative, disabled toggle and Back passed');
}

async function readableDestination() {
  await fixture(
    async page => {
      const androidBack = () => page.evaluate(() => !dispatchEvent(new Event('tpbus:android-back', { cancelable: true })));
      async function checkTitle(expected, peek = false) {
        const layout = await proceed(
          page,
          expected => {
            const el = document.getElementById('rd-title');
            if (el?.textContent !== expected) return null;
            const range = document.createRange();
            range.selectNodeContents(el);
            const lines = [...range.getClientRects()];
            if (!lines.length) return null;
            const box = el.getBoundingClientRect();
            const panel = el.closest('.rd-panel');
            const bottom = panel.getBoundingClientRect().bottom;
            const truth = panel.querySelector('.rd-truth').getBoundingClientRect();
            // A line's rect is its glyphs' box, which can reach past a tight line-height (the Apple system font at 18px is 25px tall in a
            // 21.6px line): below its box that is cut only by the title or a container up to the panel that clips its overflow, and by
            // the panel's edge always.
            let floor = bottom;
            for (let n = el; n && n !== panel; n = n.parentElement)
              if (getComputedStyle(n).overflowY !== 'visible') floor = Math.min(floor, n.getBoundingClientRect().bottom);
            return {
              clipped: lines.some(line => line.right > box.right + 1 || line.left < box.left - 1 || line.bottom > floor + 1),
              peekFits: truth.height > 0 && truth.bottom <= bottom,
            };
          },
          expected,
        );
        const { clipped, peekFits } = await layout.jsonValue();
        assert.equal(clipped, false, `The route destination is clipped: ${expected}`);
        if (peek) assert.ok(peekFits, 'The wrapped destination must leave room for the peek content');
      }

      assert.equal(await androidBack(), false, 'the free map leaves Back to Android');
      await page.locator('#q').fill('信義敦化');
      await page.locator('#results .search-hit').first().tap();
      await page.getByRole('button', { name: /^(\w+bound )?to Daan Junior High School, .*side 2 of 4$/i }).tap();
      const boardingSide = await page.evaluate(() => window.__tpbus.selLoc);
      await page.getByRole('button', { name: /^Open route details for 688 to Zhonghe Chenggong Rd\./ }).tap();
      await waitSettled(page, 0);
      await checkTitle('to Zhonghe Chenggong Rd.');

      await page.setViewportSize({ width: 320, height: 640 });
      await page.locator('#handle').press('End');
      await waitSettled(page, 1);
      await checkTitle('to Zhonghe Chenggong Rd.', true);

      await dir(page).tap();
      await checkTitle('to Jianguo N. Rd.', true);
      await page.locator('#menubtn').tap();
      await page.locator('#menu').waitFor({ state: 'visible' });
      assert.equal(await androidBack(), true, 'Back dismisses the menu first');
      await page.locator('#menu').waitFor({ state: 'hidden' });
      assert.equal((await state(page)).direction, 1);
      assert.equal(await androidBack(), true, 'the next Back returns to the original boarding side');
      await proceed(page, id => window.__tpbus.screen === 'stop' && window.__tpbus.selLoc === id, boardingSide);
    },
    { locale: 'en-US' },
  );
  console.log('Route 688: destination fits at half and peek; direction switch and Back preserve the boarding flow');
}

try {
  await readableDestination();
  await fallbackCases();
  await unavailableArrival();
} finally {
  await browser.close();
}
