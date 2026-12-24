// Issue #11: the UI discloses the data scope (Taipei City and New Taipei City open data, not a jurisdiction boundary) where it
// matters: search results (a search with no match says so in one line, with no caveat), route detail, About, and nearby success,
// radius miss and distant index, in Traditional Chinese and English. Also checks that keyboard search still works and route detail
// does not fabricate stops.
// The wording itself is unit-tested in tests/scope.test.ts; this flow checks that each surface really shows it.
//   npm run dev -- --host 127.0.0.1 --port 5199 --strictPort
//   node e2e/source-scope.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { RESULTS_STATUS } from './stop-journey-lib.mjs';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});

// A fake device position: location requests wait until the flow places the device, then the one-shots and the watch answer
// from wherever it is, as a phone that moved would.
const fakeGeolocation = () => {
  const pending = [],
    watchers = new Map();
  let coords = null,
    nextId = 1;
  const position = () => ({ coords: { ...coords, accuracy: 20 }, timestamp: Date.now() });
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition(ok) {
        if (coords) setTimeout(() => ok(position()));
        else pending.push(ok);
      },
      watchPosition(ok) {
        watchers.set(nextId, ok);
        if (coords) setTimeout(() => ok(position()));
        return nextId++;
      },
      clearWatch(id) {
        watchers.delete(id);
      },
    },
  });
  window.__geo = {
    place(c) {
      coords = c;
      for (const ok of pending.splice(0)) ok(position());
      for (const ok of watchers.values()) ok(position());
    },
  };
};

