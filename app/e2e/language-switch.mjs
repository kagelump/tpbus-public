// Issue #9 language journey, restored: a person whose browser is Traditional Chinese switches to English in
// ⋯ → Settings; the choice shows at once in the chrome, search and the stop and route sheets, is saved and wins over the browser language
// after a reload, and switches back the same way. Bilingual names come from the feeds (Chinese name, English where the
// feed supplies it); nothing is invented.
//   node e2e/language-switch.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { RESULTS_STATUS } from './stop-journey-lib.mjs';

/** Chinese a person can see or hear in the page now, outside `skip`: `selector: text` for each text node and aria-label/title/placeholder/alt. */
const chineseLeft = (page, skip) =>
  page.evaluate(skip => {
    const cjk = /[㐀-鿿！-｠　-〿]/;
    // Hidden parts are re-rendered when shown; what a person can see or hear now is what counts.
    const skipped = el => skip.some(s => el.closest(s)) || !el.checkVisibility();
    const where = el =>
      el.id
        ? `#${el.id}`
        : `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}`;
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (el && !skipped(el) && !el.closest('script,style,template') && cjk.test(n.textContent))
        out.push(`${where(el)}: ${n.textContent.trim()}`);
    }
    for (const el of document.body.querySelectorAll('[aria-label],[title],[placeholder],[alt]'))
      for (const a of ['aria-label', 'title', 'placeholder', 'alt'])
        if (!skipped(el) && cjk.test(el.getAttribute(a) ?? '')) out.push(`${where(el)}[${a}]: ${el.getAttribute(a)}`);
    return out;
  }, skip);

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
  const boot = async () => {
    await page.goto(url.href);
    await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  };
  const stored = () => page.evaluate(() => localStorage.getItem('tpbus.locale.v1'));
  const lang = () => page.evaluate(() => window.__tpbus.lang);
  const text = sel => page.locator(sel).first().innerText();
  const attr = (sel, name) => page.locator(sel).getAttribute(name);
  const search = async q => {
    await page.locator('#q').focus();
    await page.locator('#q').fill(q);
    await page.waitForFunction(() => !document.querySelector('#results').hidden && document.querySelector('#results .search-hit'));
  };
  const stopName = { zh: '信義敦化路口', en: 'Xinyi & Dunhua' };
  await boot();

  // The browser's language is the default; nothing is saved until a choice is made.
  assert.equal(await lang(), 'zh-Hant');
  assert.equal(await stored(), null);
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-Hant');
  assert.match(await attr('#q', 'placeholder'), /搜尋站牌、路線或地點/);
  assert.equal((await page.locator('#menubtn .sr-only').textContent())?.trim(), '選單'); // its name is text
  await search('信義敦化');
  const zhFirst = await text('#results .search-hit');
  assert.match(zhFirst, /信義敦化路口/, 'Chinese search finds the stop by its Chinese name');
  assert.match(await text('#searchstatus'), RESULTS_STATUS.zh);
  await page.keyboard.press('Escape');

  // Settings' language choice names each language in itself; choosing English switches everything at once and is saved.
  const openSettings = async () => {
    await page.locator('#menubtn').click();
    await page.locator('#settingsbtn').click();
    await page.locator('#settings[open]').waitFor();
  };
  const closeSettings = async () => {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('settings').open);
  };
  await openSettings();
  assert.equal(await text('#langchoice label[lang="en"]'), 'English');
  assert.equal(await text('#langchoice label[lang="zh-Hant"]'), '繁體中文');
  assert.equal(await page.locator('#langchoice input[value="zh-Hant"]').isChecked(), true);
  await page.locator('#langchoice label[lang="en"]').click();
  await page.waitForFunction(() => window.__tpbus.lang === 'en');
  assert.equal(await stored(), 'en');
  assert.equal(await page.evaluate(() => document.getElementById('settings').open), true, 'Settings stays open, re-labelled');
  assert.equal(await text('#settingstitle'), 'Settings');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
  // No Chinese copy left in English Settings: the language choice names Chinese on purpose. The Chinese search's keypad is still
  // sliding away behind the page (checked below, once it has).
  assert.deepEqual(await chineseLeft(page, ['#langchoice', '#routekeys', '.maplibregl-map']), [], 'Chinese UI text in English Settings');
  await closeSettings();
  assert.match(await attr('#q', 'placeholder'), /Search stops, routes or places/);
  assert.equal((await page.locator('#menubtn .sr-only').textContent())?.trim(), 'Menu');
  await page.waitForFunction(() => document.getElementById('routekeys').hidden); // the Chinese search's keypad has slid away
  await page.locator('#menubtn').click();
  assert.equal(await text('#settingsbtn'), 'Settings');
  assert.equal(await text('#aboutbtn'), 'About');
  // No Chinese copy left anywhere in the English app shell, menu open: text, and the names and hints people hear or hover. Feed names
  // (stops, routes) are source data, but every fixture stop and route has its English name.
  assert.deepEqual(await chineseLeft(page, ['.maplibregl-map']), [], 'Chinese UI text in English');
  await page.keyboard.press('Escape');

  // Search is bilingual: the English name, and still the Chinese one, find the stop; results show the English name.
  await search(stopName.en);
  assert.match(await text('#results .search-hit'), /Xinyi & Dunhua/);
  assert.match(await text('#searchstatus'), RESULTS_STATUS.en);
  // The results and the bus keypad under them, in English too.
  assert.deepEqual(await chineseLeft(page, ['.maplibregl-map']), [], 'Chinese UI text in English search');
  await page.keyboard.press('Escape');
  await search('信義敦化');
  assert.match(await text('#results .search-hit'), /Xinyi & Dunhua/, 'a Chinese query lists the English name in English');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc && !window.__tpbus.ctl.isSettling());

  // The stop sheet is English: title, controls, labels.
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'stop');
  assert.match(await text('#pname'), /Xinyi & Dunhua/);
  assert.match(await attr('#closeplace', 'aria-label'), /Close stop/);
  assert.match(await page.locator('#stoprefresh > .sr-only').textContent(), /Refresh arrival times/); // its name, as hidden text
  assert.deepEqual(await chineseLeft(page, ['.maplibregl-map']), [], 'Chinese UI text in the English stop sheet');

  await page.locator('#closeplace').click();
  await page.waitForFunction(() => !window.__tpbus.place);

  // A route sheet in English, then Chinese through the same switch.
  await page.evaluate(() => window.__tpbus.openRouteDetail('tpe:R11411'));
  await page.waitForFunction(() => window.__tpbus.route?.routeId === 'tpe:R11411' && !window.__tpbus.ctl.isSettling());
  assert.deepEqual(await chineseLeft(page, ['.maplibregl-map']), [], 'Chinese UI text in the English route sheet');
  const enRoute = await text('#route-sheet');
  assert.match(enRoute, /Route|Direction|stops?/i);
  assert.doesNotMatch(enRoute, /往|站牌|公車/, 'the English route sheet has no Chinese UI text');
  // Switching language with the route sheet open re-renders it in Chinese, and back.
  await page.evaluate(() => window.__tpbus.toggleLanguage());
  await page.waitForFunction(() => window.__tpbus.lang === 'zh-Hant');
  assert.match(await text('#route-sheet'), /往|站牌|公車|站/, 'the open route sheet follows the language');
  assert.doesNotMatch(await text('#route-sheet'), /Direction|stops?\b/i, 'no English UI text left in the Chinese route sheet');
  assert.equal(await stored(), 'zh-Hant');
  await page.evaluate(() => window.__tpbus.toggleLanguage());
  await page.waitForFunction(() => window.__tpbus.lang === 'en');
  assert.doesNotMatch(await text('#route-sheet'), /往|站牌|公車/);
  await page.evaluate(() => window.__tpbus.back());
  await page.waitForFunction(() => window.__tpbus.screen !== 'route');
  // The same for an open stop: its title is the Chinese name, then the English one.
  await page.evaluate(() => window.__tpbus.selectPlace(window.__tpbus.places.find(p => p.name === '信義敦化路口').id));
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc && !window.__tpbus.ctl.isSettling());
  await page.evaluate(() => window.__tpbus.toggleLanguage());
  await page.waitForFunction(() => window.__tpbus.lang === 'zh-Hant');
  assert.match(await text('#pname'), /信義敦化路口/);
  await page.evaluate(() => window.__tpbus.toggleLanguage());
  await page.waitForFunction(() => window.__tpbus.lang === 'en');
  assert.match(await text('#pname'), /Xinyi & Dunhua/);
  await page.locator('#closeplace').click();
  await page.waitForFunction(() => !window.__tpbus.place);

  // Saved: a reload comes up English although the browser says Traditional Chinese.
  await boot();
  assert.equal(await lang(), 'en', 'the saved choice wins over the browser language');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
  assert.match(await attr('#q', 'placeholder'), /Search stops, routes or places/);
  await search('信義敦化');
  assert.match(await text('#results .search-hit'), /Xinyi & Dunhua/);
  await page.keyboard.press('Escape');

  // Settings switches back to Chinese, and that is saved too.
  await openSettings();
  await page.locator('#langchoice label[lang="zh-Hant"]').click();
  await page.waitForFunction(() => window.__tpbus.lang === 'zh-Hant');
  assert.equal(await stored(), 'zh-Hant');
  assert.equal(await text('#settingstitle'), '設定');
  await closeSettings();
  assert.match(await attr('#q', 'placeholder'), /搜尋站牌、路線或地點/);
  await boot();
  assert.equal(await lang(), 'zh-Hant');
  await search('信義敦化');
  assert.match(await text('#results .search-hit'), /信義敦化路口/);

  assert.deepEqual(errors, [], 'page errors');
  console.log('#9 language journey: Settings switch, bilingual search and sheets, saved across reload, switched back');
} finally {
  await browser.close();
}
