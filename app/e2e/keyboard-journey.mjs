// Issue #10 keyboard-only journey (restored against the current ⋯ menu entry points):
// search → boarding side → arrivals → route → stop → save a favourite → ✕ → ⋯ 收藏站牌 → reopen → ⋯ menu
// (Escape, About, language) → ◎ with a failing location → 320 px / 200% reflow, in Traditional Chinese and
// English. Also checks the focused row surviving the 10-second rerender, the handle's keyboard detents and
// 44 px targets. Asserts through window.__tpbus state and the DOM only (no map renderer internals).
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/keyboard-journey.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { offHostRequests, RESULTS_STATUS, stubLiveFeeds } from './stop-journey-lib.mjs';

const exe = process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--use-angle=swiftshader'] });
const base = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
if (!base.searchParams.has('fixture')) base.searchParams.set('fixture', '');

const active = page =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el
      ? {
          id: el.id,
          key: el.getAttribute('data-focus-key'),
          idData: el.getAttribute('data-id'),
          tag: el.tagName,
          cls: typeof el.className === 'string' ? el.className : '',
          body: el === document.body,
          insideTabs: !!el.closest('#tabs'),
          insideCards: !!el.closest('#card-content'),
          insideMenu: !!el.closest('#menu'),
          insideHome: !!el.closest('#home'),
          insideRoute: !!el.closest('#route-sheet'),
        }
      : null;
  });
const waitBoot = page => page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
const waitFocus = (page, fn, arg, timeout = 10000) => page.waitForFunction(fn, arg, { timeout });

