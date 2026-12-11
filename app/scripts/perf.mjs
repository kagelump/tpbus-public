import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile, readFile, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { HELP, parseOptions } from './perf/options.mjs';
import { installInstrumentation, observeTransition } from './perf/browser.mjs';
import { summarizeSample, summarizeRuns } from './perf/metrics.mjs';

const options = parseOptions();
if (options.help) {
  console.log(HELP);
  process.exit(0);
}
const project = fileURLToPath(new URL('../', import.meta.url));
const dir = resolve(project, options.output);
await mkdir(dir, { recursive: true });
const url = new URL(options.url || 'http://127.0.0.1:4173/');
url.searchParams.set('fixture', '');
url.searchParams.set('tiles', ''); // measure the live base map, as the app draws it
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const samples = [],
  errors = [],
  failedRequests = [];
let server,
  browser,
  environment,
  capabilities = [];

async function startPreview() {
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'], {
    cwd: project,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '',
    failure;
  const collect = chunk => {
    logs = (logs + chunk).slice(-64000);
  };
  server.stdout.on('data', collect);
  server.stderr.on('data', collect);
  server.on('error', error => {
    failure = error;
  });
  for (let i = 0; i < 100; i++) {
    if (failure) throw failure;
    if (server.exitCode !== null) throw Error('Preview failed: ' + logs);
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return;
    } catch {}
    await sleep(100);
  }
  throw Error('Preview did not start; build first with VITE_FIXTURES=1 npm run build (the harness loads ?fixture). ' + logs);
}

async function provenance() {
  const sourceHashes = {};
  for (const path of [
    'src/main.ts',
    'src/app/bootstrap.ts',
    'src/app/bus-feeds.ts',
    'src/app/perf-scenarios.ts',
    'src/core/scene.ts',
    'src/core/theme.ts',
    'src/ui/controller.ts',
    'src/renderer-host/renderer-map-host.ts',
    'src/backends/gl-js/gl-scene.ts',
    'src/backends/gl-js/gl-map-driver.ts',
  ]) {
    sourceHashes[path] = createHash('sha256')
      .update(await readFile(resolve(project, path)))
      .digest('hex');
  }
  let commit = null,
    sourceStatus = null;
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project, encoding: 'utf8' }).trim();
    sourceStatus = execFileSync('git', ['status', '--porcelain', '--', 'src'], { cwd: project, encoding: 'utf8' }).trim();
  } catch {
    /* Source archives may not have Git metadata. */
  }
  return { commit, sourceStatus, sourceHashes, command: process.argv.slice(1), nodeVersion: process.version };
}

async function saveTrace(cdp, stream, path) {
  const file = await open(path, 'w');
  try {
    while (true) {
      const part = await cdp.send('IO.read', { handle: stream });
      await file.writeFile(part.base64Encoded ? Buffer.from(part.data, 'base64') : part.data);
      if (part.eof) break;
    }
  } finally {
    await file.close();
    await cdp.send('IO.close', { handle: stream });
  }
}

