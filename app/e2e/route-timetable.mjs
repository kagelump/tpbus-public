// The route sheet's "Today's timetable": nothing downloaded until it opens; then today's scheduled departures and frequency windows
// by branch from the ?fixture timetables (public/fixtures/blobbus), apart from the live list; it stays open through re-renders.
// Run through e2e/run.mjs, or: CHROME=... node e2e/route-timetable.mjs http://127.0.0.1:5358/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.argv[2] || 'http://127.0.0.1:5358/');
base.searchParams.set('fixture', '');
const routeId = 'tpe:R11871'; // 41: fixed departures, frequency windows and several branches in the fixture
const outDir = new URL('out/', import.meta.url);
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];
try {
  for (const [locale, summaryText, captionText] of [
    ['en', "Today's timetable", 'Scheduled departures from the first stop'],
    ['zh-TW', '今日時刻表', '起點站出發的預定時間'],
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
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    const asked = [];
    page.on('request', r => {
      if (/TimeTable/.test(r.url())) asked.push(r.url());
    });
    const deepLink = new URL(base);
    deepLink.hash = '#/route/' + encodeURIComponent(routeId) + '/0';
    await page.goto(deepLink.href);
    const sheet = page.locator('#route-sheet');
    await sheet.locator('.rd-stop').first().waitFor({ timeout: 60_000 });
    const stops = await sheet.locator('.rd-stop').count();
    const section = sheet.locator('details[data-route-timetable]');
    await section.waitFor({ state: 'attached' });
    assert.equal(await section.evaluate(el => el.open), false);
    assert.deepEqual(asked, [], 'nothing downloaded before the section opens');
    const summary = section.locator('summary');
    assert.equal((await summary.textContent()).trim(), summaryText);
    await summary.scrollIntoViewIfNeeded();
    await summary.click();
    await section.locator('.rd-tt-branch').first().waitFor({ timeout: 15_000 });
    assert.ok(
      asked.every(u => u.includes('/fixtures/')),
      `fixture timetables only: ${asked.join(', ')}`,
    );
    assert.ok((await section.locator('.rd-tt-caption').textContent()).includes(captionText));
    assert.ok((await section.locator('.rd-tt-branch').count()) >= 2, 'several branches of 41 run today');
    assert.ok((await section.locator('.rd-tt-dep, .rd-tt-win').count()) > 5);
    assert.equal(await sheet.locator('.rd-stop').count(), stops, 'the live stop list is unchanged');
    assert.equal(await sheet.locator('.rd-stop-list .rd-tt-dep').count(), 0, 'no timetable time inside the live list');
    await section.locator('.rd-tt-branch').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: new URL(`route-timetable-${locale}.png`, outDir).pathname });
    // A re-render of the open route keeps it open with its times, without downloading again.
    const before = asked.length;
    const old = await section.elementHandle();
    await page.evaluate(() => window.__tpbus.refreshOpenRoute());
    await page.waitForFunction(el => !el.isConnected, old);
    const again = sheet.locator('details[data-route-timetable]');
    assert.equal(await again.evaluate(el => el.open), true);
    assert.ok((await again.locator('.rd-tt-dep, .rd-tt-win').count()) > 5);
    assert.equal(asked.length, before);
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log('route-timetable ok');
} finally {
  await browser.close();
}
