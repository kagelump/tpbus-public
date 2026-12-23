// #639 items 1–3: Escape, the browser's Back and Android's Back walk one stack, topmost layer first (shell/back-handlers). Covers the
// layers that only Escape closed (a route's loading, the results dropdown; the map card is in map-card-chooser) now closing on browser
// Back too, without leaving the page; the layers only Back closed (the ⋯ menu, a raised home sheet) now closing on Escape; and Escape on
// the free map staying a no-op on the web (item 3). A dropped pin's card closes on every Back, and nothing else goes with it. Android's Back runs the same handlers as the browser's (tests/back-chain.test.ts).
// Asserts through window.__tpbus state and the DOM only.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/back-escape-parity.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { STOP_A, baseUrl, launch, open, openStop, stubLiveFeeds, offHostRequests, waitSettled } from './stop-journey-lib.mjs';

const browser = await launch();
const errors = [];
const appUrl = new URL(baseUrl());
/** The page is still the app: a Back the app owned never reaches the browser. */
const stillInApp = async page => {
  await page.waitForTimeout(300);
  assert.equal(new URL(page.url()).origin, appUrl.origin, 'the Back left the page');
};

// Item 1: browser Back dismisses a route's loading (a deep link while the route index is held) and stays in the app.
async function routeLoadingBack() {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  await stubLiveFeeds(context);
  let release;
  const held = new Promise(r => (release = r));
  await context.route('**/fixtures/GetRoute.json', async route => {
    await held;
    await route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  try {
    const deep = new URL(appUrl);
    deep.hash = '#/route/' + encodeURIComponent('tpe:R11411') + '/0';
    await page.goto(deep.href);
    await page.waitForFunction(() => document.getElementById('sheet')?.classList.contains('is-route-loading'), null, { timeout: 60000 });
    await page.waitForFunction(() => window.__tpbus != null, null, { timeout: 60000 });
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => document.getElementById('sheet').hidden, null, { timeout: 5000 });
    await stillInApp(page);
    release();
    await page.waitForFunction(() => !document.getElementById('loading'), null, { timeout: 60000 });
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map', 'the dismissed route does not open once the data is in');
  } finally {
    release();
    await context.close();
  }
}

// Item 1: browser Back closes a wide screen's results dropdown and stays in the app.
async function dropdownBack() {
  const { context, page } = await open(browser, errors, { width: 1280, height: 800 }, { isMobile: false, hasTouch: false });
  try {
    await page.locator('#q').fill('信義敦化');
    await page.locator('#results .search-hit').first().waitFor();
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => document.getElementById('results').hidden, null, { timeout: 5000 });
    await stillInApp(page);
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
  } finally {
    await context.close();
  }
}

// Item 2: Escape closes the ⋯ menu with focus on ⋯ (outside the menu's own key handling) and does not also go back.
async function menuEscape() {
  const { context, page } = await open(browser, errors);
  try {
    await page.locator('#menubtn').click();
    await page.locator('#menu').waitFor({ state: 'visible' });
    await page.locator('#menubtn').focus();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('menu').hidden, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'menubtn', 'focus returns to ⋯');
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
  } finally {
    await context.close();
  }
}

// Item 2: Escape lowers a raised home sheet to peek. Item 3: Escape on the free map then does nothing (it never leaves the page).
async function homeEscapeThenRoot() {
  const { context, page } = await open(browser, errors);
  try {
    await page.locator('#home-handle').click();
    await page.waitForFunction(() => window.__tpbus.homeState.detent === 0, null, { timeout: 5000 });
    await page.locator('#home-handle').focus();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__tpbus.homeState.detent === 1, null, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await stillInApp(page);
    assert.deepEqual(await page.evaluate(() => [window.__tpbus.screen, window.__tpbus.homeState.detent]), ['map', 1]);
  } finally {
    await context.close();
  }
}

/** One Back, each way a rider can ask for it, with focus off the card (it has its own Escape). */
const BACKS = {
  android: page => page.evaluate(() => !window.dispatchEvent(new Event('tpbus:android-back', { cancelable: true }))),
  browser: page => page.evaluate(() => (history.back(), true)),
  escape: async page => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Escape');
    return true;
  },
};
const pinCardOpen = page =>
  page.evaluate(() => {
    const card = document.getElementById('pin-card');
    return !card.hidden && !card.classList.contains('is-leaving');
  });
/** Drop a pin with a right-click: the same long press as a held finger, without a release that a slow machine could read as a tap. */
async function dropPin(page) {
  await page.mouse.click(195, 300, { button: 'right' });
  await page.locator('#pin-card').waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(300); // risen
}

// A dropped pin's card on the free map: each Back closes the card, only the card, and stays in the app. The next one has nothing to close.
async function pinCardBack(way) {
  const { context, page } = await open(browser, errors);
  try {
    await dropPin(page);
    assert.equal(await BACKS[way](page), true, `${way}: the app takes the Back`);
    await page.waitForFunction(() => document.getElementById('pin-card').hidden, null, { timeout: 5000 });
    await stillInApp(page);
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
    if (way === 'android') assert.equal(await BACKS.android(page), false, 'at the root Android leaves the app');
  } finally {
    await context.close();
  }
}