try {
  if (!options.url) await startPreview();
  const gpuArgs =
    options.gpu === 'vulkan'
      ? ['--enable-gpu', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--disable-software-rasterizer']
      : options.gpu === 'swiftshader'
        ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        : [];
  browser = await chromium.launch({
    executablePath: options.browser || process.env.CHROME_PATH || undefined,
    headless: !options.headed,
    args: gpuArgs,
  });
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
    deviceScaleFactor: options.dpr,
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(options.timeout);
  if (options.localStyle) {
    const style = await readFile(resolve(project, 'public/style-liberty.json'));
    await page.route('https://tiles.openfreemap.org/styles/liberty', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: style }),
    );
  }
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: options.cpu });
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: options.timeout });
  await page.waitForFunction(() => window.__tpbus?.places?.length && !document.querySelector('#loading'), null, {
    timeout: options.timeout,
  });
  if (options.instrument) capabilities = await page.evaluate(installInstrumentation, options.experiment);
  environment = await page.evaluate(() => {
    const canvas = window.__tpbus.view.gl.getCanvas();
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    const extension = gl?.getExtension('WEBGL_debug_renderer_info');
    return {
      userAgent: navigator.userAgent,
      renderer: extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : null,
      dpr: devicePixelRatio,
    };
  });
  if (options.gpu === 'vulkan' && (!environment.renderer || /swiftshader|llvmpipe|software/i.test(environment.renderer))) {
    throw Error('Hardware Vulkan unavailable; renderer: ' + environment.renderer);
  }
  if (options.gpu === 'swiftshader' && !/swiftshader/i.test(environment.renderer || ''))
    throw Error('SwiftShader unavailable; renderer: ' + environment.renderer);
  console.log('WebGL renderer: ' + (environment.renderer || 'unknown'));

  async function measure(scenario, trigger, selector, iteration, measured, event = 'pointerdown') {
    const cpuProfile = measured && ['cpu', 'both'].includes(options.profile);
    const tracing = measured && ['trace', 'both'].includes(options.profile);
    let traceDone;
    if (cpuProfile) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.start');
    }
    if (tracing) {
      traceDone = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.start', {
        categories:
          'devtools.timeline,v8,blink.user_timing,gpu,cc,viz,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame',
        transferMode: 'ReturnAsStream',
      });
    }
    let result;
    try {
      await page.evaluate(observeTransition, { selector, scenario, event, timeout: options.timeout, observeMs: options.observeMs });
      await trigger();
      await page.waitForFunction(() => window.__perfResult, null, { timeout: options.timeout + 5000, polling: 100 });
      result = await page.evaluate(() => window.__perfResult);
    } finally {
      if (cpuProfile) {
        const { profile } = await cdp.send('Profiler.stop');
        await writeFile(resolve(dir, `${scenario}-${iteration}.cpuprofile`), JSON.stringify(profile));
      }
      if (tracing) {
        await cdp.send('Tracing.end');
        const { stream } = await traceDone;
        await saveTrace(cdp, stream, resolve(dir, `${scenario}-${iteration}.trace.json`));
      }
    }
    if (result.timedOut) throw Error(scenario + ' did not complete its settlement/observation window');
    if (measured) samples.push(summarizeSample({ scenario, iteration, ...result }, options.frameBudgetMs));
  }

  for (let i = -options.warmup; i < options.iterations; i++) {
    const measured = i >= 0,
      iteration = i + 1;
    await page.locator('#q').fill(options.stop);
    await page.locator('#results li').first().waitFor({ state: 'visible' });
    await measure('open', () => page.locator('#results li').first().click(), '#results li', iteration, measured);
    await page.waitForFunction(() => window.__tpbus.result, null, { timeout: options.timeout });
    if (options.screenshot && i === 0) {
      await page.locator('#pname').click();
      await page.screenshot({ path: resolve(dir, 'open.png') });
    }
    if (measured)
      samples.at(-1).place = await page.evaluate(() => ({
        id: window.__tpbus.place.id,
        name: window.__tpbus.place.name,
        locations: window.__tpbus.place.locations.length,
      }));
    const free = await page.evaluate(() => window.__tpbus.ctl.free);
    if (options.scenario === 'all') {
      await page.locator('#handle').focus();
      await measure('expand', () => page.keyboard.press('ArrowUp'), '#handle', iteration, measured, 'keydown');
      await measure('collapse', () => page.keyboard.press('ArrowDown'), '#handle', iteration, measured, 'keydown');
      await measure('close', () => page.locator('#closeplace').click(), '#closeplace', iteration, measured);
    } else {
      await page.locator('#closeplace').click();
      await page.waitForFunction(() => !window.__tpbus.ctl.hasPlace && document.querySelector('#sheet').hidden, null, {
        timeout: options.timeout,
      });
    }
    const restored = await page.evaluate(() => window.__tpbus.view.camera());
    if (
      !free ||
      free.center.some((value, j) => Math.abs(value - restored.center[j]) > 0.00001) ||
      ['zoom', 'pitch', 'bearing'].some(key => Math.abs(free[key] - restored[key]) > 0.001)
    )
      throw Error('Free map camera was not restored');
    if (options.scenario === 'open') await page.waitForTimeout(500);
    console.log(`${measured ? 'run' : 'warmup'} ${measured ? iteration : i + options.warmup + 1}: ${options.scenario} complete`);
  }
  const report = {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    url: url.href,
    options,
    environment,
    browserVersion: browser.version(),
    instrumentationCapabilities: capabilities,
    provenance: await provenance(),
    errors,
    failedRequests,
    summary: summarizeRuns(samples),
    samples,
  };
  await writeFile(resolve(dir, 'results.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report.summary, null, 2));
  console.log('Results: ' + resolve(dir, 'results.json'));
  if (errors.length) {
    console.error('Page errors:', errors);
    process.exitCode = 1;
  }
} finally {
  try {
    await browser?.close();
  } finally {
    server?.kill();
  }
}
