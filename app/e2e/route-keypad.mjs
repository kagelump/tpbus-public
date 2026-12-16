// Bus route keypad on the fixture, touch screen: search opens a full-screen panel over the map and the keypad replaces the system
// keyboard (focus stays in the box, the caret is drawn); digits, a suffix key and an atomic ⌫; the 幹線 picker fills the query and its
// result opens route mode; Escape closes the picker, then leaves search; Back puts the keypad away to its bar first, and the bar brings it
// back; ✕ empties the box and ‹ leaves search; 一般鍵盤 and back keep the query; ⌄ and a tap on the box; walking times with a location; the
// ⋯ side setting mirrors the keys and survives a reload; empty-query trunk keys are nearby only with a location; on its side (landscape)
// the keys stand in a column beside the results, on the digits' side.
//   node e2e/route-keypad.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
fs.mkdirSync('e2e/out', { recursive: true });
const YOU = { latitude: 25.03328, longitude: 121.54821, accuracy: 20 }; // 信義敦化
const touch = { viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'zh-TW' };

async function open(ctx) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  await page.waitForFunction(() => Object.keys(window.__tpbus.index?.routes ?? {}).length > 0, null, { timeout: 30000 });
  return { page, errors };
}
const state = page =>
  page.evaluate(() => ({
    active: document.activeElement?.id ?? '',
    inputmode: document.getElementById('q').getAttribute('inputmode'),
    q: document.getElementById('q').value,
    up: document.getElementById('routekeys').classList.contains('is-up'),
    docked: document.getElementById('routekeys').classList.contains('is-docked'),
    full: document.body.classList.contains('search-full'),
    clearShown: getComputedStyle(document.getElementById('q-clear')).display !== 'none',
    caret: !document.getElementById('q-caret').hidden,
    walks: [...document.querySelectorAll('#results .search-walk')].length,
    panel: document.querySelector('#routekeys .rk-body')?.getAttribute('data-panel') ?? null,
    slots: [...document.querySelectorAll('#routekeys .rk-slot')].map(b => ({ text: b.textContent, near: !!b.querySelector('.rk-near') })),
    hits: [...document.querySelectorAll('#results .search-hit')].map(
      b => b.querySelector('.search-hit-text')?.firstChild?.textContent ?? '',
    ),
    resultsOpen: !document.getElementById('results').hidden,
    screen: window.__tpbus.screen,
    firstBlock: document.querySelector('#routekeys .rk-main > div')?.className ?? null,
  }));
const tapKey = (page, k, v) =>
  page.tap(v === undefined ? `#routekeys button[data-k="${k}"]` : `#routekeys button[data-k="${k}"][data-v="${v}"]`);

