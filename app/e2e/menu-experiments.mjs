// The ⋯ menu, Settings and About, driven as a person would (keyboard and taps) and checked through the
// DOM, window.__tpbus.screen/lang and the saved settings, not through the map. Covers: menu keyboard (open, ArrowDown/ArrowUp wrap, Escape
// back to ⋯); Settings (title focused, the switches change the page, ⋯ and the saved setting, the 3D switch waits for live buses, the
// language and keypad choices, Developer options over Settings in dev builds and Back from it, Escape returns focus to ⋯, saved across
// reload); About (Back at the top, no language button, the hidden version taps that switch to the beta channel).
//   node e2e/menu-experiments.mjs http://127.0.0.1:5199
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
  const activeId = () => page.evaluate(() => document.activeElement?.id ?? '');
  const checked = id => page.locator(`#${id}`).getAttribute('aria-checked');
  await boot();
  assert.equal(await page.evaluate(() => window.__tpbus.lang), 'en');

  // ---- ⋯ menu keyboard: Enter opens it on its first item; arrows move with wrap-around; Escape closes it and returns to ⋯.
  const menuBtn = page.locator('#menubtn');
  await menuBtn.focus();
  await page.keyboard.press('Enter');
  await page.locator('#menu:not([hidden])').waitFor();
  assert.equal(await menuBtn.getAttribute('aria-expanded'), 'true');
  // Only the items on screen: the report entry stays hidden while reporting is off (html[data-reporting]), and the arrows skip it.
  const items = await page.evaluate(() =>
    [...document.querySelectorAll('#menu button')].filter(b => b.getClientRects().length).map(b => b.id),
  );
  assert.ok(items.length >= 4 && items.includes('settingsbtn') && items.includes('aboutbtn'), `menu items: ${items}`);
  assert.equal(await activeId(), items[0], 'opening the menu focuses its first item');
  await page.keyboard.press('ArrowDown');
  assert.equal(await activeId(), items[1]);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.equal(await activeId(), items.at(-1), 'ArrowUp from the first item wraps to the last');
  await page.keyboard.press('ArrowDown');
  assert.equal(await activeId(), items[0], 'ArrowDown from the last item wraps to the first');
  await page.keyboard.press('Escape');
  await page.locator('#menu[hidden]').waitFor({ state: 'attached' });
  assert.equal(await menuBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(await activeId(), 'menubtn', 'Escape returns focus to ⋯');
  // Tapping elsewhere closes it too.
  await menuBtn.click();
  await page.locator('#menu:not([hidden])').waitFor();
  await page.mouse.click(200, 400);
  await page.locator('#menu[hidden]').waitFor({ state: 'attached' });

  // ---- Settings: a full-screen page with its title focused; dev builds add the Developer options row.
  assert.deepEqual(await saved(), {}, 'a fresh profile has saved no settings');
  await menuBtn.click();
  await page.locator('#settingsbtn').click();
  await page.locator('#settings[open]').waitFor();
  assert.equal(await activeId(), 'settingstitle');
  await page.locator('#menu').waitFor({ state: 'hidden', timeout: 2000 }); // the menu closes as the page opens, shrinking back into ⋯
  const box = await page.locator('#settings').boundingBox();
  assert.ok(box && box.width >= 389 && box.height >= 779, `Settings fills the screen: ${JSON.stringify(box)}`);
  assert.match(await page.locator('#labsnote').innerText(), /Features still being tried out/);
  assert.equal(await page.locator('#settings-dev').isVisible(), true, 'dev builds offer Developer options');
  await page.locator('#devbtn').click();
  await page.locator('#devtools[open]').waitFor();
  assert.equal(await activeId(), 'devtitle');
  assert.ok((await page.locator('#labs-debug').innerText()).length > 0, 'the debug controls are on the Developer page');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('devtools').open);
  assert.equal(await page.evaluate(() => document.getElementById('settings').open), true, 'Back from Developer options lands on Settings');
  assert.equal(await activeId(), 'devbtn');
  // The keypad side is a radio choice now (it was a menu item whose label showed the state).
  const side = v => page.locator(`#keysidechoice input[value="${v}"]`);
  assert.equal(await side('right').isChecked(), true);
  await page.locator('#keysidechoice label', { hasText: 'Left' }).click();
  assert.equal((await saved()).keypadSide, 'left');
  await page.locator('#keysidechoice label', { hasText: 'Right' }).click();
  assert.equal((await saved()).keypadSide, 'right');

  // ---- Switches: the 3D switch is greyed out until live buses are on; a switch flips its state, ⋯ and the saved setting.
  assert.equal(await checked('busesbtn'), 'false');
  assert.equal(await page.locator('#bus3dbtn').getAttribute('aria-disabled'), 'true');
  assert.match(await page.locator('#bus3dbtn .lab-desc').innerText(), /Turn on .Predict bus locations. first/);
  await page.locator('#bus3dbtn').click({ force: true }); // aria-disabled: Playwright would wait forever for it to be enabled
  assert.equal(await checked('bus3dbtn'), 'false', 'the greyed-out 3D switch does nothing');
  assert.notEqual((await saved()).bus3d, true);
  await page.locator('#lowpowerbtn').click();
  assert.equal(await checked('lowpowerbtn'), 'true');
  assert.equal((await saved()).lowPowerRide, true);
  assert.equal(await page.locator('#menubtn.live').count(), 0, 'low-power follow does not light ⋯');
  await page.locator('#busesbtn').click();
  assert.equal(await checked('busesbtn'), 'true');
  assert.equal((await saved()).showBuses, true);
  assert.equal(await page.locator('#menubtn.live').count(), 1, 'live buses on lights ⋯');
  assert.equal(await page.locator('#bus3dbtn').getAttribute('aria-disabled'), 'false', 'the 3D switch is available once buses are on');
  assert.match(await page.locator('#bus3dbtn .lab-desc').innerText(), /Draw buses as 3D models/);
  await page.locator('#bus3dbtn').click();
  assert.equal(await checked('bus3dbtn'), 'true');
  assert.equal((await saved()).bus3d, true);
  // Switches are buttons: Space toggles the focused one.
  await page.locator('#lowpowerbtn').focus();
  await page.keyboard.press('Space');
  assert.equal(await checked('lowpowerbtn'), 'false');
  assert.equal((await saved()).lowPowerRide, false);
  await page.keyboard.press('Space');
  assert.equal(await checked('lowpowerbtn'), 'true');

  // Escape closes the page and returns focus to ⋯.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('settings').open);
  await page.waitForFunction(() => document.activeElement?.id === 'menubtn', null, { timeout: 5000 }); // focus returns to the control that opened it

  // Saved across a reload: reopen Settings and see the same switches.
  await boot();
  assert.equal(await page.locator('#menubtn.live').count(), 1, 'live buses stay on after a reload');
  await menuBtn.click();
  await page.locator('#settingsbtn').click();
  await page.locator('#settings[open]').waitFor();
  assert.deepEqual([await checked('busesbtn'), await checked('bus3dbtn'), await checked('lowpowerbtn')], ['true', 'true', 'true']);
  // Turn live buses off again: ⋯ goes dark and the 3D switch is greyed out again, though its saved choice stays.
  await page.locator('#busesbtn').click();
  assert.equal(await checked('busesbtn'), 'false');
  assert.equal(await page.locator('#menubtn.live').count(), 0);
  assert.equal(await page.locator('#bus3dbtn').getAttribute('aria-disabled'), 'true');
  // Language: a radio pair, each name in its own language; the page re-labels in place and the choice keeps focus.
  assert.equal(await page.locator('#langchoice input[value="en"]').isChecked(), true);
  await page.locator('#langchoice label[lang="zh-Hant"]').click();
  await page.waitForFunction(() => window.__tpbus.lang === 'zh-Hant');
  assert.equal(await page.locator('#settingstitle').innerText(), '設定');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('value')), 'zh-Hant');
  await page.locator('#langchoice label[lang="en"]').click();
  await page.waitForFunction(() => window.__tpbus.lang === 'en');
  // Back at the top closes it.
  await page.locator('#settingsclose').click();
  await page.waitForFunction(() => !document.getElementById('settings').open);

  // ---- About: the hidden version line switches the update channel after seven quick taps; no language button (it is in Settings).
  await menuBtn.click();
  await page.locator('#aboutbtn').click();
  await page.locator('#about[open]').waitFor();
  assert.equal(await activeId(), 'abouttitle');
  const ver = page.locator('#about .about-ver');
  assert.match(await ver.innerText(), /^Version \S+$/, 'production shows the plain version');
  for (let i = 0; i < 6; i++) await ver.click();
  assert.doesNotMatch(await ver.innerText(), /beta/, 'six taps are not enough');
  await ver.click();
  await page.waitForFunction(() => /beta channel/.test(document.querySelector('#about .about-ver')?.textContent ?? ''));
  for (let i = 0; i < 7; i++) await page.locator('#about .about-ver').click();
  await page.waitForFunction(() => !/beta/.test(document.querySelector('#about .about-ver')?.textContent ?? ''));
  assert.equal(await page.locator('#about .about-lang').count(), 0, 'the language choice lives in Settings');
  await page.locator('#aboutclose').click();
  await page.waitForFunction(() => !document.getElementById('about').open);
  await page.waitForFunction(() => document.activeElement?.id === 'menubtn', null, { timeout: 5000 });
  await menuBtn.click();
  await page.locator('#aboutbtn').click();
  await page.locator('#about[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('about').open);

  assert.deepEqual(errors, [], 'page errors');
  console.log('menu keyboard, Settings switches and choices, Developer options, About Back and version handlers work');
} finally {
  await browser.close();
}
