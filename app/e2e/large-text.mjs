// Large text: an Android rider raises the system's text size to 1.3, or to 2 (the largest), with the app open (the app stays open,
// MainActivity), then opens a stop, a route and a plan. The next times show without a drag, and on each, at every height the sheet rests at, no time is cut off; the side tabs keep whole lines above their
// times, and a plan's routes stay clear of its stop count. On ?fixture data, on a narrow phone (360 px), in both languages,
// at 08:00 on a weekday whatever the time is: the plan then leads with a long route name and "every 5 min", the widest line it has here.
//   CHROME=... node e2e/large-text.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { startClockAt } from './clock-lib.mjs';
import { cutTimes, TIMES, zoomText } from './large-text-lib.mjs';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
url.searchParams.set('fixture', '');
const outDir = new URL('out/', import.meta.url);
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];

async function check(locale, scale) {
  const run = `${locale} ${scale}`;
  const context = await browser.newContext({
    viewport: { width: 360, height: 740 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    locale,
    timezoneId: 'Asia/Taipei',
    reducedMotion: 'reduce',
    permissions: ['geolocation'],
    geolocation: { latitude: 25.0335, longitude: 121.5487, accuracy: 10 }, // Xinyi & Dunhua, where the fixture's stops are
  });
  const page = await context.newPage();
  await startClockAt(page, '08:00');
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60_000 });

  /** The sheet at rest, then every time on it whole. */
  const whole = async (screen, at) => {
    await page.waitForFunction(
      () => {
        const key = ['sheet', 'home'].map(id => document.getElementById(id)?.getBoundingClientRect().top).join();
        const now = performance.now();
        if (window.__rest?.key !== key) window.__rest = { key, at: now };
        return now - window.__rest.at > 400;
      },
      null,
      { timeout: 15_000 },
    );
    await page.screenshot({ path: new URL(`large-text-${locale}-${scale}-${screen}-${at}.png`, outDir).pathname });
    const { seen, cut } = await page.evaluate(cutTimes, TIMES[screen]);
    assert.ok(seen > 0, `${run} ${screen} at ${at}: times to look at`);
    assert.deepEqual(cut, [], `${run} ${screen} at ${at}`);
  };
  /** How many of `selector` a rider sees whole in the scroller `list`, with no drag. */
  const inView = (selector, list) =>
    page.evaluate(
      ([selector, list]) => {
        const box = document.querySelector(list).getBoundingClientRect();
        return [...document.querySelectorAll(`${list} ${selector}`)].filter(el => {
          const r = el.getBoundingClientRect();
          return r.height > 0 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
        }).length;
      },
      [selector, list],
    );
  const settle = p => page.evaluate(p => window.__tpbus.ctl.settle(p), p);

  // ---- home, open while the text grows
  await page.locator('#home .hc .he b').first().waitFor({ timeout: 15_000 });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.text), undefined, 'normal text: none of the large-text layout');
  await page.evaluate(zoomText, scale);
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--grow-title')); // large-text.css is in
  const size = await page
    .locator('#home .hc .he b')
    .first()
    .evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(Math.abs(size - 19 * scale) < 0.1, `the text is larger (${size} px)`);
  // The peek shows the cards whole: it was measured again for the new size.
  await page.waitForFunction(() => {
    const card = document.querySelector('#home .hc').getBoundingClientRect();
    return card.bottom <= innerHeight;
  });
  await whole('home', 'peek');
  const handle = page.locator('#home-handle');
  await handle.click();
  await whole('home', 'mid');
  await handle.click();
  await whole('home', 'full');

  // ---- a stop
  await page.evaluate(() => {
    const app = window.__tpbus;
    app.selectPlace(app.places.find(p => /信義敦化/.test(p.name)).id);
  });
  await page.locator('#cards .bus .time').first().waitFor({ timeout: 15_000 });
  await whole('stop', 'half');
  assert.ok((await inView('.bus', '#cards')) >= 1, `${run}: a stop shows its next arrival whole`);
  const tabs = await page
    .locator('#tabs .tab > i')
    .evaluateAll(els => els.map(el => ({ label: el.textContent, lines: el.clientHeight / parseFloat(getComputedStyle(el).lineHeight) })));
  assert.ok(tabs.length > 1, 'side tabs');
  for (const t of tabs) assert.ok(Math.abs(t.lines - 2) < 0.1, `${run}: "${t.label}" keeps two whole lines (${t.lines})`);
  await settle(-1);
  await whole('stop', 'full');

  // ---- a route from it
  await page.locator('#cards .bus[data-route-id="tpe:R10832"]').click();
  await page.locator('#route-sheet .rd-stop').first().waitFor({ timeout: 15_000 });
  await whole('route', 'open');
  assert.ok((await inView('.rd-eta', '.rd-stops')) >= 2, `${run}: a route shows its next times`);
  const headings = await page.evaluate(() =>
    ['.rd-head h2', '.rd-sub', '.rd-stops-head', '.rd-truth .rd-note'].map(s =>
      parseFloat(getComputedStyle(document.querySelector(`#route-sheet ${s}`)).fontSize),
    ),
  );
  assert.equal(Math.max(...headings), headings[0], `${run}: nothing around the list is larger than where the route goes (${headings})`);
  await settle(-1);
  await whole('route', 'full');
  await settle(1);
  await whole('route', 'peek');

  // ---- the journey bar's longest words: whole, and clear of the End button
  const under = await page.evaluate(async () => {
    const { journeyBarMarkup } = await import('/src/ui/journey-bar.ts');
    const { journeyView } = await import('/src/core/journey.ts');
    const now = Date.now();
    const base = {
      destinationName: 'BanQiao Night Market(Nanya S. Rd.)',
      sessionId: 'large-text',
      routeName: '藍15區間',
      destinationOccurrence: 1,
      confidence: 'high',
      lastFixAtMs: now,
      expiresAtMs: now + 3_600_000,
    };
    const bar = document.createElement('div');
    bar.id = 'journey-bar';
    document.getElementById('journey-bar')?.removeAttribute('id');
    document.body.append(bar);
    const out = [];
    for (const [name, status] of Object.entries({
      countless: { state: 'uncertain', reason: 'off-route', mode: 'stop-sequence' },
      off: { state: 'uncertain', reason: 'off-route' },
      later: { state: 'tracking', remainingStops: 1, nextOccurrence: 1, remainingDistanceM: 12_000, estimatedSeconds: 840 },
    }))
      for (const lang of ['en', 'zh-Hant']) {
        bar.innerHTML = journeyBarMarkup(journeyView({ ...base, ...status }, null, now, lang), lang);
        const end = bar.querySelector('.jb-end').getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(bar.querySelector(name === 'later' ? '.jb-eta' : '.jb-state'));
        const box = words.getBoundingClientRect();
        if (!box.width || box.right > end.left - 2 || box.bottom > bar.getBoundingClientRect().bottom) out.push(`${name} ${lang}`);
      }
    bar.remove();
    return out;
  });
  assert.deepEqual(under, [], `${run}: the journey bar's words stay clear of End`);

  // ---- a plan, and its steps
  await page.evaluate(() => {
    const i = window.__tpbus.index;
    const s = i.sequences['tpe:R810:0'];
    const end = v => {
      const l = i.locations[v.locationId];
      return { kind: 'stop', name: l.name, lat: l.lat, lon: l.lon, locationId: v.locationId };
    };
    window.__longPlan = { from: end(s[6]), to: end(s[0]) };
    window.__tpbus.openPlan(window.__longPlan.from, window.__longPlan.to);
  });
  await page.locator('#plan-sheet .pl-option').first().waitFor({ timeout: 60_000 });
  const wide = page
    .locator('#plan-sheet .pl-option')
    .first()
    .locator('.pl-rwhen', { hasText: /every \d+ min|每 \d+ 分/ });
  await wide.waitFor({ timeout: 15_000 }); // the wide line is there to check
  await whole('plan', 'half');
  await settle(-1);
  await whole('plan', 'full');
  const crowded = await page.locator('#plan-sheet .pl-ride').evaluateAll(els =>
    els
      .filter(el => {
        const chip = el.querySelector('.pl-rchip')?.getBoundingClientRect(),
          count = el.querySelector('.pl-stops')?.getBoundingClientRect();
        return chip && count && chip.right > count.left + 0.5;
      })
      .map(el => el.textContent),
  );
  assert.deepEqual(crowded, [], `${run}: no routes run under the stop count`);

  // ---- the same plan with route names as long as New Taipei's longest: shortened, with the time and "Start" whole
  await page.evaluate(() => {
    const app = window.__tpbus;
    for (const r of Object.values(app.index.routes)) {
      r.name = `${r.name}林口捷運府中站先導公車延駛線`;
      r.nameEn = `${r.nameEn ?? r.name} Linkou-MRT Zhongxiao Dunhua Station`;
    }
    const { from, to } = window.__longPlan;
    app.openPlan(to, from);
  });
  await page.locator('#plan-sheet .pl-start', { hasText: /Linkou|林口/ }).waitFor({ timeout: 60_000 });
  await whole('plan', 'long-names');
  const spill = await page.locator('#plan-sheet :is(.pl-start, .pl-option)').evaluateAll(els =>
    els.flatMap(el => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll('span, svg')]
        .filter(c => c.getBoundingClientRect().width > 0)
        .filter(c => c.getBoundingClientRect().left < box.left - 0.5 || c.getBoundingClientRect().right > box.right + 0.5)
        .map(c => `${el.className}: ${c.textContent}`);
    }),
  );
  assert.deepEqual(spill, [], `${run}: nothing runs out of the options or the Start button`);
  const cutNames = await page
    .locator('#plan-sheet .pl-steps .pl-rseg')
    .evaluateAll(els =>
      els
        .filter(
          el =>
            el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > el.parentElement.getBoundingClientRect().right + 0.5,
        )
        .map(el => el.textContent),
    );
  assert.deepEqual(cutNames, [], `${run}: the steps give every route's name whole`);
  const word = await page
    .locator('#plan-sheet .pl-start > span:not(.pl-rp)')
    .evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).fontSize));
  assert.ok(word < 2, `${run}: "Start" stays on one line (${word.toFixed(1)} em)`);
  await context.close();
}

try {
  for (const scale of [1.3, 2]) await Promise.all(['en-US', 'zh-TW'].map(locale => check(locale, scale)));
  assert.deepEqual(errors, [], 'no page errors');
  console.log('large-text: ok');
} finally {
  await browser.close();
}
