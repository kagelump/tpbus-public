// Issue #9 language journey, restored: a person whose browser is Traditional Chinese switches to English from
// the ⋯ menu; the choice shows at once in the chrome, search and the stop and route sheets, is saved and wins over the browser language
// after a reload, and switches back from About's language button. Bilingual names come from the feeds (Chinese name, English where the
// feed supplies it); nothing is invented.
//   node e2e/language-switch.mjs http://127.0.0.1:5199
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
  assert.match(await attr('#q', 'placeholder'), /搜尋站牌或路線/);
  assert.equal((await page.locator('#menubtn .sr-only').textContent())?.trim(), '選單'); // its name is text
  await search('信義敦化');
  const zhFirst = await text('#results .search-hit');
  assert.match(zhFirst, /信義敦化路口/, 'Chinese search finds the stop by its Chinese name');
  assert.match(await text('#searchstatus'), /找到 \d+ 個結果/);
  await page.keyboard.press('Escape');

  // The menu's language item names the other language; choosing it switches everything at once and is saved.
  await page.locator('#menubtn').click();
  assert.equal(await text('#menulang'), 'English');
  assert.equal(await attr('#menulang', 'aria-label'), 'Switch to English');
  await page.locator('#menulang').click();
  await page.waitForFunction(() => window.__tpbus.lang === 'en');
  assert.equal(await stored(), 'en');
  assert.equal(await page.locator('#menu').isHidden(), true, 'choosing a language closes the menu');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
  assert.match(await attr('#q', 'placeholder'), /Search stops or routes/);
  assert.equal((await page.locator('#menubtn .sr-only').textContent())?.trim(), 'Menu');
  await page.locator('#menubtn').click();
  assert.equal(await text('#menulang'), '繁體中文');
  assert.equal(await text('#aboutbtn'), 'About');
  await page.keyboard.press('Escape');

  // Search is bilingual: the English name, and still the Chinese one, find the stop; results show the English name.
  await search(stopName.en);
  assert.match(await text('#results .search-hit'), /Xinyi & Dunhua/);
  assert.match(await text('#searchstatus'), /\d+ results? found/);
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

  await page.locator('#closeplace').click();
  await page.waitForFunction(() => !window.__tpbus.place);

  // A route sheet in English, then Chinese through the same switch.
  await page.evaluate(() => window.__tpbus.openRouteDetail('tpe:R11411'));
  await page.waitForFunction(() => window.__tpbus.route?.routeId === 'tpe:R11411' && !window.__tpbus.ctl.isSettling());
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
  assert.match(await attr('#q', 'placeholder'), /Search stops or routes/);
  await search('信義敦化');
  assert.match(await text('#results .search-hit'), /Xinyi & Dunhua/);
  await page.keyboard.press('Escape');

  // About's language button switches back to Chinese, and that is saved too.
  await page.locator('#menubtn').click();
  await page.locator('#aboutbtn').click();
  await page.locator('#about[open]').waitFor();
  assert.match(await text('#abouttitle'), /About Dabala/);
  await page.locator('#about .about-lang').click();
  await page.waitForFunction(() => window.__tpbus.lang === 'zh-Hant');
  assert.equal(await stored(), 'zh-Hant');
  assert.match(await text('#abouttitle'), /關於搭巴啦/);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('about').open);
  assert.match(await attr('#q', 'placeholder'), /搜尋站牌或路線/);
  await boot();
  assert.equal(await lang(), 'zh-Hant');
  await search('信義敦化');
  assert.match(await text('#results .search-hit'), /信義敦化路口/);

  assert.deepEqual(errors, [], 'page errors');
  console.log('#9 language journey: menu switch, bilingual search and sheets, saved across reload, About button');
} finally {
  await browser.close();
}
