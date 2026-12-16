// tpbus#10 automated accessibility pass over the core journeys, in Traditional Chinese and English: axe-core on home, search results,
// the stop sheet, the route view (a row opened), the ⋯ menu, favourites (one saved), About and the get-off reminder (bell, journey bar),
// then a keyboard-only walk of each: every Tab stop is a visible, named control outside aria-hidden with a visible focus ring, About
// keeps Tab inside itself, and Escape/Enter close things with focus handed back to where it came from.
// A serious or critical axe violation fails the flow; moderate and minor ones are listed (the PR that added this lists the ones left).
// Run through e2e/run.mjs under ?fixture&ridesim (the reminder needs the simulated runtime).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { offHostRequests, stubLiveFeeds } from './stop-journey-lib.mjs';

const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
/** WCAG 2.0–2.2 A and AA, and axe's best practices (reported, failing only when serious or critical). */
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const BLOCKING = new Set(['serious', 'critical']);

const url = new URL(process.argv[2]);
url.searchParams.set('fixture', '');
url.searchParams.set('ridesim', '');
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});

/** Every blocking violation, and the other ones by rule and element (de-duplicated across screens and languages). */
const blocking = [];
const minor = new Map();

/** A four-stop test route with a road shape, so the simulated reminder can start (as e2e/ride-reminder.mjs). */
const ROUTE_ID = 'tpe:a11y-fixture';
const STOP_NAMES = ['Boarding', 'Middle', 'Get off here', 'Terminus'];
const STOP_IDS = STOP_NAMES.map((_, i) => `${ROUTE_ID}:${i}`);
let hash = 0x811c9dc5;
for (const char of STOP_IDS.map(stop => `${stop},`).join('')) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
const PATTERNS = { [`${ROUTE_ID}:0`]: { h: hash >>> 0, p: [12153200, 2503700, 200, 0, 200, 0, 200, 0], s: [0, 1, 1, 1], q: [3, 3] } };

