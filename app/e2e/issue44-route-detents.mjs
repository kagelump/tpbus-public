// #136 route sheet detents (restored from the removed issue44-route-sheet-ui against the current sheet; the UX advisor's decision of
// 2026-12-07 is in docs/architecture/migration-plan.md, row 2.5). What each detent shows, on a phone, a small phone and a phone on its
// side: half has the header (‹, the route, ⇅), a list that scrolls by itself without moving the sheet or the map, and the truth line;
// peek has the header, the pinned card for your stop (its ETA the same as its row's, or a loading / offline / no-ETA status) and the
// truth line; full leaves a strip of map. The truth line stays inside the sheet at every detent in both languages. The sheet moves by
// real drags (the header; a downward drag at the top of the list hands over to the sheet; a drag in a scrolled list at full stays with
// the list), by the handle's keys and the screen-reader detent actions, and a flick moves one detent. Short landscape keeps 44 px hit
// areas for the rows and the header's controls, and at 160×320 nothing overflows sideways. Asserts through window.__tpbus (diagnostics,
// the frame, ctl.p) and the DOM; the map only through __tpbus.diagnostics.view(). Settled states only.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/issue44-route-detents.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { launch, open } from './stop-journey-lib.mjs';
import { LIST, openRoute, routeFrame, settleRoute, waitRouteSettled, hitAtCentre, scrollList, P } from './route-sheet-lib.mjs';

const browser = await launch();
const errors = [];
const CONTEXT = 10; // far enough down the 42-stop list that revealing it scrolls

/** What the sheet shows: each part present, laid out, on screen. */
const sheetParts = page =>
  page.evaluate(() => {
    const scope = document.getElementById('route-sheet');
    const sheetEl = document.getElementById('sheet');
    const sheet = sheetEl.getBoundingClientRect();
    const shown = sel => {
      const el = scope.querySelector(sel);
      if (!el || !el.getClientRects().length) return false;
      const b = el.getBoundingClientRect();
      return b.width > 0 && b.height > 0 && b.bottom > 0 && b.top < innerHeight;
    };
    // Inside the sheet's box and the viewport (the truth line must never be cut off).
    const contained = sel => {
      const el = scope.querySelector(sel);
      if (!el || !el.getClientRects().length) return false;
      const b = el.getBoundingClientRect();
      return (
        b.top >= sheet.top - 1 &&
        b.bottom <= Math.min(sheet.bottom, innerHeight) + 1 &&
        b.left >= sheet.left - 1 &&
        b.right <= sheet.right + 1
      );
    };
    const list = scope.querySelector('.rd-stops');
    const pin = scope.querySelector('.rd-pin');
    const pinOcc = Number(pin?.dataset.occurrence ?? NaN);
    const rowEta = scope.querySelector(`.rd-li[data-occurrence="${pinOcc}"] .rd-eta`)?.textContent.trim() ?? null;
    return {
      back: shown('.rd-head .rd-back'),
      title: shown('#rd-title'),
      badge: shown('.rd-badge'),
      dir: shown('.rd-head .rd-dir'),
      list: shown('.rd-stops'),
      listHeight: list?.clientHeight ?? 0,
      listScrollable: !!list && list.scrollHeight > list.clientHeight + 40,
      pin: shown('.rd-pin'),
      pinOccurrence: pinOcc,
      pinText: pin?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      pinEta: pin?.querySelector('.rd-eta')?.textContent.trim() ?? null,
      pinStatus: pin?.querySelector('.rd-pin-status')?.textContent.trim() ?? null,
      rowEta,
      truth: shown('.rd-truth'),
      truthContained: contained('.rd-truth'),
      infoOpen: scope.querySelector('[data-route-info]')?.open ?? null,
      sheetTop: sheet.top,
      sheetLeft: sheet.left,
      sheetHeight: sheet.height,
      peek: sheetEl.classList.contains('is-peek'),
      full: sheetEl.classList.contains('is-full'),
    };
  });
const camera = page => page.evaluate(() => window.__tpbus.diagnostics.view().camera());
const sameCamera = (a, b) =>
  [...a.center, a.zoom, a.pitch, a.bearing].every((v, i) => Math.abs(v - [...b.center, b.zoom, b.pitch, b.bearing][i]) < 1e-9);
