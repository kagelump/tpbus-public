// Focus rings after a touch (the ⋯ ring left behind on iOS, owner 2026-12-12): a phone context taps ⋯ and a menu item, types in the
// search box and leaves the app, and no control shows a focus ring; then Tab brings rings back for keyboard users. Checked through the
// computed outline of document.activeElement, the way a person sees it.
//   node e2e/focus-ring-touch.mjs http://127.0.0.1:5199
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
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });

  /** The focused control's id and whether it draws a ring (an outline 2 px or wider). */
  const focus = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      const cs = el ? getComputedStyle(el) : null;
      return {
        id: el?.id || el?.tagName || '',
        ring: !!cs && cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2,
        visible: !!el?.matches(':focus-visible'),
      };
    });

  // ---- Tap ⋯: the menu opens on its first item (for screen readers), with no ring.
  await page.locator('#menubtn').tap();
  await page.locator('#menu:not([hidden])').waitFor();
  let f = await focus();
  assert.equal(f.id, 'planbtn', 'opening the menu focuses its first item');
  assert.equal(f.ring, false, `a tap opened the menu with a ring on ${f.id}`);

  // ---- Tap Settings, then its Back: the menu closed as the page opened, and focus goes back to ⋯, still with no ring.
  await page.locator('#settingsbtn').tap();
  await page.locator('#settings[open]').waitFor();
  await page.locator('#menu').waitFor({ state: 'hidden' }); // it shrinks back into ⋯ as the page opens (docs/motion.md)
  f = await focus();
  assert.equal(f.ring, false, `opening Settings by a tap put a ring on ${f.id}`);
  await page.locator('#settingsclose').tap();
  await page.waitForFunction(() => !document.getElementById('settings').open);
  await page.waitForFunction(() => document.activeElement?.id === 'menubtn');
  f = await focus();
  assert.equal(f.ring, false, 'a ring stayed on ⋯ after the menu closed');

  // ---- Leaving the app and coming back (App Store, notification): blur and refocus must not bring the ring back.
  await page.evaluate(() => {
    const el = document.activeElement;
    el.blur();
    el.focus();
  });
  f = await focus();
  assert.equal(f.id, 'menubtn');
  assert.equal(f.ring, false, 'refocusing ⋯ after leaving the app drew a ring');

  // ---- Typing in the search box: the on-screen keyboard sends keydown per letter, which must not count as keyboard navigation.
  await page.locator('#q').tap();
  await page.keyboard.type('307');
  await page.keyboard.press('Enter');
  // No tap since the typing: a focus move the app makes now must still draw no ring.
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('no-focus-ring')), true, 'typing turned rings on');
  // Enter opens a result and the app moves focus on its own, so probe with a control of our own that nothing else refocuses.
  await page.evaluate(() => {
    const probe = Object.assign(document.createElement('button'), { id: 'ring-probe', textContent: 'probe' });
    probe.style.cssText = 'position:fixed;left:0;top:0;z-index:99999';
    document.body.append(probe);
    probe.focus();
  });
  f = await focus();
  assert.equal(f.id, 'ring-probe');
  assert.equal(f.ring, false, 'after typing in search, a focus move drew a ring');
  await page.evaluate(() => document.getElementById('ring-probe').remove());

  // ---- A hardware keyboard: Tab brings rings back.
  await page.keyboard.press('Tab');
  f = await focus();
  assert.ok(f.visible, `Tab focus ${f.id} is not :focus-visible`);
  assert.equal(f.ring, true, `after Tab, ${f.id} shows no ring`);

  // ---- A laptop or an iPad with a trackpad (not touch-only), before any input: a route the app opens on its own (a link, a restored
  // state) focuses its title, and no ring may show there, or on a control the app focuses (owner 2026-12-12, the route title ring).
  const desk = await browser.newContext({ viewport: { width: 390, height: 780 }, locale: 'zh-TW' });
  const dp = await desk.newPage();
  dp.on('pageerror', e => errors.push(String(e)));
  await dp.goto(url.href);
  await dp.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  const deskFocus = () =>
    dp.evaluate(() => {
      const el = document.activeElement;
      const cs = el ? getComputedStyle(el) : null;
      return { id: el?.id || el?.tagName || '', ring: !!cs && cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 };
    });
  const routeId = await dp.evaluate(() => Object.keys(window.__tpbus.index.routes)[0]);
  await dp.evaluate(id => window.__tpbus.diagnostics.actions.openRoute(id), routeId);
  await dp.locator('#route-sheet .rd-panel').waitFor();
  await dp.waitForFunction(() => document.activeElement?.id === 'rd-title', null, { timeout: 90000 });
  f = await deskFocus();
  assert.equal(f.ring, false, 'opening a route with no input drew a ring on its title');
  // A control the app focuses (a probe of our own, so nothing covers or refocuses it): still no ring before a key.
  await dp.evaluate(() => {
    const probe = Object.assign(document.createElement('button'), { id: 'ring-probe', textContent: 'probe' });
    probe.style.cssText = 'position:fixed;left:0;top:0;z-index:99999';
    document.body.append(probe);
    probe.focus();
  });
  f = await deskFocus();
  assert.equal(f.id, 'ring-probe');
  assert.equal(f.ring, false, 'before any key, a control the app focused drew a ring');
  await dp.evaluate(() => {
    document.getElementById('ring-probe').remove();
    document.getElementById('rd-title').focus();
  });
  // A keyboard user: Tab turns rings on, and a focus move the app makes for them (the route title) shows where focus went.
  await dp.keyboard.press('Tab');
  f = await deskFocus();
  assert.equal(f.ring, true, `after Tab, ${f.id} shows no ring`);
  await dp.evaluate(() => document.getElementById('rd-title').focus());
  f = await deskFocus();
  assert.equal(f.id, 'rd-title');
  assert.equal(f.ring, true, 'after a key, the route title the app focused shows no ring');
  await desk.close();

  assert.deepEqual(errors, [], 'page errors');
  console.log('ok: no focus ring after taps, menu close, refocus or typing, or before any input; Tab brings rings back');
} finally {
  await browser.close();
}
