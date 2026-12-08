// An OTA bundle that needs a newer native binary is held back, and the home sheet says a store update brings it (renderer contract
// §19, D6). The page runs the real OTA check (src/ota.ts otaAppReady) as a device with a given platform and native version, on the dev
// build's stand-in for the updater plugin (`?ota-native=<platform>:<x.y.z>&ota-key=<hex>`, src/app/dev-ota.ts), against a manifest this
// flow signs with its own key and serves at the OTA host. Checked:
// Android, the platform whose installs take OTA bundles (the check itself does not depend on the platform):
// - Android 1.1.0, a bundle needing 1.2.0: the bundle is never fetched; the note shows in Chinese with the Google Play link and 稍後;
//   稍後 puts it away, and it stays away after a reload.
// - Android 1.1.0, in English: the same note in English; once the binary is 1.2.0 (the store update) it is gone.
// - Positive control, Android 1.2.0: the same signed manifest's bundle is fetched, and no note shows.
//   node e2e/ota-hold-back.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { manifestPayload } from '../src/ota-payload.mjs';

const PLAY_STORE = 'https://play.google.com/store/apps/details?id=org.hinoka.tpbus';

const outDir = new URL('out/', import.meta.url);
fs.mkdirSync(outDir, { recursive: true });
const base = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const keyHex = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
// A bundle newer than the running one (the dev server's package.json version), needing native 1.2.0.
const appVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const bundleVersion = `${Number(appVersion.split('.')[0]) + 1}.0.0`;
/** The signed manifest, its bundle at `otaBase` (src/config.ts OTA_BASE, read from the page's own request, so it is kept in one place). */
const manifestAt = otaBase => {
  const unsigned = {
    version: bundleVersion,
    url: `${otaBase}/bundles/${bundleVersion}.zip`,
    sha256: 'a'.repeat(64),
    minNativeVersion: '1.2.0',
  };
  return { ...unsigned, signature: sign(null, Buffer.from(manifestPayload(unsigned)), privateKey).toString('hex') };
};

const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});

/** A phone-sized context whose OTA host serves the signed manifest and counts manifest and bundle requests. */
async function device(locale) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale });
  const hits = { manifest: 0, bundle: 0 };
  await ctx.route('**/ota/production/manifest.json', route => {
    hits.manifest++;
    const otaBase = route
      .request()
      .url()
      .replace(/\/production\/manifest\.json$/, '');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(manifestAt(otaBase)) });
  });
  await ctx.route('**/ota/bundles/**', route => {
    hits.bundle++;
    return route.fulfill({ status: 200, contentType: 'application/zip', body: 'zip' });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const open = async native => {
    const url = new URL(base.href);
    url.search = '';
    url.searchParams.set('fixture', '');
    url.searchParams.set('ota-native', native);
    url.searchParams.set('ota-key', keyHex);
    await page.goto(url.href);
    await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  };
  return { ctx, page, hits, errors, open };
}
const note = page => page.locator('#home-glance .home-update');
/**
 * Before asserting the note is absent: the home sheet has painted (its glance ends with .home-peek-end, and the note comes first in
 * it), and two more frames have passed, by which time the note's stored-record read (one getBuiltinVersion round trip) has painted.
 */
const homePainted = async page => {
  await page.waitForSelector('#home-glance .home-peek-end', { state: 'attached', timeout: 30000 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
};
/** The check runs once the stop data is on the map; it is done once the manifest was answered and the page painted after it. */
const settled = async (page, hits) => {
  const t0 = Date.now();
  while (hits.manifest === 0) {
    if (Date.now() - t0 > 30000) throw new Error('the OTA check never asked for the manifest');
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(500);
};

try {
  // Android 1.1.0, Chinese: held back, the note with Google Play and 稍後.
  {
    const d = await device('zh-TW');
    await d.open('android:1.1.0');
    await note(d.page).waitFor({ state: 'visible', timeout: 30000 });
    assert.equal(d.hits.manifest, 1, 'one manifest check');
    assert.equal(d.hits.bundle, 0, 'a bundle needing a newer binary is never downloaded');
    const text = await note(d.page).innerText();
    assert.match(text, /新版本需要更新 App/);
    assert.match(text, /請到 Google Play 更新搭巴啦！，目前的版本仍可使用/);
    assert.equal(await note(d.page).getAttribute('role'), 'note');
    const link = note(d.page).locator('a.hn-btn');
    assert.equal(await link.getAttribute('href'), PLAY_STORE);
    assert.equal((await link.innerText()).trim(), '更新');
    const later = note(d.page).locator('[data-home-action="dismiss-update"]');
    assert.equal((await later.innerText()).trim(), '稍後');
    await d.page.screenshot({ path: new URL('ota-hold-back-zh.png', outDir).pathname });
    await later.click();
    await note(d.page).waitFor({ state: 'detached', timeout: 5000 });
    // A reload (the check is not due again for hours): still put away, still not downloaded.
    await d.open('android:1.1.0');
    await homePainted(d.page);
    assert.equal(await note(d.page).count(), 0, 'a dismissed note stays away');
    assert.equal(d.hits.manifest, 1, 'no second check within the interval: the note comes from the stored record');
    assert.equal(d.hits.bundle, 0);
    assert.deepEqual(d.errors, []);
    await d.ctx.close();
  }
  // Android 1.1.0, English: the same note; the store update (native 1.2.0) puts the note away for good.
  {
    const d = await device('en-US');
    await d.open('android:1.1.0');
    await note(d.page).waitFor({ state: 'visible', timeout: 30000 });
    assert.equal(d.hits.bundle, 0, 'a bundle needing a newer binary is never downloaded');
    const text = await note(d.page).innerText();
    assert.match(text, /A new version needs an app update/);
    assert.match(text, /Update the app in Google Play; this version keeps working/);
    assert.equal(await note(d.page).locator('a.hn-btn').getAttribute('href'), PLAY_STORE);
    assert.equal((await note(d.page).locator('a.hn-btn').innerText()).trim(), 'Update');
    assert.equal((await note(d.page).locator('[data-home-action="dismiss-update"]').innerText()).trim(), 'Later');
    await d.page.screenshot({ path: new URL('ota-hold-back-en.png', outDir).pathname });
    await d.open('android:1.2.0');
    await homePainted(d.page);
    assert.equal(await note(d.page).count(), 0, 'the binary the bundle needs has no note');
    assert.equal(d.hits.manifest, 1, 'the record is spent by the binary, not by a new check');
    assert.deepEqual(d.errors, []);
    await d.ctx.close();
  }
  // Positive control: the same manifest on Android 1.2.0 is taken (its bundle fetched), with no note.
  {
    const d = await device('zh-TW');
    await d.open('android:1.2.0');
    await settled(d.page, d.hits);
    const t0 = Date.now();
    while (d.hits.bundle === 0 && Date.now() - t0 < 10000) await d.page.waitForTimeout(100);
    assert.equal(d.hits.bundle, 1, 'a bundle this binary can run is downloaded');
    await homePainted(d.page);
    assert.equal(await note(d.page).count(), 0);
    assert.deepEqual(d.errors, []);
    await d.ctx.close();
  }
  console.log('ota-hold-back: ok');
} finally {
  await browser.close();
}