try {
  // ---- With a location near 信義敦化.
  const ctx = await browser.newContext({ ...touch, geolocation: YOU, permissions: ['geolocation'] });
  const { page, errors } = await open(ctx);
  await page.waitForFunction(() => window.__tpbus.homeState?.origin?.source === 'you', null, { timeout: 30000 });

  await page.tap('#q');
  await page.waitForTimeout(200);
  let s = await state(page);
  assert.equal(s.up, true, 'the keypad comes up with the search box');
  assert.equal(s.full, true, 'search is a full-screen panel over the map');
  assert.equal(s.inputmode, 'none', 'the system keyboard stays down');
  assert.equal(s.active, 'q');
  assert.equal(s.caret, true, 'the caret is drawn in keypad mode');
  assert.equal(s.clearShown, false, 'no ✕ in an empty box: ⋯ stays');
  assert.ok(s.slots.length === 3, 'three adaptive slots');
  assert.ok(
    s.slots.some(x => x.text && x.near),
    `a nearby trunk key for an empty query: ${JSON.stringify(s.slots)}`,
  );
  await page.screenshot({ path: 'e2e/out/route-keypad-1-empty-right.png' });

  for (const d of '605') await tapKey(page, 'd', d);
  s = await state(page);
  assert.equal(s.q, '605');
  assert.equal(s.active, 'q', 'focus never leaves the box');
  assert.deepEqual(s.hits.slice(0, 2), ['605', '605新台五'], 'the exact route first, then its variant');
  assert.equal(s.screen, 'search');
  assert.equal(s.clearShown, true, '✕ takes the place of ⋯ once there is text');
  const suffix = s.slots.find(x => x.text === '新台五');
  assert.ok(suffix, `a suffix key from the real variant: ${JSON.stringify(s.slots)}`);
  await page.screenshot({ path: 'e2e/out/route-keypad-2-605.png' });
  await tapKey(page, 's', '新台五');
  assert.equal((await state(page)).q, '605新台五');
  await tapKey(page, 'bs');
  assert.equal((await state(page)).q, '605', '⌫ takes the suffix as a whole');
  await tapKey(page, 'h', '紅');
  assert.equal((await state(page)).q, '紅605', 'a prefix goes in front of the number');
  for (let i = 0; i < 4; i++) await tapKey(page, 'bs');
  assert.equal((await state(page)).q, '', '⌫ takes the head as a whole once the digits are gone');

  // 幹線 picker -> query -> result -> route mode.
  await tapKey(page, 'trunks');
  s = await state(page);
  assert.equal(s.panel, 'trunks');
  await page.screenshot({ path: 'e2e/out/route-keypad-3-trunks.png' });
  // Escape closes the picker first.
  await page.keyboard.press('Escape');
  s = await state(page);
  assert.equal(s.panel, 'keys', 'Escape closes the picker first');
  assert.equal(s.up, true);
  await tapKey(page, 'trunks');
  const dunhua = page.locator('#routekeys button[data-k="t"]', { hasText: '敦化' });
  await dunhua.tap();
  s = await state(page);
  assert.equal(s.q, '敦化幹線', 'a trunk key types the whole name');
  assert.equal(s.panel, 'keys');
  assert.equal(s.hits[0], '敦化幹線');
  // Browser/system Back puts the keypad away to its bar before anything else; the bar brings it back.
  await page.goBack();
  await page.waitForTimeout(200);
  s = await state(page);
  assert.equal(s.up, false, 'Back puts the keypad away first');
  assert.equal(s.docked, true, 'its bar stays at the bottom while search is in use');
  assert.equal(s.resultsOpen, true, 'the results stay');
  await tapKey(page, 'show');
  s = await state(page);
  assert.equal(s.up, true, 'the bar brings it back');
  assert.equal(s.active, 'q');
  await tapKey(page, 'hide');
  await page.tap('#q');
  assert.equal((await state(page)).up, true, 'so does a tap on the box');
  // Walking times from the session's location (an estimate, said so under the list).
  assert.ok(s.walks > 0, 'a walking time on a nearby result');
  assert.match(await page.textContent('#results .scope-label'), /步行時間依直線距離估算/);
  // Escape leaves search: the query goes and the map comes back.
  await page.keyboard.press('Escape');
  s = await state(page);
  assert.equal(s.resultsOpen, false, 'Escape leaves search');
  assert.equal(s.full, false, 'the map comes back');
  assert.equal(s.q, '');
  assert.equal(s.up, false);
  assert.equal(s.screen, 'map');

  // ✕ empties the box and keeps typing; ‹ leaves search.
  await page.tap('#q');
  for (const d of '605') await tapKey(page, 'd', d);
  await page.tap('#q-clear');
  s = await state(page);
  assert.equal(s.q, '', '✕ empties the box');
  assert.equal(s.active, 'q', 'focus stays in the box');
  assert.equal(s.up, true);
  assert.equal(s.full, true, 'still searching');
  assert.equal(s.clearShown, false, '⋯ is back');
  await page.tap('#q-back');
  s = await state(page);
  assert.equal(s.full, false, '‹ leaves search');
  assert.notEqual(s.active, 'q');
  assert.equal(s.screen, 'map');

  await page.tap('#q');
  await tapKey(page, 'trunks');
  await page.locator('#routekeys button[data-k="t"]', { hasText: '敦化' }).tap();

  // 一般鍵盤 and back keep the query.
  await tapKey(page, 'os');
  s = await state(page);
  assert.equal(s.up, false);
  assert.equal(s.inputmode, null, 'the system keyboard is allowed again');
  assert.equal(s.q, '敦化幹線');
  assert.equal(s.active, 'q');
  await page.tap('#q-keys');
  s = await state(page);
  assert.equal(s.up, true);
  assert.equal(s.inputmode, 'none');
  assert.equal(s.resultsOpen, true, 'switching back refocuses the box, which shows the results again');
  await tapKey(page, 'hide');
  assert.equal((await state(page)).up, false, '⌄ puts it away');
  await page.tap('#q');

  await page.locator('#results .search-hit').first().tap();
  await page.waitForFunction(() => window.__tpbus.screen === 'route', null, { timeout: 10000 });
  s = await state(page);
  assert.equal(s.up, false, 'choosing a result puts the keypad away');
  assert.equal(s.full, false, 'and the full-screen panel');
  assert.equal(s.docked, false);
  assert.deepEqual(errors, []);
  await ctx.close();

  // ---- Side setting (⋯ → Settings), persisted; no location: empty-query keys are never called nearby.
  const ctx2 = await browser.newContext(touch);
  let o = await open(ctx2);
  await o.page.tap('#menubtn');
  await o.page.tap('#settingsbtn');
  await o.page.locator('#settings[open]').waitFor();
  await o.page.tap('#keysidechoice label:has(input[value="left"])');
  assert.equal(await o.page.locator('#keysidechoice input[value="left"]').isChecked(), true);
  await o.page.tap('#settingsclose');
  await o.page.waitForFunction(() => !document.getElementById('settings').open);
  await o.page.tap('#q');
  s = await state(o.page);
  assert.equal(s.up, true);
  assert.match(s.firstBlock, /rk-pad/, 'digits first (left) after the setting');
  assert.ok(
    s.slots.every(x => !x.near),
    'no location: nothing is marked nearby',
  );
  for (const d of '605') await tapKey(o.page, 'd', d);
  await o.page.screenshot({ path: 'e2e/out/route-keypad-4-605-left.png' });
  await o.page.close();
  o = await open(ctx2); // relaunch: same storage
  await o.page.tap('#q');
  assert.match((await state(o.page)).firstBlock, /rk-pad/, 'the side survives a relaunch');
  // Turned on its side with the digits on the left: the column moves to the left edge and the panel takes the rest.
  await o.page.setViewportSize({ width: 844, height: 390 });
  await o.page.waitForFunction(() => document.getElementById('routekeys').getBoundingClientRect().left < 1, null, { timeout: 5000 });
  for (const d of '285') await tapKey(o.page, 'd', d);
  const leftBoxes = await o.page.evaluate(() => {
    const r = id => document.getElementById(id).getBoundingClientRect();
    return { keys: r('routekeys').toJSON(), top: r('top').toJSON(), results: r('results').toJSON() };
  });
  assert.ok(leftBoxes.top.left >= leftBoxes.keys.right - 1, `the panel starts where the left column ends: ${JSON.stringify(leftBoxes)}`);
  assert.ok(leftBoxes.results.left >= leftBoxes.keys.right - 1, 'the results stay clear of the keys');
  assert.equal((await state(o.page)).hits[0], '敦化幹線', 'the former number finds the trunk');
  await o.page.screenshot({ path: 'e2e/out/route-keypad-6-landscape-left.png' });
  assert.deepEqual(o.errors, []);
  await ctx2.close();

  // ---- A phone on its side (844×390, digits on the right): search covers the map, the keys stand in a full-height column on the right
  // and the results beside them, never under them; 285 (the number 敦化幹線 replaced) finds the trunk; the 幹線 picker fits the column;
  // put away, the bar sits at the foot of the column and the results take the whole width above it.
  const ctx4 = await browser.newContext({ ...touch, viewport: { width: 844, height: 390 } });
  o = await open(ctx4);
  await o.page.tap('#q');
  await o.page.waitForSelector('#routekeys.is-up.is-settled');
  for (const d of '285') await tapKey(o.page, 'd', d);
  s = await state(o.page);
  assert.equal(s.full, true, 'search is a full-screen panel on its side too');
  assert.equal(s.hits[0], '敦化幹線', 'the former number finds the trunk');
  const boxes = await o.page.evaluate(() => {
    const r = el => el.getBoundingClientRect().toJSON();
    const results = document.getElementById('results');
    const hit = results.querySelector('.search-hit');
    const b = hit.getBoundingClientRect();
    return {
      keys: r(document.getElementById('routekeys')),
      results: r(results),
      hitReachable: hit.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)),
      sub: hit.querySelector('small')?.textContent ?? '',
      vh: innerHeight,
      // The height the list may grow to: its max-height, within the screen. A route number lists only its routes (no stop is found
      // by a house number), so the list itself can be one row short.
      room: Math.min(parseFloat(getComputedStyle(results).maxHeight) || Infinity, innerHeight - results.getBoundingClientRect().top),
      clipped: results.scrollHeight > results.clientHeight + 1,
    };
  });
  assert.ok(boxes.keys.top < 1 && boxes.keys.bottom > boxes.vh - 1, `the keys stand full height: ${JSON.stringify(boxes.keys)}`);
  assert.ok(boxes.results.right <= boxes.keys.left + 1, `the results are beside the keys: ${JSON.stringify(boxes)}`);
  assert.ok(boxes.room > 120 && (boxes.results.height > 120 || !boxes.clipped), `with room to read them: ${JSON.stringify(boxes)}`);
  assert.ok(boxes.hitReachable, 'the first result can be tapped');
  assert.match(boxes.sub, /^原285/, 'and says which number it replaced');
  await o.page.screenshot({ path: 'e2e/out/route-keypad-5-landscape.png' });
  // A query with many results fills the list: it reads at a usable height beside the keys.
  await tapKey(o.page, 'bs');
  await tapKey(o.page, 'bs');
  await o.page.waitForFunction(() => document.getElementById('q').value === '2');
  const full = await o.page.evaluate(() => {
    const r = document.getElementById('results').getBoundingClientRect();
    return { results: r.toJSON(), keys: document.getElementById('routekeys').getBoundingClientRect().toJSON() };
  });
  assert.ok(full.results.height > 120, `a full list has room beside the keys: ${JSON.stringify(full)}`);
  assert.ok(full.results.right <= full.keys.left + 1, `and stays beside them: ${JSON.stringify(full)}`);
  await tapKey(o.page, 'trunks');
  const fit = await o.page.evaluate(() => {
    const k = document.getElementById('routekeys').getBoundingClientRect();
    return [...document.querySelectorAll('#routekeys button[data-k="t"]')].every(b => {
      const r = b.getBoundingClientRect();
      return r.left >= k.left - 1 && r.right <= k.right + 1 && r.height >= 44;
    });
  });
  assert.ok(fit, 'every 幹線 key fits the column at full size');
  await o.page.keyboard.press('Escape');
  await tapKey(o.page, 'hide');
  await o.page.waitForSelector('#routekeys.is-docked.is-settled');
  const docked = await o.page.evaluate(() => {
    const res = document.getElementById('results').getBoundingClientRect();
    const bar = document.querySelector('#routekeys .rk-dock').getBoundingClientRect();
    return { res: res.toJSON(), bar: bar.toJSON() };
  });
  assert.ok(docked.res.bottom <= docked.bar.top + 1, `put away, the results end above the bar: ${JSON.stringify(docked)}`);
  assert.deepEqual(o.errors, []);
  await ctx4.close();

  // ---- A mouse (no touch screen): the system keyboard by default, the keypad one tap away.
  const ctx3 = await browser.newContext({ viewport: { width: 1100, height: 760 }, locale: 'zh-TW' });
  o = await open(ctx3);
  await o.page.click('#q');
  s = await state(o.page);
  assert.equal(s.up, false, 'no keypad by default without a touch screen');
  assert.equal(s.inputmode, null);
  await o.page.click('#q-keys');
  for (const d of '605') await o.page.click(`#routekeys button[data-k="d"][data-v="${d}"]`);
  s = await state(o.page);
  assert.equal(s.q, '605');
  assert.equal(s.active, 'q', 'mouse clicks on keys keep focus in the box');
  assert.deepEqual(o.errors, []);
  await ctx3.close();
  console.log('route-keypad ok');
} finally {
  await browser.close();
}