async function journey(locale, lang) {
  const en = lang === 'en';
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale });
  await stubLiveFeeds(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // A deterministic location failure: ◎ must explain it in place and keep focus, never trap the keyboard in a modal.
  await page.addInitScript(() => {
    if (!navigator.geolocation) return;
    const fail = (_ok, err) => setTimeout(() => err?.({ code: 2, message: 'fixture unavailable' }), 0);
    navigator.geolocation.getCurrentPosition = fail;
    navigator.geolocation.watchPosition = (ok, err) => (fail(ok, err), 1);
  });
  try {
    await page.goto(base.href);
    await waitBoot(page);
    assert.equal(await page.evaluate(() => window.__tpbus.lang), lang);
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
    assert.equal(await page.locator('#sheet').isHidden(), true);

    // Search is reachable and selectable from the keyboard; results are buttons with a polite status count.
    await page.locator('#q').focus();
    await page.keyboard.type(en ? 'Xinyi & Dunhua' : '信義敦化路口');
    await page.waitForFunction(() => !document.querySelector('#results').hidden && document.querySelectorAll('.search-hit').length > 0);
    assert.match(await page.locator('#searchstatus').innerText(), RESULTS_STATUS[en ? 'en' : 'zh']);
    assert.ok((await page.locator('#results button.search-hit').count()) > 0, 'search hits are buttons');
    await page.keyboard.press('ArrowDown');
    assert.match((await active(page)).cls, /search-hit/, 'ArrowDown moves into the results');
    // Escape from the hits leaves Search for the map, and focus lands on a visible control, not <body>.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#results').hidden && window.__tpbus.screen === 'map');
    assert.equal((await active(page)).body, false, 'Escape from search must not drop focus to <body>');
    await page.locator('#q').focus();
    await page.keyboard.type(en ? 'Xinyi & Dunhua' : '信義敦化路口');
    await page.waitForFunction(() => !document.querySelector('#results').hidden && document.querySelectorAll('.search-hit').length > 0);
    await page.keyboard.press('ArrowDown');
    assert.match((await active(page)).cls, /search-hit/);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc && window.__tpbus.screen === 'stop');
    await waitFocus(page, () => document.activeElement?.closest('#tabs') && document.activeElement.getAttribute('aria-pressed') === 'true');
    assert.match(await page.locator('#pname').innerText(), en ? /Xinyi & Dunhua/ : /信義敦化路口/);

    // Boarding sides are a labelled pressed-button group; Tab reaches the next side and Space selects it.
    assert.equal(await page.locator('#tabs').getAttribute('role'), 'group');
    const tabCount = await page.locator('#tabs .tab').count();
    assert.ok(tabCount >= 2, 'fixture stop needs two boarding sides');
    assert.equal(await page.locator('#tabs .tab[aria-pressed="true"]').count(), 1);
    const selectedId = await page.evaluate(() => window.__tpbus.selLoc);
    const targetIndex = await page.evaluate(
      sel => [...document.querySelectorAll('#tabs .tab')].findIndex(t => t.dataset.id !== sel),
      selectedId,
    );
    const targetId = await page.locator('#tabs .tab').nth(targetIndex).getAttribute('data-id');
    await page.locator('#tabs .tab').first().focus();
    await page.keyboard.press('Tab');
    assert.ok((await active(page)).insideTabs, 'Tab moves to the next boarding-side button');
    await page.locator('#tabs .tab').nth(targetIndex).focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(id => window.__tpbus.selLoc === id, targetId);
    assert.equal(await page.locator(`#tabs .tab[data-id="${targetId}"]`).getAttribute('aria-pressed'), 'true');
    assert.equal((await active(page)).idData, targetId, 'focus stays on the selected side across the rerender');

    // The sheet handle is a keyboard slider: ArrowUp/Home raise it to full, End returns to mid (stop view's lowest rest).
    await page.locator('#handle').focus();
    await page.keyboard.press('Home');
    await page.waitForFunction(() => window.__tpbus.ctl.p < -0.99 && !window.__tpbus.ctl.isSettling());
    await page.keyboard.press('End');
    await page.waitForFunction(() => Math.abs(window.__tpbus.ctl.p) < 0.01 && !window.__tpbus.ctl.isSettling());
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(() => window.__tpbus.ctl.p < -0.99 && !window.__tpbus.ctl.isSettling());
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => Math.abs(window.__tpbus.ctl.p) < 0.01 && !window.__tpbus.ctl.isSettling());
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'stop', 'ArrowDown from full rests at mid, the stop stays open');

    // Arrival cards are buttons whose accessible names (hidden text in them, ui/button-name) carry the ETA or an honest status.
    await page.waitForFunction(() => document.querySelectorAll('#card-content .bus:not(.ph)').length > 0, null, { timeout: 30000 });
    const labels = await page
      .locator('#card-content .bus:not(.ph)')
      .evaluateAll(els => els.map(e => e.querySelector(':scope > .sr-only')?.textContent || ''));
    assert.ok(labels.length > 0);
    assert.ok(
      labels.every(l => (en ? l.startsWith('Open route details for ') : l.startsWith('開啟 '))),
      labels[0],
    );
    const timePattern = en
      ? /(min|Due now|Arriving|Not departed|Skipped|Last bus gone|Not operating today|No data|Data too old|Time unknown|Updating)/
      : /(分|進站中|未發車|交管不停靠|末班已過|今日未營運|無資料|資料過舊|時間未知|更新中)/;
    assert.ok(
      labels.some(l => timePattern.test(l)),
      labels[0],
    );

    // The browser's accessibility tree, not just attributes: the named side group and a side button whose name carries a time.
    const cdp = await context.newCDPSession(page);
    const tree = await cdp.send('Accessibility.getFullAXTree');
    const axButtons = tree.nodes.filter(n => !n.ignored && n.role?.value === 'button').map(n => n.name?.value || '');
    const groupName = tree.nodes.find(
      n => !n.ignored && n.role?.value === 'group' && (n.name?.value === '選擇站位' || n.name?.value === 'Choose a boarding side'),
    )?.name?.value;
    assert.equal(groupName, en ? 'Choose a boarding side' : '選擇站位');
    assert.ok(
      axButtons.some(name => (en ? /side \d+ of \d+/.test(name) : /第 \d+ 個，共 \d+ 個站位/.test(name))),
      JSON.stringify(axButtons.slice(0, 12)),
    );
    await cdp.detach();

    // The 10-second rerender keeps focus on the same logical arrival.
    const card = page.locator('#card-content .bus:not(.ph)').first();
    await card.focus();
    const cardKey = await card.getAttribute('data-focus-key');
    await page.waitForTimeout(10_600);
    let focus = await active(page);
    assert.equal(focus.key, cardKey, 'focused arrival survives the 10-second rerender');
    assert.ok(focus.insideCards);

    // Route mode is the sheet, not a dialog: Enter on a card enters it with focus on its heading; Escape is Back to the same card.
    await page.keyboard.press('Enter');
    await page.locator('#route-sheet').waitFor({ state: 'visible' });
    await waitFocus(page, () => document.activeElement?.id === 'rd-title');
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'route');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest('#sheet')), 'Tab stays on the route sheet controls');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    await waitFocus(page, key => document.activeElement?.getAttribute('data-focus-key') === key, cardKey, 15000);

    // A route row opens its stop from the keyboard: Enter selects and expands the row, Enter on its open action goes there.
    await page.keyboard.press('Enter');
    await page.locator('#route-sheet').waitFor({ state: 'visible' });
    await waitFocus(page, () => document.activeElement?.id === 'rd-title');
    const row = page.locator('#route-sheet .rd-stop:not([disabled])').first();
    await row.focus();
    await page.keyboard.press('Enter');
    const open = page.locator('#route-sheet .rd-li.sel .rd-open, #route-sheet .rd-expand .rd-open').first();
    await open.waitFor({ state: 'visible' });
    await open.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    // On the selected side's tab; a stop with one side has no tabs, so on the sheet's first control.
    await waitFocus(page, () =>
      document.getElementById('tabs').hidden
        ? document.activeElement?.id === 'stoprefresh'
        : document.activeElement?.closest('#tabs') && document.activeElement.getAttribute('aria-pressed') === 'true',
    );
    // That stop was reached from a route, so ‹ is visible and says where it goes back to.
    assert.equal(await page.locator('#stopback').isVisible(), true);
    assert.match(await page.locator('#stopback').getAttribute('aria-label'), en ? /^Back to / : /^返回 /);

    // Save the side with the keyboard (☆ is a pressed toggle).
    await page.locator('#savestop').focus();
    if ((await page.locator('#savestop').getAttribute('aria-pressed')) === 'false') await page.keyboard.press('Space');
    assert.equal(await page.locator('#savestop').getAttribute('aria-pressed'), 'true');
    const savedId = await page.evaluate(() => window.__tpbus.selLoc);
    assert.deepEqual(await page.evaluate(() => window.__tpbus.favorites), [savedId]);

    // ✕ is the explicit exit to the map; focus must not fall to <body> with the hidden sheet.
    await page.locator('#closeplace').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('sheet').hidden && window.__tpbus.screen === 'map', null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__tpbus.navigation.stack), [], '✕ clears the exploration history');

    // ⋯ → 收藏站牌 raises the zero-state sheet on its starred tab; the saved row reopens that side from the keyboard.
    await page.locator('#menubtn').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    assert.equal((await active(page)).id, 'planbtn', 'the menu focuses its first item (規劃路線) on open');
    assert.equal(await page.locator('#menubtn').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('ArrowDown');
    assert.equal((await active(page)).id, 'favbtn');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__tpbus.homeState.tab === 'starred' && window.__tpbus.homeState.detent === -1);
    // The starred list is interactive once the sheet has settled at full (it is inert while it moves).
    await page.waitForFunction(
      id => !document.getElementById('home-tabs').inert && !!document.querySelector(`#home-panel .hr[data-loc="${id}"]`),
      savedId,
    );
    await page.locator(`#home-panel .hr[data-loc="${savedId}"]`).focus();
    assert.equal((await active(page)).key, `home:row:${savedId}`, 'the saved row takes keyboard focus');
    await page.keyboard.press('Enter');
    await page.waitForFunction(id => window.__tpbus.screen === 'stop' && window.__tpbus.selLoc === id, savedId, { timeout: 15000 });
    await waitFocus(page, () => !!document.activeElement?.closest('#sheet'));

    // The ⋯ menu: arrow keys move through its items, Escape returns to the trigger.
    await page.locator('#menubtn').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    await page.keyboard.press('ArrowUp'); // wraps to the last item
    assert.equal((await active(page)).id, 'aboutbtn', 'ArrowUp from the first item wraps to About');
    await page.keyboard.press('ArrowDown');
    assert.equal((await active(page)).id, 'planbtn', 'ArrowDown from the last item wraps to the first');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('menu').hidden);
    assert.equal((await active(page)).id, 'menubtn', 'Escape returns to the menu trigger');
    assert.equal(await page.locator('#menubtn').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'stop', 'Escape on the menu does not also go Back');

    // About is a modal dialog: focus lands on its heading, Escape closes it and returns to ⋯, the stop stays.
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    await page.keyboard.press('ArrowUp');
    assert.equal((await active(page)).id, 'aboutbtn');
    await page.keyboard.press('Enter');
    await page.locator('#about[open]').waitFor();
    await waitFocus(page, () => document.activeElement?.id === 'abouttitle');
    await page.keyboard.press('Escape');
    await waitFocus(page, () => !document.querySelector('#about').open && document.activeElement?.id === 'menubtn', undefined, 5000);
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'stop', 'Escape in About does not also close the stop');

    // ⋯ → Settings → language switches in place and back; the stop stays open behind the page and its title follows the language.
    for (const want of [en ? 'zh-Hant' : 'en', lang]) {
      await page.locator('#menubtn').focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !document.getElementById('menu').hidden);
      await page.locator('#settingsbtn').focus();
      await page.keyboard.press('Enter');
      await page.locator('#settings[open]').waitFor();
      await waitFocus(page, () => document.activeElement?.id === 'settingstitle');
      await page.locator('#langchoice input:checked').focus();
      await page.keyboard.press(want === 'en' ? 'ArrowRight' : 'ArrowLeft'); // a radio group: the arrow keys choose
      await page.waitForFunction(w => window.__tpbus.lang === w, want);
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('value')), want, 'the choice keeps focus');
      await page.keyboard.press('Escape');
      await waitFocus(page, () => !document.querySelector('#settings').open && document.activeElement?.id === 'menubtn', undefined, 5000);
      assert.equal(await page.evaluate(() => window.__tpbus.screen), 'stop');
      assert.match(await page.locator('#pname').innerText(), want === 'en' ? /Xinyi|[A-Za-z]/ : /[一-鿿]/);
    }

    // Back from the keyboard (Escape) unwinds the stop opened from the favourites row to the map.
    await page.locator('#closeplace').focus();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__tpbus.screen === 'map' && document.getElementById('sheet').hidden, null, { timeout: 5000 });

    // ◎ with location unavailable: the explanation appears without a modal and focus stays on ◎.
    await page.locator('#locate').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('maphint').hidden && window.__tpbus.hint?.kind === 'error', null, {
      timeout: 10000,
    });
    assert.match(await page.locator('#maphinttext').innerText(), en ? /location/i : /位置/);
    assert.equal(await page.locator('dialog[open]').count(), 0, 'a failed locate is not a modal');
    assert.equal((await active(page)).id, 'locate', 'a failed nearby request leaves focus on ◎');
    // The hint's ✕ is keyboard-operable and hands focus back to ◎.
    await page.locator('#maphintclose').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('maphint').hidden);
    assert.equal((await active(page)).id, 'locate', 'closing the hint returns focus to ◎');

    // 320 px CSS width: no horizontal overflow, and every visible control in the chrome, sheet and menu is at least 44 px.
    const smallTargets = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('#top button, #menubtn, #menu button, #fabs button, #sheet button, dialog[open] button')]
          .filter(el => el.getClientRects().length && !el.hidden && !el.closest('[hidden]'))
          .map(el => {
            const r = el.getBoundingClientRect();
            return {
              id: el.id || el.className,
              text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 28),
              w: r.width,
              h: r.height,
            };
          })
          .filter(x => x.w < 43.5 || x.h < 43.5),
      );
    const overflow = ids =>
      page.evaluate(ids => {
        const seen = ids
          .map(id => document.getElementById(id))
          .filter(el => el && !el.hidden && el.getClientRects().length)
          .map(el => ({ id: el.id, scroll: el.scrollWidth, client: el.clientWidth }));
        return { doc: document.documentElement.scrollWidth, inner: innerWidth, seen };
      }, ids);
    await page.setViewportSize({ width: 320, height: 640 });
    // Reopen the saved stop so the stop sheet's header and tabs are measured too.
    await page.evaluate(id => window.__tpbus.openFavorite(id), savedId);
    await page.waitForFunction(() => window.__tpbus.screen === 'stop' && !window.__tpbus.ctl.isSettling(), null, { timeout: 15000 });
    await page.waitForTimeout(300);
    let w = await overflow(['top', 'sheet', 'title', 'tabs']);
    assert.ok(w.doc <= w.inner + 1, `document overflows at 320 px: ${JSON.stringify(w)}`);
    for (const el of w.seen.filter(e => e.id !== 'tabs'))
      assert.ok(el.scroll <= el.client + 1, `${el.id} overflows at 320 px: ${JSON.stringify(w)}`);
    assert.deepEqual(await smallTargets(), [], 'controls under 44 px at 320 px (stop)');
    await page.locator('#menubtn').click();
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    // Measured at rest: the menu grows out of ⋯ as it opens (docs/motion.md).
    await page.evaluate(() =>
      Promise.all(
        document
          .getElementById('menu')
          .getAnimations()
          .map(a => a.finished),
      ),
    );
    assert.deepEqual(await smallTargets(), [], 'controls under 44 px at 320 px (⋯ menu)');
    await page.keyboard.press('Escape');

    // 200% zoom on that 320 px screen is about a 160 px CSS viewport: the key containers still reflow.
    await page.setViewportSize({ width: 160, height: 320 });
    await page.waitForTimeout(400);
    w = await overflow(['top', 'sheet', 'title']);
    assert.ok(w.doc <= w.inner + 1, `document overflows at 200%: ${JSON.stringify(w)}`);
    for (const el of w.seen) assert.ok(el.scroll <= el.client + 1, `${el.id} overflows at 200%: ${JSON.stringify(w)}`);

    assert.deepEqual(errors, []);
    assert.deepEqual(offHostRequests, [], 'a fixture flow requested a live data host');
    console.log(`Issue #10 keyboard journey passed (${lang}, 44 px targets, 320 px and 200% reflow)`);
  } finally {
    await context.close();
  }
}

try {
  await journey('zh-TW', 'zh-Hant');
  await journey('en-US', 'en');
} finally {
  await browser.close();
}