// The card over an open stop: one Back closes the card and keeps the stop, the next leaves the stop.
async function pinCardOverStopBack(way) {
  const { context, page } = await open(browser, errors);
  try {
    await page.waitForFunction(n => window.__tpbus.places.some(p => p.name === n), STOP_A, { timeout: 60000 }); // the data comes in parts
    const stop = await openStop(page);
    await waitSettled(page, 0);
    await dropPin(page);
    await BACKS[way](page);
    await page.waitForFunction(() => document.getElementById('pin-card').hidden, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__tpbus.place?.id), stop, `${way}: the stop stays`);
    await BACKS[way](page);
    await page.waitForFunction(() => window.__tpbus.screen === 'map', null, { timeout: 5000 });
  } finally {
    await context.close();
  }
}

// Holding on after the pin drops, over a stop's marker, and letting go: the card stays and the stop does not open.
async function longHoldOverStop() {
  const { context, page } = await open(browser, errors);
  try {
    await page.waitForFunction(n => window.__tpbus.places.some(p => p.name === n), STOP_A, { timeout: 60000 });
    const at = await page.evaluate(async n => {
      const v = window.__tpbus.view,
        l = window.__tpbus.places.find(p => p.name === n).locations[0];
      v.jumpTo({ center: [l.lon, l.lat], zoom: 17, pitch: 0, bearing: 0 });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      await v.whenIdle(10000);
      return v.project([l.lon, l.lat]);
    }, STOP_A);
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
    await page.locator('#pin-card').waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(1500);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(1000); // past the double-tap wait and a stop's opening
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map', 'the release opened a stop');
    assert.equal(await pinCardOpen(page), true, 'the card stays after the release');
    // The next tap is a tap again: the stop opens and takes the card away.
    await page.touchscreen.tap(at.x, at.y);
    await page.waitForFunction(() => window.__tpbus.screen === 'stop' || !document.getElementById('mapcard').hidden, null, {
      timeout: 5000,
    });
    assert.equal(await pinCardOpen(page), false);
  } finally {
    await context.close();
  }
}

// A menu opened over the card is above it: Back closes the menu first, then the card.
async function menuOverPinCard() {
  const { context, page } = await open(browser, errors);
  try {
    await dropPin(page);
    await page.locator('#menubtn').click();
    await page.locator('#menu').waitFor({ state: 'visible' });
    await BACKS.android(page);
    await page.waitForFunction(() => document.getElementById('menu').hidden, null, { timeout: 5000 });
    assert.equal(await pinCardOpen(page), true, 'the card is still there');
    await BACKS.android(page);
    await page.waitForFunction(() => document.getElementById('pin-card').hidden, null, { timeout: 5000 });
  } finally {
    await context.close();
  }
}

// Android's Back swipe: the page sees a touch begin at the side and then loses it, before Back comes. The menu is still there for Back to
// close, so the app stays. A tap at the side closes the menu as one elsewhere does.
async function menuBackSwipe() {
  const { context, page } = await open(browser, errors);
  try {
    const cdp = await context.newCDPSession(page);
    const touch = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    const { width } = page.viewportSize();
    for (const x of [3, width - 3]) {
      await page.locator('#menubtn').click();
      await page.locator('#menu').waitFor({ state: 'visible' });
      await touch('touchStart', { x, y: 400 });
      await touch('touchCancel');
      await page.waitForTimeout(400); // past the menu's closing
      assert.equal(await page.locator('#menu').isVisible(), true, 'the menu waits for Back');
      await BACKS.android(page);
      await page.waitForFunction(() => document.getElementById('menu').hidden, null, { timeout: 5000 });
      await stillInApp(page);
    }
    await page.locator('#menubtn').click();
    await page.locator('#menu').waitFor({ state: 'visible' });
    await touch('touchStart', { x: 3, y: 400 });
    await touch('touchEnd');
    await page.waitForFunction(() => document.getElementById('menu').hidden, null, { timeout: 5000 });
  } finally {
    await context.close();
  }
}

try {
  await Promise.all(Object.keys(BACKS).map(pinCardBack));
  console.log("Back closes a dropped pin's card and stays in the app (Android, browser, Escape): passed");
  await Promise.all(Object.keys(BACKS).map(pinCardOverStopBack));
  console.log("Back closes a dropped pin's card before the stop under it: passed");
  await longHoldOverStop();
  console.log('a long hold on a stop keeps the pin card when the finger lifts: passed');
  await menuOverPinCard();
  console.log('Back closes the ⋯ menu over a pin card first: passed');
  await routeLoadingBack();
  console.log("browser Back dismisses a route's loading and stays in the app: passed");
  await dropdownBack();
  console.log('browser Back closes the results dropdown: passed');
  await menuBackSwipe();
  console.log("Android's Back swipe closes the open ⋯ menu, not the app: passed");
  await menuEscape();
  console.log('Escape closes the ⋯ menu: passed');
  await homeEscapeThenRoot();
  console.log('Escape lowers a raised home sheet, then does nothing on the free map: passed');
  assert.deepEqual(errors, []);
  assert.deepEqual(offHostRequests, [], 'a fixture flow requested a live data host');
} finally {
  await browser.close();
}
