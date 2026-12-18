import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
const { version: packageVersion } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
/** The native gate's OTA bundle (native-e2e/run.mjs) carries a newer version than the app it updates; only in a VITE_NATIVE_E2E=1 build. */
const version = (process.env.VITE_NATIVE_E2E === '1' && process.env.VITE_NATIVE_E2E_APP_VERSION) || packageVersion;
/**
 * Whether this build carries the `?fixture` data (app/fixtures, served as /fixtures through the public/fixtures link): the dev server
 * and the test builds that boot from it (native-e2e's VITE_NATIVE_E2E, perf-ios's VITE_PERF_SCENARIO, and VITE_FIXTURES=1 for the
 * perf harnesses that load a built bundle with `?fixture`). A store, OTA or web build leaves it out and ignores `?fixture`
 * (`__FIXTURES__`), so no user gets the fixture feeds. `env` is what the app's import.meta.env will hold: the shell plus .env files.
 */
const fixturesIn = (command: string, env: Record<string, string | undefined>) =>
  command === 'serve' || env.VITE_NATIVE_E2E === '1' || !!env.VITE_PERF_SCENARIO || env.VITE_FIXTURES === '1';
/** A build without fixtures drops the copy Vite made of public/fixtures. */
const dropFixtures = (keep: boolean) => {
  let outDir = '';
  return {
    name: 'tpbus-drop-fixtures',
    apply: (_: unknown, env: { command: string }) => env.command === 'build' && !keep,
    configResolved(config: any) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      rmSync(resolve(outDir, 'fixtures'), { recursive: true, force: true });
    },
  };
};
/**
 * scripts/places-bench-data.mjs puts ~80 MB of place data in public/places-bench/ for bench builds (VITE_PLACES_BENCH=1); Vite copies
 * public/ into every build, so any other build drops it.
 */
const dropPlacesBench = (keep: boolean) => {
  let outDir = '';
  return {
    name: 'tpbus-drop-places-bench',
    apply: (_: unknown, env: { command: string }) => env.command === 'build' && !keep,
    configResolved(config: any) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      rmSync(resolve(outDir, 'places-bench'), { recursive: true, force: true });
    },
  };
};
/** Dev only: the app POSTs its console output here (src/ui/devlog.ts) so logs from a phone appear in this terminal. */
const deviceLog = () => ({
  name: 'tpbus-device-log',
  configureServer(server: any) {
    server.middlewares.use('/__log', (req: any, res: any) => {
      let body = '';
      req.on('data', (c: any) => {
        body += c;
        if (body.length > 20_000) req.destroy();
      });
      req.on('end', () => {
        try {
          const { level, msg } = JSON.parse(body);
          console.log(`\x1b[36m[device ${level}]\x1b[0m ${String(msg).slice(0, 2000)}`);
        } catch {
          /* ignore */
        }
        res.statusCode = 204;
        res.end();
      });
    });
    // The trusted clock (#263) on the dev server: the New Taipei proxy's `GET /ntpc/time` stand-in (src/config.ts TRUSTED_TIME_URL), so
    // `?fixture` asks no other host and a browser flow can fake a fast page clock against this machine's.
    server.middlewares.use('/ntpc/time', (_req: any, res: any) => {
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify({ now: Date.now() }));
    });
  },
});
/** Dev only: route the Vite client's automatic reloads through globalThis.__tpbusHoldReload, so the app on a phone can show a
 *  Refresh button instead of restarting each time it returns from the background (src/ui/dev-reload.ts). */