const VIEWPORTS = [
  { width: 390, height: 780, name: 'phone' },
  { width: 320, height: 568, name: 'small phone' },
  { width: 844, height: 390, name: 'landscape' },
];
const HONEST_STATUS = /載入中|離線中|暫無到站時間|Loading|Offline|No ETA/;

/** Each detent's content on one viewport, in one language. */
async function detentContent(viewport, lang) {
  const { context, page } = await open(browser, errors, viewport);
  const where = `${viewport.name} (${lang})`;
  try {
    if (lang === 'en') await page.evaluate(() => window.__tpbus.diagnostics.actions.setLanguage('en'));
    const ctx = await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    // The arrivals have landed (the fixture serves them), so the pinned card can be compared with its row.
    await page.waitForFunction(() => document.querySelector('#route-sheet .rd-stop .rd-eta'), null, { timeout: 15000 });
    const half = await sheetParts(page);
    assert.ok(half.back && half.title && half.badge && half.dir, `${where} half header incomplete: ${JSON.stringify(half)}`);
    assert.ok(half.list && half.listHeight > 40 && half.listScrollable, `${where} half list unusable: ${JSON.stringify(half)}`);
    assert.ok(half.truth && half.truthContained, `${where} half truth line not shown inside the sheet`);
    assert.equal(half.pin, false, `${where}: the pinned card is peek only`);
    assert.equal(half.infoOpen, false, `${where}: Route info starts closed`);
    assert.ok(await hitAtCentre(page, '#route-sheet .rd-head .rd-back'), `${where} half ‹ is covered`);
    // The context row: marked as your stop and selected, in text, and inside the list.
    assert.equal(await page.locator(`#route-sheet .rd-stop[data-occurrence="${ctx.occurrence}"]`).getAttribute('aria-current'), 'true');
    assert.match(await page.locator('#route-sheet .rd-li.ctx').innerText(), lang === 'en' ? /Your stop/ : /你的站牌/);
    await page.waitForFunction(
      o => {
        const list = document.querySelector('#route-sheet .rd-stops');
        const el = list?.querySelector(`.rd-stop[data-occurrence="${o}"]`);
        if (!list || !el) return false;
        const a = list.getBoundingClientRect(),
          b = el.getBoundingClientRect();
        return b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
      },
      ctx.occurrence,
      { timeout: 5000 },
    );

    // Peek: the header and the pinned card for the context stop, with its row's ETA or an honest status; no list.
    await settleRoute(page, 'peek');
    const peek = await sheetParts(page);
    assert.ok(peek.peek && peek.back && peek.title, `${where} peek header incomplete: ${JSON.stringify(peek)}`);
    assert.equal(peek.list, false, `${where}: peek still shows the list`);
    assert.ok(peek.pin, `${where}: peek pins the context stop`);
    assert.equal(peek.pinOccurrence, ctx.occurrence, `${where}: the pinned card is not the exact context occurrence`);
    assert.match(peek.pinText, lang === 'en' ? /Your stop/ : /你的站牌/, `${where}: the pinned card does not say whose stop it is`);
    if (peek.pinEta !== null) assert.equal(peek.pinEta, peek.rowEta, `${where}: the pinned card's ETA is not its row's`);
    else assert.match(peek.pinStatus ?? '', HONEST_STATUS, `${where}: the pinned card has neither an ETA nor a status`);
    assert.ok(peek.truth && peek.truthContained, `${where} peek truth line not shown inside the sheet`);
    assert.ok(await hitAtCentre(page, '#route-sheet .rd-head .rd-back'), `${where} peek ‹ is covered`);

    // Full: the list and the truth line, and a strip of map left above (or beside, on its side).
    await settleRoute(page, 'full');
    const full = await sheetParts(page);
    assert.ok(full.full && full.list && full.title && full.back, `${where} full: ${JSON.stringify(full)}`);
    assert.ok(full.truth && full.truthContained, `${where} full truth line not shown inside the sheet`);
    assert.equal(full.pin, false);
    assert.ok(full.sheetTop > 0 || full.sheetLeft > 0, `${where}: full covers the whole map`);
    if (viewport.height > 420) assert.ok(full.listHeight >= half.listHeight, `${where}: full list shorter than half`);
    return page;
  } catch (e) {
    await context.close();
    throw e;
  }
}