async function journey(locale, lang) {
  const en = lang === 'en';
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale });
  const page = await context.newPage();
  const errors = []; // per journey: the two languages run side by side, and an error belongs to the one that raised it
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(fakeGeolocation);
  const scope = en ? /current sources?|New Taipei/i : /目前資料來源|新北市/;
  const source = en ? /Source: Taipei City and New Taipei City bus open data/ : /資料來源：臺北市、新北市公車開放資料/;
  // "not a geographic location or jurisdiction boundary" (About: "geographic clip").
  const boundary = en ? /not a geographic (?:location|clip) or jurisdiction boundary/ : /不是地理(?:位置|裁切)或行政區界線/;
  const notProof = en ? /does not prove|not that no service exists/ : /不代表/;
  const text = selector => page.locator(selector).innerText();

  try {
    await page.goto(url.href);
    await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
    assert.equal(await page.evaluate(() => window.__tpbus.lang), lang);
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map', 'first run is map-first');
    assert.equal(await page.locator('#top').isHidden(), false);

    // Search results: the actionable result comes first, then one short source label; the long caveat is only for no match.
    await page.locator('#q').focus();
    await page.locator('#q').fill(en ? 'Xinyi & Dunhua' : '信義敦化路口');
    await page.waitForFunction(() => !document.querySelector('#results').hidden && document.querySelector('#results .search-hit'));
    assert.equal(await page.locator('#results > li').first().locator('.search-hit').count(), 1, 'the first result is actionable');
    // A place result, when its data is in by now, adds its own map credit below the source label.
    const sourceLabel = '#results .scope-label:not(.place-credit)';
    assert.match(await text(sourceLabel), source);
    assert.equal(await page.locator('#results .scope-note').count(), 0);
    assert.ok(
      await page
        .locator(sourceLabel)
        .evaluate(el =>
          [...document.querySelectorAll('#results .search-hit, #results .place-loading')].every(
            r => r.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
        ),
      'the source label follows the results',
    );
    assert.match(await text('#searchstatus'), RESULTS_STATUS[en ? 'en' : 'zh']);
    await page.keyboard.press('ArrowDown');
    assert.match(await page.evaluate(() => document.activeElement?.className || ''), /search-hit/);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc && !window.__tpbus.ctl.isSettling());
    await page.locator('#closeplace').click();
    await page.waitForFunction(() => !window.__tpbus.place && !document.querySelector('#top').hidden);

    // Search with no match: one line naming the query and one hint, with no source caveat, and nothing invented.
    const q = 'zzzz-no-such-stop-or-route';
    const noMatch = en ? `No results for "${q}"` : `找不到「${q}」`;
    await page.locator('#q').focus();
    await page.locator('#q').fill(q);
    // The line for this query: until it is drawn, the last results are up, and their "Loading places…" is a `.none` line too.
    await page.waitForFunction(q => document.querySelector('#results .none')?.textContent.includes(q), q);
    assert.equal(await page.locator('#results .search-hit').count(), 0);
    assert.equal(await page.locator('#results .scope-label').count(), 0);
    assert.equal(await page.locator('#results > li').count(), 1, 'one line, no caveat paragraph');
    assert.equal(
      await text('#results .none'),
      `${noMatch}\n${en ? 'Try a route number or part of a stop name.' : '試試路線號碼或站名的一部分。'}`,
    );
    assert.doesNotMatch(await text('#results'), en ? /source/i : /來源/);
    assert.equal(await text('#searchstatus'), noMatch);
    await page.keyboard.press('Escape');

    // Route detail: the full sheet carries the source-sequence note, and only source occurrences are listed.
    const expected = await page.evaluate(() => window.__tpbus.index.sequences['tpe:R11411:0'].length);
    await page.evaluate(() => window.__tpbus.openRouteDetail('tpe:R11411'));
    await page.waitForFunction(() => window.__tpbus.route?.routeId === 'tpe:R11411' && !window.__tpbus.ctl.isSettling());
    await page.evaluate(() => window.__tpbus.ctl.settle(-1));
    await page.waitForFunction(() => {
      const note = document.querySelector('#route-sheet .rd-note.scope:not(.compact-scope)');
      return window.__tpbus.ctl.p < -0.995 && note?.getClientRects().length;
    });
    const routeScope = await text('#route-sheet .rd-note.scope:not(.compact-scope)');
    assert.match(routeScope, scope);
    assert.match(routeScope, en ? /sequences? may be incomplete/i : /站序可能不完整/);
    assert.equal(await page.locator('#route-sheet .rd-stop').count(), expected, 'route detail must not fabricate stops');
    await page.locator('#route-sheet .rd-stop:not([disabled])').first().focus();
    await page.keyboard.press('Tab');
    assert.ok(
      await page.evaluate(() => !!document.activeElement?.closest('#route-sheet, #routeback')),
      'keyboard focus stays on the route sheet controls',
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__tpbus.screen !== 'route');

    // About (behind the ⋯ menu): the full scope statement, with the explicit non-boundary wording and how New Taipei data arrives.
    await page.locator('#menubtn').focus();
    await page.keyboard.press('Enter');
    await page.locator('#aboutbtn').waitFor();
    await page.locator('#aboutbtn').focus();
    await page.keyboard.press('Enter');
    await page.locator('#about[open]').waitFor();
    const about = await text('#about .about-scope');
    assert.match(about, scope);
    assert.match(about, boundary);
    assert.match(about, en ? /relayed through this project's proxy/ : /經由本專案的轉送伺服器取得/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#about').open);

    // Nearby success: the map and a live announcement with the short source label; no card.
    await page.locator('#locate').click();
    await page.evaluate(() => window.__geo.place({ latitude: 25.033281131508218, longitude: 121.54820957149374 }));
    await page.waitForFunction(() => window.__tpbus.nearbyOrigin !== null, null, { timeout: 30000 });
    await page.waitForFunction(re => new RegExp(re).test(document.querySelector('#a11ystatus')?.textContent ?? ''), source.source, {
      timeout: 30000,
    });
    assert.equal(await page.locator('#maphint').isHidden(), true, 'success needs no card');
    assert.equal(await page.locator('#nearby').count(), 0, 'no nearby modal exists');
    assert.ok((await page.locator('.you-dot').count()) >= 1, 'the you-dot is shown');
    const announced = await text('#a11ystatus');
    assert.match(announced, en ? /nearby boarding sides; nearest/ : /附近 \d+ 個站位，最近/);
    assert.doesNotMatch(announced, notProof, 'success carries only the short source label, not the empty-state caveat');

    // A radius miss and a distant index: one short announcement about the source, not "nothing nearby", and no toast.
    const probes = [
      {
        at: { latitude: 24.92, longitude: 121.52 },
        says: en ? /No boarding sides from the current source within/ : /內沒有目前資料來源收錄的站位/,
      },
      {
        at: { latitude: 22.99, longitude: 120.2 },
        says: en ? /far from the boarding sides in the current source/ : /離目前資料來源收錄的站位很遠/,
      },
    ];
    for (const probe of probes) {
      await page.evaluate(at => window.__geo.place(at), probe.at); // the person has moved
      // ◎ on a centred map switches 2D/3D; a pan hands the map back, and then ◎ looks for nearby stops again.
      await page.mouse.move(200, 300);
      await page.mouse.down();
      await page.mouse.move(260, 340, { steps: 8 });
      await page.mouse.up();
      await page.locator('#locate:not(.centered)').waitFor();
      await page.locator('#locate').click();
      // The announcement is this probe's own message, not the previous one's; no toast or card spells out a long caveat (the sheet says it).
      await page.waitForFunction(re => new RegExp(re).test(document.getElementById('a11ystatus').textContent), probe.says.source, {
        timeout: 30000,
      });
      const announcement = await text('#a11ystatus');
      assert.match(announcement, scope);
      assert.doesNotMatch(announcement, notProof);
      assert.equal(await page.locator('#toast').isHidden(), true, 'a miss needs no toast');
      assert.equal(await page.locator('#maphint').isHidden(), true);
    }

    assert.deepEqual(errors, [], `page errors (${lang})`);
    console.log(`#11 source scope disclosed in search, route, About and nearby (${lang})`);
  } finally {
    await context.close();
  }
}

try {
  // The two languages are independent browser contexts, so they run side by side.
  await Promise.all([journey('zh-TW', 'zh-Hant'), journey('en-US', 'en')]);
} finally {
  await browser.close();
}
