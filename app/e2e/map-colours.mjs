// #386 (gate for #333 step 4): ⋯ → Map colours. Opens the dialog, shows the saved choice for the map and for the stop view, picks a
// preset for each, and checks the choice was applied (the radios, the saved setting, the dialog staying open for a live preview) and
// saved (reopening, reload), in both languages, with a stop open and closed under the new colours. The paint itself is the map's: tiles
// are blank in this sandbox, so this flow asserts the app's state and DOM, which is what step 4 of #333 moves.
//   node e2e/map-colours.mjs http://127.0.0.1:5199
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
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const boot = async () => {
    await page.goto(url.href);
    await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  };
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('tpbus.settings.v1') ?? '{}'));
  const picked = group => page.evaluate(g => document.querySelector(`#themes input[name="${g}"]:checked`)?.value ?? null, group);
  // The themes the map was handed, through the renderer-neutral hook (#391). Everything else here is the app's own state and DOM.
  const applied = () => page.evaluate(() => window.__tpbus.view.mapThemes());
  const expectApplied = async (map, stop, why) => assert.deepEqual(await applied(), { map, stop }, `applied themes: ${why}`);
  const openDialog = async () => {
    await page.locator('#menubtn').click();
    await page.locator('#themebtn').click();
    await page.locator('#themes[open]').waitFor();
  };
  const closeDialog = async () => {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('themes').open);
  };
  await boot();

  // Opens on the defaults, titled and focused, with the three presets in each group.
  await openDialog();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'themestitle');
  assert.match(await page.locator('#themestitle').innerText(), /Map colours/);
  assert.match(await page.locator('#themesnote').innerText(), /map and for stop details separately/);
  assert.match(await page.locator('#maptheme legend').innerText(), /Map and routes/);
  assert.match(await page.locator('#stoptheme legend').innerText(), /Stop details/);
  for (const g of ['maptheme', 'stoptheme']) assert.equal(await page.locator(`#themes input[name="${g}"]`).count(), 3);
  assert.deepEqual([await picked('maptheme'), await picked('stoptheme')], ['sage', 'sage']);
  await expectApplied('sage', 'sage', 'defaults');
  assert.equal((await saved()).mapTheme, undefined, 'nothing is saved until a choice is made');

  // A preset for the map: applied at once (the dialog stays up for the preview) and saved; the stop group is untouched.
  await page.locator('#themes label.theme-opt', { hasText: 'Grey' }).first().click();
  assert.equal(await picked('maptheme'), 'grey');
  assert.equal(await picked('stoptheme'), 'sage');
  assert.equal(await page.locator('#themes[open]').count(), 1, 'the dialog stays open while previewing');
  let s = await saved();
  assert.deepEqual([s.mapTheme, s.stopTheme], ['grey', 'sage']);
  await expectApplied('grey', 'sage', 'map preset applied at once');
  // A preset for the stop view (second group's own Classic).
  await page.locator('#stoptheme label.theme-opt', { hasText: 'Classic' }).click();
  assert.equal(await picked('stoptheme'), 'classic');
  assert.equal(await picked('maptheme'), 'grey', 'the map group keeps its own choice');
  s = await saved();
  assert.deepEqual([s.mapTheme, s.stopTheme], ['grey', 'classic']);
  await expectApplied('grey', 'classic', 'stop preset applied at once');
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
  await closeDialog();
  await page.waitForFunction(() => document.activeElement?.id === 'menubtn', null, { timeout: 5000 }); // focus returns to ⋯

  // Reopening shows the choice; a stop opens and closes under the new colours without error.
  await openDialog();
  assert.deepEqual([await picked('maptheme'), await picked('stoptheme')], ['grey', 'classic']);
  await expectApplied('grey', 'classic', 'after reopening');
  await closeDialog();
  await page.evaluate(() => window.__tpbus.selectPlace(window.__tpbus.places.find(p => p.name === '信義敦化路口').id));
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc && !window.__tpbus.ctl.isSettling());
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'stop');
  await page.locator('#closeplace').click();
  await page.waitForFunction(() => !window.__tpbus.place);
  await expectApplied('grey', 'classic', 'after a stop opened and closed');

  // Saved across a reload, and the dialog speaks the current language with the same choice checked.
  await boot();
  assert.deepEqual(await page.evaluate(() => [window.__tpbus.lang]), ['en']);
  await expectApplied('grey', 'classic', 'the saved choice is applied at boot');
  await openDialog();
  assert.deepEqual([await picked('maptheme'), await picked('stoptheme')], ['grey', 'classic'], 'the choices survive a reload');
  await closeDialog();
  await page.evaluate(() => window.__tpbus.setLanguage('zh-Hant'));
  await openDialog();
  assert.match(await page.locator('#themestitle').innerText(), /地圖配色/);
  assert.match(await page.locator('#maptheme legend').innerText(), /地圖與路線/);
  assert.match(await page.locator('#stoptheme legend').innerText(), /站牌詳細/);
  assert.match(await page.locator('#maptheme label.theme-opt').nth(2).innerText(), /灰階/);
  assert.deepEqual([await picked('maptheme'), await picked('stoptheme')], ['grey', 'classic']);
  // Back to the first preset by its Chinese name.
  await page.locator('#maptheme label.theme-opt', { hasText: '鼠尾草綠' }).click();
  assert.equal(await picked('maptheme'), 'sage');
  assert.equal((await saved()).mapTheme, 'sage');
  await expectApplied('sage', 'classic', 'Chinese-labelled pick applied');
  await closeDialog();

  assert.deepEqual(errors, [], 'page errors');
  console.log('Map colours: presets for the map and the stop view are applied, saved across reload, in both languages');
} finally {
  await browser.close();
}