/** Half: the list scrolls by itself (sheet and map stay); real drags on the header and the list. */
async function listAndDrags(page) {
  await settleRoute(page, 'half');
  const half = await sheetParts(page);
  const camBefore = await camera(page);
  const top = await scrollList(page, 260);
  assert.ok(top > 0);
  const scrolled = await sheetParts(page);
  assert.ok(
    Math.abs(scrolled.sheetTop - half.sheetTop) < 0.5 && Math.abs(scrolled.sheetHeight - half.sheetHeight) < 0.5,
    'list scroll moved the sheet',
  );
  assert.ok(sameCamera(await camera(page), camBefore), 'list scroll moved the map');
  assert.equal((await routeFrame(page)).listScrollTop, top);

  const drag = async (start, dy) => {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(start.x, start.y + (dy * i) / 8);
    await page.mouse.up();
  };
  const headerPoint = () =>
    page.evaluate(() => {
      const b = document.querySelector('#route-sheet .rd-titles').getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  const listPoint = () =>
    page.evaluate(() => {
      const b = document.querySelector('#route-sheet .rd-stops').getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + Math.min(40, b.height / 3) };
    });
  // The header drags the sheet: up to full, down to half.
  await drag(await headerPoint(), -220);
  await waitRouteSettled(page, 'full');
  // At full, a drag in a scrolled list stays with the list: the sheet does not move and the offset is kept.
  const listTop = await scrollList(page, 220);
  assert.ok(listTop > 0);
  await drag(await listPoint(), 90);
  await waitRouteSettled(page, 'full');
  assert.ok((await page.locator(LIST).evaluate(el => el.scrollTop)) > 0, 'a drag in its own scrolled list reset it');
  await drag(await headerPoint(), 200);
  await page.waitForFunction(() => !window.__tpbus.ctl.isSettling() && window.__tpbus.ctl.p > -0.5, null, { timeout: 5000 });
  await waitRouteSettled(page, (await routeFrame(page)).detent);
  assert.notEqual((await routeFrame(page)).detent, 'full', 'a downward header drag did not lower the sheet');
  // At half, with the list at its top, a downward drag in the list hands over to the sheet: one detent down, to peek.
  await settleRoute(page, 'half');
  await scrollList(page, 0);
  await drag(await listPoint(), 160);
  await waitRouteSettled(page, 'peek');
  assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.mounted()), 'route', 'a drag from the list closed the route');
}

/** The handle's keys and the screen-reader detent actions, each one detent; a flick moves one detent. */
async function detentControls(page) {
  await settleRoute(page, 'half');
  await page.locator('#handle').focus();
  await page.keyboard.press('Home');
  await waitRouteSettled(page, 'full');
  assert.equal(await page.locator('#handle').getAttribute('aria-valuetext'), '全螢幕');
  await page.keyboard.press('End');
  await waitRouteSettled(page, 'peek');
  assert.equal(await page.locator('#handle').getAttribute('aria-valuetext'), '預覽');
  await page.locator('#route-sheet .rd-detent[data-detent-target="half"]').focus();
  const focused = await page.evaluate(() => {
    const b = document.activeElement.getBoundingClientRect();
    return { key: document.activeElement.dataset.detentTarget, w: b.width, h: b.height };
  });
  assert.equal(focused.key, 'half');
  assert.ok(focused.w > 100 && focused.h >= 44, `a focused detent action is not visible: ${JSON.stringify(focused)}`);
  await page.keyboard.press('Enter');
  await waitRouteSettled(page, 'half');
  assert.equal(await page.locator('#handle').getAttribute('aria-valuetext'), '路線詳情');
  for (const target of ['full', 'peek']) {
    await page.locator(`#route-sheet .rd-detent[data-detent-target="${target}"]`).focus();
    await page.keyboard.press('Enter');
    await waitRouteSettled(page, target);
  }
  // A fast flick from half moves one detent (to peek), never past it into a close.
  await settleRoute(page, 'half');
  await page.evaluate(() => window.__tpbus.ctl.release(1400));
  await waitRouteSettled(page, 'peek');
  assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.mounted()), 'route', 'a flick closed the route');
  assert.equal(P.peek, await page.evaluate(() => window.__tpbus.ctl.p));
}