const holdReload = () => ({
  name: 'tpbus-hold-reload',
  apply: 'serve' as const,
  transform(code: string, id: string) {
    if (!id.includes('/vite/dist/client/client.mjs')) return;
    const hook = (why: string) => `(globalThis.__tpbusHoldReload?.(${JSON.stringify(why)}) || location.reload());`;
    let found = 0;
    const out = code
      .replace(/(setTimeout\(\(\) => \{\s*)location\.reload\(\);/, (_m, pre: string) => (found++, pre + hook('edit')))
      .replace(
        /(await waitForSuccessfulPing\(url\.href\);\s*)location\.reload\(\);/,
        (_m, pre: string) => (found++, pre + hook('reconnect')),
      );
    if (found !== 2) console.warn(`[tpbus-hold-reload] matched ${found} of 2 reload calls in the Vite client: it may still auto-reload`);
    return out;
  },
});
const APP_DIR = fileURLToPath(new URL('.', import.meta.url));
const PREDICTORS = {
  // eslint-disable-next-line tpbus/predictor-boundary -- defines the @tpbus/predictor alias; predictorModule falls back to the reference where this is absent
  production: fileURLToPath(new URL('./src/prediction-production/index.ts', import.meta.url)),
  reference: fileURLToPath(new URL('./src/core/prediction/reference/index.ts', import.meta.url)),
};
/** TPBUS_PREDICTOR: `reference`, `production` or a module path from app/; unset, the production predictor where this checkout has it. */
function predictorModule(name = process.env.TPBUS_PREDICTOR): string {
  if (name) {
    const path = name === 'reference' || name === 'production' ? PREDICTORS[name] : resolve(APP_DIR, name);
    if (!existsSync(path)) throw new Error(`TPBUS_PREDICTOR=${name}: no predictor module at ${path}`);
    return path;
  }
  return existsSync(PREDICTORS.production) ? PREDICTORS.production : PREDICTORS.reference;
}
/**
 * Whether the build takes over-the-air bundles (src/config.ts OTA_ENABLED): `VITE_OTA=1` or `0` says so; unset, only a checkout that
 * publishes them (scripts/ota-publish.mjs, not in the public app repo), so a fork's build is never replaced by the official bundle.
 */
const otaIn = (env: Record<string, string | undefined>) =>
  env.VITE_OTA ? env.VITE_OTA === '1' : existsSync(new URL('./scripts/ota-publish.mjs', import.meta.url));

export default defineConfig(({ command, mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env };
  const fixtures = fixturesIn(command, env);
  return {
    define: {
      __APP_VERSION__: JSON.stringify(version),
      __FIXTURES__: JSON.stringify(fixtures),
      // The public app repo has no bundled label fonts: there every glyph range comes from OpenFreeMap.
      __BUNDLED_GLYPHS__: JSON.stringify(existsSync(new URL('./public/map/fonts', import.meta.url))),
      __OTA__: JSON.stringify(otaIn(env)),
    },
    plugins: [deviceLog(), holdReload(), dropFixtures(fixtures), dropPlacesBench(env.VITE_PLACES_BENCH === '1')],
    // The predictor this build has (predictorModule): production where present, else the public reference; any module with the same
    // `createPredictor` (src/app/predictor.ts is its one importer). tsconfig.json's `paths` must name the same default.
    resolve: {
      alias: { '@tpbus/predictor': predictorModule() },
    },
    worker: { format: 'es' },
    server: {
      host: true,
      port: 5180,
      // Keelung eBus sends no CORS headers: on the dev server a browser reaches it through this proxy (src/platform/kl-transport.ts);
      // the native app asks it directly, and a web build does not ask it at all.
      proxy: {
        '/__kl': { target: 'https://ebus.klcba.gov.tw', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/__kl/, '') },
        '/__tn': { target: 'https://2384.tainan.gov.tw', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/__tn/, '') },
        '/__ty': { target: 'https://tao.ibus.lhy.com.tw', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/__ty/, '') },
        '/__hz': { target: 'https://hisatisfy.hccg.gov.tw', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/__hz/, '') },
        '/__hq': { target: 'https://ibus.hsinchu.gov.tw', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/__hq/, '') },
        '/__yl': { target: 'https://ebus.yunlin.gov.tw', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/__yl/, '') },
        '/__tc': { target: 'https://citybus.taichung.gov.tw', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/__tc/, '') },
        '/__tb': { target: 'https://www.taiwanbus.tw', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/__tb/, '') },
      },
    },
    // TPBUS_SOURCEMAPS=1 (set only by the private release scripts): source maps beside the bundle, with no sourceMappingURL comment.
    // Those scripts inject PostHog chunk IDs, upload the maps and delete them before the bundle ships (store build or OTA zip), so a
    // crash's frames resolve in PostHog error tracking. Every other build (dev, CI, the web deploy) makes no maps.
    build: { target: 'es2022', sourcemap: process.env.TPBUS_SOURCEMAPS === '1' ? 'hidden' : false },
    test: {
      include: ['tests/**/*.test.ts'],
      // `npm run coverage`. coverage-final.json is also what `npm run e2e:coverage` merges its browser-flow lines into.
      coverage: {
        provider: 'v8',
        include: ['src/**/*.ts'],
        exclude: ['src/**/*.d.ts'],
        reporter: ['text-summary', 'json', 'json-summary', 'html'],
        reportsDirectory: 'coverage',
      },
    },
  } as any;
});
