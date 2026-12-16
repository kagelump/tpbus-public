// The route sheet's fare rows in "Route info": nothing downloaded until the section opens; then the city fare feed (the ?fixture copy,
// public/fixtures/blobbus) gives the fare type, the adult price and the shown direction's fare zone, in both languages.
// Run through e2e/run.mjs, or: CHROME=... node e2e/route-fares.mjs http://127.0.0.1:5358/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.argv[2] || 'http://127.0.0.1:5358/');
base.searchParams.set('fixture', '');
const routeId = 'tpe:R11841'; // 270: two sections, a fare zone listed for each direction in the fixture
const ZONES = {
  en: [
    ['MRT Kunyang', 'MRT Taipei City Hall Sta.'],
    ['MRT Taipei City Hall Sta.', 'MRT Kunyang'],
  ],
  'zh-TW': [
    ['捷運昆陽站', '捷運市政府站'],
    ['捷運市政府站', '捷運昆陽站'],
  ],
};
const outDir = new URL('out/', import.meta.url);
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];
try {
  for (const [locale, fareText, zoneText] of [
    ['en', '2-section fare · NT$15 per section (adult)', 'Buffer zone'],
    ['zh-TW', '兩段票 · 全票每段 NT$15', '分段緩衝區'],
  ]) {
    const context = await browser.newContext({
      viewport: { width: 360, height: 740 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
      locale,
      timezoneId: 'Asia/Taipei',
      reducedMotion: 'reduce',
    });
    for (const dir of [0, 1]) {
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(String(e)));
      const asked = [];
      page.on('request', r => {
        if (/GetBusRouteFareList/.test(r.url())) asked.push(r.url());
      });
      const deepLink = new URL(base);
      deepLink.hash = '#/route/' + encodeURIComponent(routeId) + '/' + dir;
      await page.goto(deepLink.href);
      const sheet = page.locator('#route-sheet');
      await sheet.locator('.rd-stop').first().waitFor({ timeout: 60_000 });
      const fares = sheet.locator('[data-route-fares]');
      await fares.waitFor({ state: 'attached' });
      assert.equal(await fares.isHidden(), true);
      assert.deepEqual(asked, [], 'nothing downloaded before Route info opens');
      const summary = sheet.locator('[data-route-info] summary');
      await summary.scrollIntoViewIfNeeded();
      await summary.click();
      await fares.locator('.rd-fares-list').waitFor({ timeout: 15_000 });
      assert.ok(asked.length >= 1 && asked.every(u => u.includes('/fixtures/')), `fixture fare feed only: ${asked.join(', ')}`);
      const text = await fares.textContent();
      assert.ok(text.includes(fareText), text);
      assert.ok(text.includes(zoneText), text);
      const zone = (await fares.locator('.rd-fare-zone').first().textContent()).trim();
      const [from, to] = ZONES[locale][dir];
      assert.equal(zone, `${from} – ${to}`, `direction ${dir}`);
      await fares.scrollIntoViewIfNeeded();
      await page.screenshot({ path: new URL(`route-fares-${locale}-${dir}.png`, outDir).pathname });
      // A re-render of the open route keeps the rows without downloading again.
      const before = asked.length;
      const old = await fares.elementHandle();
      await page.evaluate(() => window.__tpbus.refreshOpenRoute());
      await page.waitForFunction(el => !el.isConnected, old);
      await sheet.locator('[data-route-fares] .rd-fares-list').waitFor({ timeout: 5_000 });
      assert.equal(asked.length, before);
      await page.close();
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log('route-fares ok');
} finally {
  await browser.close();
}
