// #386 (gate for #333 step 4): the ⋯ menu, Experiments and About, driven as a person would (keyboard and taps) and checked through the
// DOM, window.__tpbus.screen/lang and the saved settings, not through the map. Covers: menu keyboard (open, ArrowDown/ArrowUp wrap, Escape
// back to ⋯); Experiments (opens on Features, tab row and ArrowLeft/ArrowRight in dev builds, a switch changes the dialog, ⋯ and the
// saved setting, the 3D switch waits for live buses, Escape returns focus to ⋯, saved across reload); About's hidden version taps (the
// beta channel) and its language button.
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
  assert.ok(items.length >= 4 && items.includes('labsbtn') && items.includes('aboutbtn'), `menu items: ${items}`);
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

  // ---- Experiments: opens on Features with its title focused; the tab row (dev builds) follows the tablist arrow keys.
  assert.deepEqual(await saved(), {}, 'a fresh profile has saved no settings');
  await menuBtn.click();
  await page.locator('#labsbtn').click();
  await page.locator('#labs[open]').waitFor();
  assert.equal(await activeId(), 'labstitle');
  assert.equal(await page.locator('#menu').isHidden(), true, 'the menu closes as the dialog opens');
  assert.match(await page.locator('#labsnote').innerText(), /Features still being tried out/);
  assert.equal(await page.locator('#labstabs').isHidden(), false, 'dev builds show the Features / Debug tabs');
  const tab = which => page.locator(`#labstab-${which}`).getAttribute('aria-selected');
  assert.equal(await tab('features'), 'true');
  assert.equal(await page.locator('#labs-features').isVisible(), true);
  assert.equal(await page.locator('#labs-debug').isHidden(), true);
  await page.locator('#labstab-features').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await tab('debug'), 'true');
  assert.equal(await tab('features'), 'false');
  assert.equal(await activeId(), 'labstab-debug', 'the arrow key moves focus to the newly selected tab');
  assert.equal(await page.locator('#labs-debug').isVisible(), true);
  assert.equal(await page.locator('#labs-features').isHidden(), true);
  assert.equal(await page.locator('#labstab-debug').getAttribute('tabindex'), '0');
  assert.equal(await page.locator('#labstab-features').getAttribute('tabindex'), '-1');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await tab('features'), 'true');
  assert.equal(await activeId(), 'labstab-features');
  await page.keyboard.press('ArrowLeft'); // two tabs: it wraps
  assert.equal(await tab('debug'), 'true');
  await page.locator('#labstab-features').click();
  assert.equal(await tab('features'), 'true');
  await page.locator('#labstab-debug').click();
  assert.equal(await tab('debug'), 'true');
  await page.locator('#labstab-features').click();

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
  assert.equal(await page.locator('#menubtn.live').count(), 1, 'live buses on lights ⋯ (visible behind the dialog)');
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

  // Escape closes the dialog and returns focus to ⋯.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('labs').open);
  await page.waitForFunction(() => document.activeElement?.id === 'menubtn', null, { timeout: 5000 }); // focus returns to the control that opened it

  // Saved across a reload: reopen on Features (even after leaving it on Debug) and see the same switches.
  await boot();
  assert.equal(await page.locator('#menubtn.live').count(), 1, 'live buses stay on after a reload');
  await menuBtn.click();
  await page.locator('#labsbtn').click();
  await page.locator('#labs[open]').waitFor();
  assert.deepEqual([await checked('busesbtn'), await checked('bus3dbtn'), await checked('lowpowerbtn')], ['true', 'true', 'true']);
  // Turn live buses off again: ⋯ goes dark and the 3D switch is greyed out again, though its saved choice stays.
  await page.locator('#busesbtn').click();
  assert.equal(await checked('busesbtn'), 'false');
  assert.equal(await page.locator('#menubtn.live').count(), 0);
  assert.equal(await page.locator('#bus3dbtn').getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('labs').open);

  // ---- About: the hidden version line switches the update channel after seven quick taps; the language button switches language.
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
  const aboutLang = page.locator('#about .about-lang');
  assert.equal(await aboutLang.innerText(), '中文', 'the button names the language it switches to');
  await aboutLang.click();
  await page.waitForFunction(() => window.__tpbus.lang === 'zh-Hant');
  assert.match(await page.locator('#abouttitle').innerText(), /關於搭巴啦/);
  assert.equal(await page.locator('#about .about-lang').innerText(), 'EN');
  assert.match(await page.locator('#about .about-ver').innerText(), /^版本 /);
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-Hant');
  await page.locator('#about .about-lang').click();
  await page.waitForFunction(() => window.__tpbus.lang === 'en');
  assert.match(await page.locator('#abouttitle').innerText(), /About Dabala/);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('about').open);

  assert.deepEqual(errors, [], 'page errors');
  console.log('menu keyboard, Experiments switches and tabs, About version/language handlers work');
} finally {
  await browser.close();
}