/** Short landscape: rows and the header's controls keep 44 px hit areas, and each row wins its own centre. */
async function landscapeHitAreas(page) {
  await settleRoute(page, 'full');
  const hits = await page.evaluate(() => {
    const grow = (b, k) => {
      const n = parseFloat(b.getPropertyValue(k));
      return Number.isFinite(n) && n < 0 ? -n : 0;
    };
    const area = el => {
      const r = el.getBoundingClientRect(),
        b = getComputedStyle(el, '::before');
      const expander = b.content !== 'none' && b.content !== 'normal' && b.position === 'absolute';
      return {
        w: r.width + (expander ? grow(b, 'left') + grow(b, 'right') : 0),
        h: r.height + (expander ? grow(b, 'top') + grow(b, 'bottom') : 0),
      };
    };
    const list = document.querySelector('#route-sheet .rd-stops').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#route-sheet .rd-stop')].map(el => {
      const r = el.getBoundingClientRect(),
        cy = r.top + r.height / 2;
      const inside = cy >= list.top && cy <= list.bottom;
      const hit = inside ? document.elementFromPoint(r.left + r.width / 2, cy) : null;
      return { ...area(el), wins: !inside || (!!hit && (hit === el || el.contains(hit))) };
    });
    const controls = ['.rd-head .rd-back', '.rd-head .rd-dir', '[data-route-info] summary'].map(sel => {
      const el = document.querySelector(`#route-sheet ${sel}`);
      return { sel, ...(el ? area(el) : { w: 0, h: 0 }) };
    });
    return { rows, controls };
  });
  for (const [i, r] of hits.rows.entries()) {
    assert.ok(r.w >= 43.5 && r.h >= 43.5, `landscape: row ${i} hit area ${r.w}×${r.h}`);
    assert.ok(r.wins, `landscape: row ${i} does not win its own centre`);
  }
  for (const c of hits.controls) assert.ok(c.w >= 43.5 && c.h >= 43.5, `landscape: ${c.sel} hit area ${c.w}×${c.h}`);
}

/** 160×320: the sheet works and nothing overflows sideways (names may be cut short). */
async function tinyNoOverflow() {
  const { context, page } = await open(browser, errors, { width: 160, height: 320 });
  try {
    await openRoute(page, { occurrence: CONTEXT });
    for (const detent of ['half', 'peek', 'full']) {
      await settleRoute(page, detent);
      const o = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        inner: innerWidth,
        sheet: document.getElementById('route-sheet').scrollWidth - document.getElementById('route-sheet').clientWidth,
      }));
      assert.ok(o.doc <= o.inner && o.sheet <= 1, `160×320 ${detent}: horizontal overflow ${JSON.stringify(o)}`);
      assert.ok(await hitAtCentre(page, '#route-sheet .rd-head .rd-back'), `160×320 ${detent}: ‹ is covered`);
    }
  } finally {
    await context.close();
  }
}

try {
  for (const viewport of VIEWPORTS) {
    for (const lang of ['zh-Hant', 'en']) {
      const page = await detentContent(viewport, lang);
      try {
        if (lang === 'zh-Hant' && viewport.name === 'phone') {
          await listAndDrags(page);
          await detentControls(page);
        }
        if (lang === 'zh-Hant' && viewport.name === 'landscape') await landscapeHitAreas(page);
      } finally {
        await page.context().close();
      }
      console.log(`route detents ${viewport.width}×${viewport.height} (${lang}): content, pinned card, truth line: passed`);
    }
  }
  console.log('route detents: list scroll, header and list drags, handle keys, detent actions, flick, landscape hit areas: passed');
  await tinyNoOverflow();
  console.log('route detents 160×320: no sideways overflow, ‹ reachable: passed');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