async function journey(locale, lang) {
  const en = lang === 'en';
  const context = await browser.newContext({ locale, viewport: { width: 390, height: 780 } });
  await stubLiveFeeds(context);
  await context.route('**/geo/route-shapes.json', route => route.fulfill({ json: { v: 1, patterns: PATTERNS } }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const screen = () => page.evaluate(() => window.__tpbus.screen);
  const activeId = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.dataset.focusKey || '');

  /** axe on the whole page as it stands; `label` names the screen in the report. */
  async function scan(label) {
    await page.waitForTimeout(400); // let a sheet settle and a live region update
    if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: AXE });
    const { violations } = await page.evaluate(
      tags => window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] }),
      AXE_TAGS,
    );
    for (const v of violations)
      for (const node of v.nodes) {
        const where = `${v.id} ${node.target.join(' ')}`;
        if (BLOCKING.has(v.impact))
          blocking.push(`${lang} ${label}: [${v.impact}] ${where}: ${node.failureSummary?.split('\n')[1]?.trim()}`);
        else if (!minor.has(where)) minor.set(where, `[${v.impact}] ${v.id} (${v.help}) at ${node.target.join(' ')}, first on ${label}`);
      }
  }

  /**
   * Tab from the current focus through up to `max` stops (or until focus leaves `within`, when given): each is a visible control with a
   * name, outside any aria-hidden subtree, with a focus ring (a text field shows its caret instead). Returns what it visited.
   */
  async function tabWalk(label, max = 25, within = null) {
    const seen = [];
    let wrapped = false;
    for (let i = 0; i < max; i++) {
      await page.keyboard.press('Tab');
      const f = await page.evaluate(within => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const r = el.getBoundingClientRect(),
          cs = getComputedStyle(el);
        const ring =
          (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) ||
          cs.boxShadow !== 'none' ||
          el.matches('input, textarea, [contenteditable]');
        return {
          key:
            el.id ||
            el.dataset.focusKey ||
            (el.dataset.a11yWalk ??= `${el.tagName}.${el.className}#${Math.random().toString(36).slice(2, 8)}`),
          visible: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && r.bottom > 0 && r.top < innerHeight,
          hidden: !!el.closest('[aria-hidden="true"], [inert]'),
          ring,
          // A name from aria-label, a label or text that is not aria-hidden (hidden text in .sr-only counts).
          named: !!(
            el.getAttribute('aria-label') ||
            el.labels?.length ||
            el.getAttribute('title') ||
            el.getAttribute('placeholder') ||
            [...el.querySelectorAll('*'), el].some(
              n => !n.closest('[aria-hidden="true"]') && [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim()),
            )
          ),
          inside: within ? !!el.closest(within) : true,
        };
      }, within);
      if (!f && !wrapped && !within) {
        wrapped = true; // past the last control focus leaves the page once, then starts again at the top
        continue;
      }
      if (!f || seen.includes(f.key)) break;
      if (within) assert.ok(f.inside, `${lang} ${label}: Tab left ${within} for ${f.key}`);
      assert.ok(f.visible, `${lang} ${label}: Tab reached ${f.key}, which is not on screen`);
      assert.ok(!f.hidden, `${lang} ${label}: Tab reached ${f.key} inside aria-hidden or inert content`);
      assert.ok(f.ring, `${lang} ${label}: ${f.key} shows no focus ring`);
      assert.ok(f.named, `${lang} ${label}: ${f.key} has no name`);
      seen.push(f.key);
    }
    assert.ok(seen.length > 0, `${lang} ${label}: Tab reached no control`);
    return seen;
  }

  try {
    await page.goto(url.href);
    await page.waitForFunction(() => window.__tpbus?.index?.routes && !document.getElementById('loading'), null, { timeout: 60000 });
    assert.equal(await page.evaluate(() => window.__tpbus.lang), lang);

    // Home: the map with the zero-state sheet. Tab from the top of the page walks the search bar, ⋯, the FABs and the sheet.
    await scan('home');
    await page.evaluate(() => document.activeElement?.blur());
    const homeWalk = await tabWalk('home');
    // Tab passes through the search box and its keypad switch on to ⋯: the zero-state sheet, which steps aside for search, is back.
    assert.ok(homeWalk.includes('home-handle'), `${lang} home: Tab reaches the zero-state sheet (${homeWalk.join(', ')})`);
    assert.equal(
      await page.locator('#home').evaluate(el => el.classList.contains('away')),
      false,
      `${lang} home: the sheet is not left aside`,
    );

    // Search results: typed from the keyboard; Escape closes them and leaves focus on a control, not <body>.
    await page.locator('#q').focus();
    await page.keyboard.type(en ? 'Xinyi & Dunhua' : '信義敦化路口');
    await page.waitForFunction(() => document.querySelectorAll('#results .search-hit').length > 0);
    await scan('search results');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');

    // Stop sheet, with its arrival cards.
    await page.waitForFunction(() => document.querySelectorAll('#card-content .bus:not(.ph)').length > 0, null, { timeout: 30000 });
    await scan('stop sheet');
    await tabWalk('stop sheet');
    const card = page.locator('#card-content .bus:not(.ph)').first();
    const cardKey = await card.getAttribute('data-focus-key');
    await card.focus();
    await page.keyboard.press('Enter');

    // Route view: Enter on a card opens it with focus on the heading; a row opened from the keyboard; Escape is Back to the same card.
    await page.locator('#route-sheet').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.activeElement?.id === 'rd-title');
    await scan('route view');
    const row = page.locator('#route-sheet .rd-stop:not([disabled])').nth(2);
    await row.focus();
    await page.keyboard.press('Enter');
    await page.locator('#route-sheet .rd-li.sel .rd-open').waitFor();
    await scan('route view, row open');
    await page.locator('#rd-title').focus();
    await tabWalk('route view');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    await page.waitForFunction(key => document.activeElement?.getAttribute('data-focus-key') === key, cardKey, { timeout: 15000 });

    // Save this side (☆ from the keyboard), so favourites has a row; ✕ closes the stop and focus stays on a control.
    await page.locator('#savestop').focus();
    if ((await page.locator('#savestop').getAttribute('aria-pressed')) === 'false') await page.keyboard.press('Space');
    await page.waitForFunction(() => document.getElementById('savestop').getAttribute('aria-pressed') === 'true');
    await page.locator('#closeplace').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__tpbus.screen === 'map' && document.getElementById('sheet').hidden);
    assert.notEqual(await page.evaluate(() => document.activeElement === document.body), true, `${lang}: ✕ dropped focus to <body>`);

    // ⋯ menu: Enter opens it on its first item; Escape closes it back onto ⋯.
    await page.locator('#menubtn').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    assert.equal(await activeId(), 'planbtn'); // 規劃路線 is first, then 已加星號的站牌
    await scan('⋯ menu');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('menu').hidden);
    assert.equal(await activeId(), 'menubtn', `${lang}: Escape on the menu returns to ⋯`);

    // Favourites (⋯ → 收藏站牌): the sheet at full on its starred tab, with the saved row.
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    await page.keyboard.press('ArrowDown');
    assert.equal(await activeId(), 'favbtn');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__tpbus.homeState.tab === 'starred' && window.__tpbus.homeState.detent === -1);
    await page.waitForFunction(() => !document.getElementById('home-tabs').inert && !!document.querySelector('#home-panel .hr'));
    await scan('favourites');
    await page.locator('#home-tab-starred').focus();
    await tabWalk('favourites');

    // About: a full-screen modal page. Focus on its heading; Tab stays inside it; Back at the top hands focus back to ⋯.
    await page.locator('#menubtn').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    await page.locator('#aboutbtn').focus();
    await page.keyboard.press('Enter');
    await page.locator('#about[open]').waitFor();
    await page.waitForFunction(() => document.activeElement?.id === 'abouttitle');
    await scan('About');
    await tabWalk('About', 40, '#about');
    const close = page.locator('#aboutclose').first();
    if (await close.count()) {
      await close.focus();
      await page.keyboard.press('Enter');
    } else await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('about').open && document.activeElement?.id === 'menubtn', null, {
      timeout: 5000,
    });

    // Settings: a full-screen modal page. Focus on its heading; Tab stays inside it; Back at the top hands focus back to ⋯.
    await page.locator('#menubtn').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    await page.locator('#settingsbtn').focus();
    await page.keyboard.press('Enter');
    await page.locator('#settings[open]').waitFor();
    await page.waitForFunction(() => document.activeElement?.id === 'settingstitle');
    await scan('Settings');
    await tabWalk('Settings', 40, '#settings');
    await page.locator('#settingsclose').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('settings').open && document.activeElement?.id === 'menubtn', null, {
      timeout: 5000,
    });

    // The get-off reminder: a stop's bell in the route list, then the journey bar once the alert is on. Its End hands focus to Undo.
    await page.evaluate(
      ({ id, names, ids }) => {
        const app = window.__tpbus,
          index = app.index;
        index.routes[id] = { id, name: 'Test route', departure: names[0], destination: names.at(-1), operator: '' };
        index.sequences[`${id}:0`] = names.map((name, i) => {
          index.locations[ids[i]] = { id: ids[i], name, lon: 121.532 + i * 0.002, lat: 25.037, address: '', bearing: '' };
          return { routeId: id, stopId: ids[i], direction: 0, seq: i, locationId: ids[i], name };
        });
        app.openRouteDetail(id, 0);
      },
      { id: ROUTE_ID, names: STOP_NAMES, ids: STOP_IDS },
    );
    const sheet = page.locator('#route-sheet');
    // The route takes focus to its heading once its sheet has settled; then Enter on the stop's row opens it, with its bell.
    const target = sheet.locator('.rd-stop[data-occurrence="2"]');
    const bell = sheet.locator('.rr-bell[data-occurrence="2"]');
    await page.waitForFunction(() => document.activeElement?.id === 'rd-title' && !window.__tpbus.ctl.isSettling());
    for (let i = 0; i < 3 && !(await bell.count()); i++) {
      await target.focus();
      await page.keyboard.press('Enter');
      await bell.waitFor({ timeout: 3000 }).catch(() => {});
    }
    await bell.waitFor();
    await scan('reminder bell');
    await bell.focus();
    await page.keyboard.press('Enter');
    await sheet.locator('.rr-bell[data-occurrence="2"][aria-pressed="true"]').waitFor();
    const bar = page.locator('#journey-bar');
    await bar.waitFor();
    await scan('journey bar');
    await bar.locator('[data-journey="end"]').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.closest('#journey-bar')?.querySelector('[data-journey="undo"]'));
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.journey), 'undo', `${lang}: End hands focus to Undo`);
    assert.notEqual(await screen(), undefined);

    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

try {
  await journey('zh-TW', 'zh-Hant');
  await journey('en-US', 'en');
  console.log(`axe: ${minor.size} moderate/minor finding(s) left (not failing):`);
  for (const line of [...minor.values()].sort()) console.log(`  ${line}`);
  assert.deepEqual(blocking, [], `serious or critical axe violations:\n${blocking.join('\n')}`);
  assert.deepEqual(offHostRequests, [], 'a fixture flow requested a live data host');
  console.log('a11y-axe: ok (axe on 10 screens in both languages, keyboard walk)');
} finally {
  await browser.close();
}
