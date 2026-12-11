// Repo-wide ESLint (flat config). Run from the repo root: `npm run lint`.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { exportGlobRe } from './scripts/lib.mjs';

/** What git ignores (every .gitignore, plus .git/info/exclude), as ESLint ignore globs. Flat config does not read .gitignore, unlike
 *  Prettier and Ruff, so without this `eslint .` lints scratch scripts such as app/perf-results/ and generated types such as proxy/.cloudflare/. */
function gitIgnored() {
  try {
    const out = execFileSync('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out
      .split('\0')
      .filter(Boolean)
      .map(p => p.replace(/[*?[\]{}()!\\]/g, '\\$&'))
      .map(p => (p.endsWith('/') ? `${p}**` : p));
  } catch {
    return []; // not a git checkout: the static list below still applies
  }
}

/** sim/ (fakes, replay) is for tests, e2e and dev wiring: production code reaches it only through the composition root (src/app/). */
const NO_SIM = {
  // `../sim`, `../../sim/…`: src/sim seen from a subdirectory. A `../sim` inside core/ would match too; core/predictor/sim/ (the
  // predictor's own lane model) is reached as `./sim/…` from core/predictor/, which this does not match.
  regex: '(?:^|/)\\.\\./sim(?:/|$)',
  message: 'sim/ is for tests and the composition root (src/app/) only; take the port instead.',
};
/** `./sim` from a file at the top of app/src (main.ts and its neighbours). */
const NO_SIM_FROM_ROOT = { ...NO_SIM, regex: '^\\./sim(?:/|$)' };
/** src/app/ is the composition root: it imports everything, and only main.ts (beside it) imports it. */
const NO_APP = {
  regex: '(?:^|/)\\.\\./app(?:/|$)',
  message: 'Only main.ts imports src/app/ (the composition root); take what you need as a dependency instead.',
};
/** `./app` from the other files at the top of app/src (main.ts may). */
const NO_APP_FROM_ROOT = { ...NO_APP, regex: '^\\./app(?:/|$)' };
/** The directories with their own import rules below; the catch-all sim/ rule skips them (each repeats NO_SIM in its own list). */
const RESTRICTED_DIRS = [
  'app/src/core/**',
  'app/src/{analytics,measurement,observability}/**',
  'app/src/presentation/**',
  'app/src/renderer-host/**',
  'app/src/renderer-api/**',
  'app/src/ui/{cards,tabs,nearby,search,route-detail}.ts',
  'app/src/ports/**',
  'app/src/services/**',
  'app/src/shell/**',
  'app/src/features/**',
  'app/src/platform/**',
  'app/src/sim/**',
  'app/src/app/**',
];

/** An app/src block: no sim/ (static or dynamic import), plus `patterns`. One block per file set: a later block's rule replaces an earlier one's. */
function appSrcBlock(files, { ignores = [], patterns = [], syntax = [] } = {}) {
  return {
    files,
    ignores,
    rules: {
      'no-restricted-imports': ['error', { patterns: [NO_SIM, NO_SIM_FROM_ROOT, NO_APP, ...patterns] }],
      // A dev-only lazy import is the likely way sim/ would leak into a production module: catch import('…/sim') too.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^(?:\\.\\.\\/)+sim(?:\\/|$)|^\\.\\/sim(?:\\/|$)/]',
          message: NO_SIM.message,
        },
        { selector: 'ImportExpression[source.value=/(?:^|\\/)\\.\\.\\/app(?:\\/|$)/]', message: NO_APP.message },
        { selector: 'TSImportType[argument.literal.value=/(?:^|\\/)\\.\\.\\/app(?:\\/|$)/]', message: NO_APP.message },
        ...syntax,
        // The extra patterns hold for `import('…')` and `import('…').Type` too, not only static imports.
        ...patterns.flatMap(({ regex, message }) => {
          const re = regex.replace(/\//g, '\\/');
          return [
            { selector: `ImportExpression[source.value=/${re}/]`, message },
            { selector: `TSImportType[argument.literal.value=/${re}/]`, message },
          ];
        }),
      ],
    },
  };
}

/**
 * The map hosts (the GL JS backend and RendererMapHost in renderer-host/) take the map intent as scene writes and draw the
 * scene channels (step 3.4i). The rules that turn a write into the scene's inputs (the place index, the home marks' colours, what a place
 * change clears) live once, in presentation/scene-input-rules.ts behind `applySceneWrite`, as the deleted map intent sink's did: a host
 * that imported them could grow its own copy of the policy again.
 */
const NO_SCENE_INPUT_RULES = {
  regex: '(?:^|/)presentation/scene-input-rules(?:[.]ts)?$|(?:^|/)app/map-intent-sink(?:[.]ts)?$',
  message:
    'Map hosts take scene writes through applySceneWrite (presentation/scene-channels) and draw the channels; they do not apply the scene input rules themselves.',
};
/** What features/ may not import (docs/architecture/app-shell.md#anatomy-of-a-feature-module). */
const FEATURES_PATTERN = {
  regex:
    '(?:^|/)(?:backends|platform|adapters|renderers|data)(?:/|$)|(?:^|/)(?:main|ota)(?:[.]ts)?$|^(?:@(?:capacitor|capgo|ionic|maplibre)/|(?:maplibre-gl|mapbox-gl|deck[.]gl)(?:/|$))',
  message:
    'features/ take services, ports and callbacks in their Deps, never a backend, platform code, an adapter, OTA, data/, an SDK or main.ts.',
};
/**
 * Step 3.6a: the GL JS backend (backends/gl-js/: the GL drawing, GlScene, and the GlMapDriver over MapLibre) is built by src/app/platform.ts
 * only. Since step 3.7 deleted MapAdapter, the app root (src/app/bootstrap.ts, main.ts until step 6.4) and ui/ may only name its
 * types (`import type`). Everything else refuses the directory outright (`NO_GL_BACKEND`, and the `backends` in CORE_PATTERNS, FEATURES_PATTERN and the shell/, platform/ and sim/ rules), but for the listed exceptions: features/follow's types of
 * the GL bus and signal layers it drives (`FOLLOW_FEATURES_PATTERN`; the layers stay in the backend, owner decision 2026-12-08), and the
 * value imports the app root and ui/view-hook.ts make, each with an eslint-disable comment saying so. The rest of src/app/ is not restricted.
 */
const GL_BACKEND_MESSAGE =
  'Only src/app/ builds the GL JS backend (backends/gl-js/); src/app/bootstrap.ts and ui/ may name its types only.';
const NO_GL_BACKEND = { regex: '(?:^|/)backends/gl-js(?:/|$)', message: GL_BACKEND_MESSAGE };
const GL_BACKEND_VALUES = {
  selector:
    ":matches(ImportDeclaration[importKind!='type'], ExportNamedDeclaration[exportKind!='type'], ExportAllDeclaration, ImportExpression)[source.value=/(?:^|\\/)backends\\/gl-js(?:\\/|$)/]",
  message: GL_BACKEND_MESSAGE,
};
/**
 * features/follow: FEATURES_PATTERN, but for the GL bus and signal layers, whose types its `FollowMap` names (the app root hands it the
 * host's `buses` and `signals`). Step 3.6d deleted the GL Smart Follow loop, and with it `map-rebuild`.
 */
const FOLLOW_FEATURES_PATTERN = {
  regex:
    '(?:^|/)(?:backends(?!/gl-js/(?:bus-layer|signal-layer)$)|platform|adapters|renderers|data)(?:/|$)|(?:^|/)(?:main|ota)(?:[.]ts)?$|^(?:@(?:capacitor|capgo|ionic|maplibre)/|(?:maplibre-gl|mapbox-gl|deck[.]gl)(?:/|$))',
  message: FEATURES_PATTERN.message,
};
/**
 * The app root (src/app/bootstrap.ts) and features/ move the camera through the camera director (presentation/camera-director, step
 * 3.5b): `cameraDirector.request` with an intent, `cameraDirector.stop`, never the map's own camera calls. The move methods (`jumpTo`, `easeTo`, `flyTo`, `panTo`, …) are
 * refused on any object, so an alias of the map, a cast or a computed key does not get past it; `stopCamera` and `animateCamera` are
 * refused on the map host (`mapHost`, step 3.7); `stop`, a common name (`launch.stop()`, `poller?.stop()`), is refused on `*.map` (bare, behind `!` or a cast, or computed) and on an object named `m` or `map`, the names an
 * alias of the map takes. The one listed exception: the app root's dev perf hooks (startPerfScenarios, src/app/perf-scenarios.ts, which the
 * app root's block below covers, with the other parts moved out of it), which measure the raw map call and say so with an eslint-disable comment. The scene camera's moves (step 3.5c) are refused below, follow included since step 3.6d (its ride
 * camera is the renderer's fit per leg, `FollowRideCamera.fitRide`). `setInteractive` (step 3.5d) is refused on any object.
 */
const CAMERA_MOVE_METHODS =
  'jumpTo|easeTo|flyTo|panTo|panBy|zoomTo|zoomIn|zoomOut|rotateTo|resetNorth|resetNorthPitch|snapToNorth|fitBounds|fitScreenCoordinates|setCenter|setZoom|setBearing|setPitch';
const NO_DIRECT_CAMERA_MESSAGE =
  'Move the camera with cameraDirector.request(intent) or cameraDirector.stop() (presentation/camera-director), not the map.';
const NO_DIRECT_CAMERA = [
  {
    selector: `CallExpression[callee.type='MemberExpression']:matches([callee.property.name=/^(?:${CAMERA_MOVE_METHODS})$/], [callee.computed=true][callee.property.value=/^(?:${CAMERA_MOVE_METHODS})$/])`,
    message: NO_DIRECT_CAMERA_MESSAGE,
  },
  {
    selector:
      "CallExpression[callee.type='MemberExpression']:matches([callee.property.name='stop'], [callee.computed=true][callee.property.value='stop']):matches([callee.object.property.name='map'], [callee.object.expression.property.name='map'], [callee.object.property.value='map'], [callee.object.name=/^(?:m|map)$/])",
    message: NO_DIRECT_CAMERA_MESSAGE,
  },
  {
    // Step 3.7: the host's own camera commands are the director port's (RendererMapHost behind SceneCameraPort) and the controller's.
    selector:
      "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(?:stopCamera|animateCamera)$/]:matches([callee.object.name=/^(?:mapHost|rendererHost)$/], [callee.object.expression.name=/^(?:mapHost|rendererHost)$/])",
    message: NO_DIRECT_CAMERA_MESSAGE,
  },
  {
    // Step 3.5d: whether the map takes gestures is the director's too (`cameraDirector.interactive`), applied by each host's port.
    selector:
      "CallExpression[callee.type='MemberExpression']:matches([callee.property.name='setInteractive'], [callee.computed=true][callee.property.value='setInteractive'])",
    message: "Switch the map's gestures with cameraDirector.interactive(on) (presentation/camera-director), not the map host.",
  },
];
/**
 * Step 3.5c: the scene camera's moves too. The controller's eases and the host's route-motion stop are the camera port's to call
 * (ui/scene-camera-port), so the app root and features/ ask the director: a scene `fit`, `anchor` or `open`, `stop('gesture')`,
 * `stop('scene')`. Refused on any object, like the map's move methods. features/follow too since step 3.6d (its ride end is a `restore`
 * fit, a ride's start `stop('gesture')`).
 */
const SCENE_CAMERA_METHODS = 'easeCameraFrom|moveTarget|enterStop|cancelCameraAnimation|stopRouteMotion';
/**
 * Step 3.5d: MapLibre's gesture handlers (`map.dragPan.disable()`, …) are switched by the host's port, behind
 * `cameraDirector.interactive`. Their switches (`enable`, `disable`, `enableRotation`, `disableRotation`) are refused on any object, like
 * the camera's move methods, so a loop over the handlers or an alias of one does not get past it; the app root and features/ call no other
 * `enable`/`disable`. Step 3.5e: features/follow too, whose ride gesture policy (zoom about the bus, no rotation) is the director's
 * `rideGestures(on)`, so the rule covers it.
 */
const GESTURE_SWITCHES = 'enable|disable|enableRotation|disableRotation';
const NO_GESTURE_SWITCHES = {
  selector: `CallExpression[callee.type='MemberExpression']:matches([callee.property.name=/^(?:${GESTURE_SWITCHES})$/], [callee.computed=true][callee.property.value=/^(?:${GESTURE_SWITCHES})$/])`,
  message:
    "Switch the map's gestures with cameraDirector.interactive(on) or rideGestures(on) (presentation/camera-director), not MapLibre's handlers.",
};
const NO_DIRECT_SCENE_CAMERA = [
  ...NO_DIRECT_CAMERA,
  {
    selector: `CallExpression[callee.type='MemberExpression']:matches([callee.property.name=/^(?:${SCENE_CAMERA_METHODS})$/], [callee.computed=true][callee.property.value=/^(?:${SCENE_CAMERA_METHODS})$/])`,
    message:
      "Move the open place's camera with cameraDirector.request(sceneFit/sceneAnchor/open) and end it with cameraDirector.stop(scope), not the controller or the map host.",
  },
  NO_GESTURE_SWITCHES,
];
/** What pure code (core/, presentation/, renderer-api/, the pure ui/ renderers) may not import. */
const CORE_PATTERNS = [
  {
    regex: '^(?:@(?:capacitor|capgo|ionic|maplibre)/|(?:maplibre-gl|mapbox-gl|deck[.]gl)(?:/|$))',
    message: 'Keep platform and map SDK dependencies in their adapters.',
  },
  {
    regex: '^(?:@(?:posthog|sentry|firebase|react-native-firebase)/|(?:posthog-js|posthog-node|posthog-react-native|firebase)(?:/|$))',
    message: 'Keep analytics and diagnostics SDKs in platform adapters.',
  },
  {
    regex:
      '(?:^|/)(?:ui|data|renderers|renderer-backends|renderer-host|backends)/|(?:^|/)(?:main|ota)(?:[.][cm]?ts)?$|^\\./(?:map-|bus-layer|stop-layer|signal-layer|native-map/)',
    message: 'Use renderer-api instead of importing renderer implementations.',
  },
  NO_SIM,
  NO_APP,
];
/**
 * The predictor boundary (split step P.10): the production predictor is private, so nothing the public app repo ships may import
 * it. Public code types against core/prediction/contract and gets the build's predictor through the `@tpbus/predictor` alias
 * (src/app/predictor.ts). Only the predictor itself, its loaders, the tests scripts/public-export.json excludes and the exceptions
 * below may import it.
 */
/** The private predictor: what public code may not import. */
const PREDICTOR_PRIVATE = [
  'app/src/core/predictor/**',
  'app/src/prediction-production/**',
  'app/src/data/dwell.ts',
  'app/src/data/progress.ts',
  'app/src/data/signals.ts',
  'app/src/data/sim-priors.ts',
];
/**
 * Files outside that set that may still import the predictor, each with why. Every one must be private too (excluded from the
 * export, checked below). Keep this short: the fix is nearly always to move the code behind the boundary (prediction-production/, an
 * excluded test) or to type it against core/prediction/contract. One public line is exempt in place, with an eslint-disable comment:
 * app/vite.config.ts names prediction-production/index.ts to define the `@tpbus/predictor` alias (it falls back to the reference
 * predictor where that file is absent, as in the public repo).
 */
const PREDICTOR_BOUNDARY_EXCEPTIONS = [
  // The offline bus-simulator research builds on the predictor's lane model and motion/dwell/progress models; not shipped, not exported.
  'app/research/**',
  // Offline pipelines that train or evaluate the production models (stop dwell, progress model, predictor accuracy); they need the
  // models themselves, and their outputs (the model JSON in app/public/geo/) are private too.
  'app/scripts/build-stop-dwell.mjs',
  'app/scripts/eval-predictor.ts',
  'app/scripts/eval-view.ts',
  'app/scripts/train-progress-model.ts',
];
/**
 * scripts/public-export.json is itself private: in the public app repo it is absent, and so are the private files and excluded tests,
 * so there the rule simply holds for every file. Here, the private set and the exceptions must all be excluded from the export, which
 * keeps the rule and the export in step.
 */
const exportConfigPath = join(import.meta.dirname, 'scripts/public-export.json');
const exportConfig = existsSync(exportConfigPath) ? JSON.parse(readFileSync(exportConfigPath, 'utf8')) : {};
const exportExcludeRe = (exportConfig.exclude ?? []).map(exportGlobRe);
/** `keep` wins over `exclude` in the export, so a kept file is public whatever excludes it. */
const exportKeepRe = (exportConfig.keep ?? []).map(exportGlobRe);
const exported = rel => exportKeepRe.some(re => re.test(rel)) || !exportExcludeRe.some(re => re.test(rel));
if (existsSync(exportConfigPath))
  for (const g of [...PREDICTOR_PRIVATE, ...PREDICTOR_BOUNDARY_EXCEPTIONS]) {
    // A path the glob matches (`**` and `*` filled in), read the way the export reads its exclude list.
    const sample = g.replace(/\*\*/g, 'x/y').replace(/\*/g, 'x');
    if (exported(sample)) throw new Error(`eslint.config.js: ${g} may import the predictor, so scripts/public-export.json must exclude it`);
  }
const predictorPrivateRe = PREDICTOR_PRIVATE.map(exportGlobRe);
/** The files that may import the predictor: the private set, the tests the export leaves out, and the exceptions. */
const predictorImporterRe = [
  ...PREDICTOR_PRIVATE,
  ...(exportConfig.exclude ?? []).filter(g => g.startsWith('app/tests/')),
  ...PREDICTOR_BOUNDARY_EXCEPTIONS,
].map(exportGlobRe);
const mayImportPredictor = rel => !exportKeepRe.some(re => re.test(rel)) && predictorImporterRe.some(re => re.test(rel));
/** The build's predictor (vite.config.ts `predictorModule`): production here, the reference in the public repo. One public importer. */
const PREDICTOR_ALIAS = /^@tpbus\/predictor(?:\/|$)/;
const PREDICTOR_ALIAS_IMPORTER = 'app/src/app/predictor.ts';
/** Whether a resolved import lands in the private predictor; an extensionless path also counts as its .ts file (resolveSpecifier). */
const isPredictorTarget = rel => [rel, `${rel.replace(/\.(?:[cm]?[jt]s)$/, '')}.ts`].some(r => predictorPrivateRe.some(re => re.test(r)));
/** The repo-relative module a specifier names, or null for a package. Tries the file as written, then with .ts/.js, then as a folder. */
function resolveSpecifier(fromFile, spec) {
  if (!spec.startsWith('.') && !spec.startsWith('/')) return null;
  // Vite's `?raw`, `?url`, `?worker` and a `#hash` name the same file.
  const abs = resolve(dirname(fromFile), spec.replace(/[?#].*$/, ''));
  const base = abs.replace(/\.(?:[cm]?js|[cm]?ts)$/, '');
  const candidates = [abs, `${base}.ts`, `${base}.mts`, `${base}.js`, `${base}.mjs`, join(abs, 'index.ts'), join(abs, 'index.js')];
  const hit = candidates.find(c => existsSync(c) && statSync(c).isFile()) ?? abs;
  return relative(import.meta.dirname, hit)
    .split(sep)
    .join('/');
}
const predictorBoundary = {
  meta: {
    type: 'problem',
    docs: { description: 'Public code never imports the private production predictor.' },
    schema: [],
    messages: {
      alias:
        "`@tpbus/predictor` is the build's predictor, production here and the reference in the public repo: only src/app/predictor.ts imports it; take the factory as a dependency, typed against core/prediction/contract.",
      private:
        '{{target}} is the private production predictor: public code types against core/prediction/contract and gets the predictor through `@tpbus/predictor`. Move this code behind the boundary (prediction-production/, or a test scripts/public-export.json excludes).',
    },
  },
  create(context) {
    const file = context.filename;
    const rel = relative(import.meta.dirname, file)
      .split(sep)
      .join('/');
    if (mayImportPredictor(rel)) return {};
    const check = (node, source) => {
      if (source?.type === 'ArrayExpression') return source.elements.forEach(e => check(node, e));
      if (!source || source.type !== 'Literal' || typeof source.value !== 'string') return;
      if (PREDICTOR_ALIAS.test(source.value)) {
        if (rel !== PREDICTOR_ALIAS_IMPORTER) context.report({ node: source, messageId: 'alias' });
        return;
      }
      const target = resolveSpecifier(file, source.value);
      if (target && isPredictorTarget(target)) context.report({ node: source, messageId: 'private', data: { target } });
    };
    // vi.mock / vi.doMock / vi.importActual / vi.importMock / require: a test that mocks or loads the predictor depends on it too.
    const CALLS = /^(?:require|mock|doMock|unmock|importActual|importMock)$/;
    const isImportMeta = o => o?.type === 'MetaProperty' && o.meta.name === 'import' && o.property.name === 'meta';
    return {
      ImportDeclaration: n => check(n, n.source),
      ExportNamedDeclaration: n => check(n, n.source),
      ExportAllDeclaration: n => check(n, n.source),
      ImportExpression: n => check(n, n.source),
      TSImportType: n => check(n, n.argument?.literal ?? n.argument),
      TSExternalModuleReference: n => check(n, n.expression),
      CallExpression: n => {
        const callee = n.callee.type === 'MemberExpression' ? n.callee.property : n.callee;
        if (callee.type === 'Identifier' && CALLS.test(callee.name)) check(n, n.arguments[0]);
        // require.resolve('…') and import.meta.glob('…' or ['…']).
        else if (n.callee.type === 'MemberExpression' && callee.type === 'Identifier') {
          const obj = n.callee.object;
          if (
            (callee.name === 'resolve' && obj.type === 'Identifier' && obj.name === 'require') ||
            (callee.name === 'glob' && isImportMeta(obj))
          )
            check(n, n.arguments[0]);
        }
      },
      // new URL('…', import.meta.url): Vite bundles the file it names.
      NewExpression: n => {
        const [spec, base] = n.arguments;
        if (n.callee.type === 'Identifier' && n.callee.name === 'URL' && base?.type === 'MemberExpression' && isImportMeta(base.object))
          check(n, spec);
      },
    };
  },
};

/** The prediction contract and the geometry it shares stand alone: the production predictor goes private at the split. */
const NO_PREDICTOR = {
  regex: '(?:^|/)predictor(?:/|$)',
  message: 'core/prediction/ and core/geometry/ are public; they never import the production predictor (core/predictor/).',
};

export default tseslint.config(
  {
    ignores: [
      ...gitIgnored(),
      '**/ios/App/App/public/**', // Capacitor's copy of a built web app (any project, e.g. a local spike), not source
      '**/android/app/src/main/assets/public/**',
      '**/node_modules/**',
      '**/dist/**',
      '**/.wrangler/**',
      '**/.venv/**',
      'app/android/**',
      'app/ios/**',
      'app/public/**',
      'app/data/**',
      'app/e2e/out/**',
      'app/native-e2e/out/**',
      'app/research/simulation/viz/**',
      'site/public/**',
      'prototype/**', // static HTML sketches, not maintained code
      'docs/**',
      'research/**',
      'observatory/**',
      'store/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.browser, ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // House style uses `cond && doThing()` and ternary statements.
      '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
      // Prefix with _ to mark an intentionally unused binding.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true },
      ],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-irregular-whitespace': ['error', { skipComments: true, skipStrings: true, skipTemplates: true, skipRegExps: true }],
      // App code: `any` is allowed but flagged so new code reaches for real types.
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: [
      'app/src/core/**/*.ts',
      'app/src/{analytics,measurement,observability}/**/*.ts',
      'app/src/presentation/**/*.ts',
      'app/src/renderer-api/**/*.ts',
      'app/src/ui/{cards,tabs,nearby,search,route-detail}.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: CORE_PATTERNS,
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression, TSImportType, TSImportEqualsDeclaration, CallExpression[callee.name="require"]',
          message: 'Use static ESM imports so renderer dependency restrictions also apply to types.',
        },
      ],
    },
  },
  {
    // and the core modules they import (direct imports only: a new import into core/prediction from elsewhere in core/ belongs here too)
    files: [
      'app/src/core/{prediction,geometry}/**/*.ts',
      'app/src/core/{feed-clock,stop-events,geo,types}.ts',
      'app/src/core/signals/direction.ts',
    ],
    rules: { 'no-restricted-imports': ['error', { patterns: [...CORE_PATTERNS, NO_PREDICTOR] }] },
  },
  {
    // renderer-host/ (step 3.2): renderer-api/, presentation/ and core/ only. It is handed a TPBusRenderer and never constructs one, so no
    // backend (renderers/, renderer-backends/), no SDK, no data/, ui/ or features/ (docs/architecture/README.md#dependency-rules).
    files: ['app/src/renderer-host/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\.\\./(?:core|presentation|renderer-api)(?:/|$)|\\./)',
              message:
                'renderer-host/ imports only renderer-api/, presentation/ and core/; take a renderer or anything else as a dependency.',
            },
            NO_SIM,
            NO_APP,
            NO_SCENE_INPUT_RULES,
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression, TSImportType, TSImportEqualsDeclaration, CallExpression[callee.name="require"]',
          message: 'Use static ESM imports so renderer dependency restrictions also apply to types.',
        },
      ],
    },
  },
  // Everything else in app/src: no sim/ in production code. ui/ and renderers/ also stay apart (step 0.8): the map backends serve the
  // UI through the app root (src/app/), so neither imports the other. No GL JS backend either (step 3.6a).
  appSrcBlock(['app/src/**/*.ts'], {
    ignores: [...RESTRICTED_DIRS, 'app/src/ui/**', 'app/src/renderers/**', 'app/src/backends/gl-js/**'],
    patterns: [NO_GL_BACKEND],
  }),
  // The other files at the top of app/src (perf.ts, ota.ts, …) reach src/app/ as `./app`: only main.ts may.
  appSrcBlock(['app/src/*.ts'], { ignores: ['app/src/main.ts'], patterns: [NO_APP_FROM_ROOT, NO_GL_BACKEND] }),
  // The GL JS backend (step 3.6a): the drawing code moved from ui/ keeps ui/'s rules, and reaches renderers/ only for GlJsRenderer's
  // driver interface (renderers/gl-js-renderer.ts).
  appSrcBlock(['app/src/backends/gl-js/**/*.ts'], {
    patterns: [
      {
        regex: '(?:^|/)renderers/(?!gl-js-renderer$)',
        message: 'backends/gl-js/ imports from renderers/ only the driver interface GlJsRenderer drives (renderers/gl-js-renderer).',
      },
      NO_SCENE_INPUT_RULES,
    ],
  }),
  // The app root (src/app/bootstrap.ts, main.ts until step 6.4) subscribes to shell/events' channels: the map host's and the sheet
  // controller's hook slots are bound once (step 1.8), and an assignment would silently take a slot from its channel.
  // The parts moved out of the root (#137: bus feeds, perf hooks, telemetry wiring) keep the root's rules.
  appSrcBlock(
    ['app/src/app/bootstrap.ts', 'app/src/app/bus-feeds.ts', 'app/src/app/perf-scenarios.ts', 'app/src/app/telemetry-wiring.ts'],
    {
      syntax: [
        {
          // The object bare, or behind a non-null assertion or a cast (`rendererHost!.onX`, `(mapHost as T).onX`).
          selector:
            "AssignmentExpression[left.type='MemberExpression'][left.property.name=/^on[A-Z]/]:matches([left.object.name=/^(?:mapHost|ctl|rendererHost)$/], [left.object.expression.name=/^(?:mapHost|ctl|rendererHost)$/])",
          message: 'Subscribe to the mapEvents/sheetEvents channel (shell/events) instead of assigning the hook slot.',
        },
        {
          // The sheet geometry has one copy, in shell/layout (step 1.7b): the controller frames with it, the page reads it there. The
          // object bare or behind `!` or a cast, and a destructuring of `ctl`.
          selector:
            "MemberExpression[property.name=/^(?:topPx|padRight|fullPx|sheetPx|peekPx|sizes)$/]:matches([object.name='ctl'], [object.expression.name='ctl']), VariableDeclarator[init.name='ctl'] > ObjectPattern > Property[key.name=/^(?:topPx|padRight|fullPx|sheetPx|peekPx|sizes)$/]",
          message: 'Read or configure the sheet geometry through layoutModel (shell/layout), not the controller.',
        },
        {
          // What the map shows goes through the map intent (steps 3.3a, 3.3b): one writer per slot, and from step 3.4 the channels build from it.
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(?:setThemes|setLanguage|setLocations|setIslands|setCrossings|setLanes|setLaneFocus|setYou|setHeading|setRideProfile|setStopMarks|setRideAhead|setRideWatches|setPlaces|setRoute|setRouteFocusVisible|setTopPadding)$/]:matches([callee.object.name=/^(?:mapHost|rendererHost)$/], [callee.object.expression.name=/^(?:mapHost|rendererHost)$/])",
          message: 'Write the map intent (mapIntent.write*, presentation/map-intent) instead of calling the map backend.',
        },
        ...NO_DIRECT_SCENE_CAMERA,
        GL_BACKEND_VALUES,
      ],
    },
  ),
  appSrcBlock(['app/src/ui/**/*.ts'], {
    ignores: RESTRICTED_DIRS,
    patterns: [
      {
        regex: '(?:^|/)renderers(?:/|$)',
        message: 'ui/ does not import renderers/; take what it needs as a dependency from the app root.',
      },
      NO_SCENE_INPUT_RULES,
    ],
    syntax: [GL_BACKEND_VALUES],
  }),
  appSrcBlock(['app/src/renderers/**/*.ts'], {
    patterns: [
      { regex: '(?:^|/)ui(?:/|$)', message: 'renderers/ does not import ui/; shared code belongs in presentation/ or core/.' },
      NO_SCENE_INPUT_RULES,
      NO_GL_BACKEND,
    ],
  }),
  {
    // ports/: interfaces only (docs/architecture/README.md#dependency-rules). They may name core/ types and nothing with a runtime.
    files: ['app/src/ports/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ regex: '^(?!\\.\\./core/|\\./)', message: 'ports/ holds interfaces: import only core/ types.' }, NO_SIM] },
      ],
    },
  },
  {
    // services/: stateful and port-driven, with no DOM, SDK, platform or UI code (docs/architecture/README.md#dependency-rules). They
    // import core/, ports/ and the Analytics and Observability types only; step 1.4 created the directory.
    files: ['app/src/services/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\.\\./(?:core|ports|analytics|observability)(?:/|$)|\\./(?!\\.))',
              message: 'services/ import only core/, ports/, other services and the Analytics and Observability types.',
            },
            {
              // The production predictor is private; services take a predictor through core/prediction/contract.
              regex: '^\\.\\./core/predictor(?:/|$)',
              message: 'services/ use the prediction contract (core/prediction/contract), never core/predictor/.',
            },
            NO_SIM,
            NO_APP,
          ],
        },
      ],
    },
  },
  // shell/: the router, and later the Back chain and layout model. Like features/ and ui/, it never reaches a backend, a platform
  // implementation, a measurement adapter, a native or map SDK, or main.ts (docs/architecture/README.md#dependency-rules); step 1.5a
  // created the directory.
  appSrcBlock(['app/src/shell/**/*.ts'], {
    patterns: [
      {
        regex:
          '(?:^|/)(?:backends|platform|adapters|renderers|data)(?:/|$)|(?:^|/)main(?:[.]ts)?$|^(?:@(?:capacitor|capgo|ionic|maplibre)/|(?:maplibre-gl|mapbox-gl|deck[.]gl)(?:/|$))',
        message: 'shell/ takes services and ports, never a backend, platform code, an adapter, an SDK or main.ts.',
      },
    ],
  }),
  // features/: framework-independent feature controllers and their thin DOM views (docs/architecture/app-shell.md#anatomy-of-a-feature-module).
  // Like shell/ and ui/, they take services, ports and narrow callbacks, never a backend, platform code, an adapter, the OTA runtime,
  // the data layer, an SDK or main.ts; step 2.1a created the directory.
  appSrcBlock(['app/src/features/**/*.ts'], {
    ignores: ['app/src/features/follow/**'],
    patterns: [FEATURES_PATTERN],
    syntax: NO_DIRECT_SCENE_CAMERA,
  }),
  // features/follow (steps 2.3–2.4b): the follow-a-bus view. Besides the features/ rule: it imports no other feature (cross-feature calls
  // come in its Deps), and it is not the journey (D1, docs/architecture/active-journey.md): the get-off reminder, the journey bar and
  // the journey's state stay out of it.
  appSrcBlock(['app/src/features/follow/**/*.ts'], {
    syntax: NO_DIRECT_SCENE_CAMERA,
    patterns: [
      FOLLOW_FEATURES_PATTERN,
      {
        // `..` or `../<feature>` from a file directly in features/follow/ (the directory is flat: a subfolder would need its own rule
        // here), or a path through features/ to anything but follow
        regex: '^\\.\\.(?:$|/(?!\\.\\.(?:/|$))(?!follow(?:/|$)))|(?:^|/)features(?:$|/(?!follow(?:/|$)))',
        message: 'features/follow imports no other feature; take what it needs in FollowDeps.',
      },
      {
        regex: '(?:^|/)(?:journey(?:-[a-z-]+)?|ride-journey|ride-reminder(?:-[a-z-]+)?)(?:[.]ts)?$',
        message: 'The follow view is not the journey (D1): the reminder, the journey bar and journey state stay out of features/follow.',
      },
    ],
  }),
  // features/journey (step 5.3): the get-off reminder's view over services/journey. Besides the features/ rule: it imports no other
  // feature, and the follow view least of all (D1: a followed bus is not the journey).
  appSrcBlock(['app/src/features/journey/**/*.ts'], {
    patterns: [
      FEATURES_PATTERN,
      {
        regex: '^\\.\\.(?:$|/(?!\\.\\.(?:/|$))(?!journey(?:/|$)))|(?:^|/)features(?:$|/(?!journey(?:/|$)))',
        message: 'features/journey imports no other feature (D1: not features/follow); take what it needs in its host or the runtime.',
      },
    ],
    syntax: NO_DIRECT_SCENE_CAMERA,
  }),
  // features/stop (step 6.1): the stop session, sheet and screen. Besides the features/ rule: it imports no other feature (the card →
  // route entry, the ride's suspend and the map card come in StopScreenDeps and StopSheetViewDeps).
  appSrcBlock(['app/src/features/stop/**/*.ts'], {
    patterns: [
      FEATURES_PATTERN,
      {
        regex: '^\\.\\.(?:$|/(?!\\.\\.(?:/|$))(?!stop(?:/|$)))|(?:^|/)features(?:$|/(?!stop(?:/|$)))',
        message: 'features/stop imports no other feature; take what it needs in its Deps.',
      },
    ],
    syntax: NO_DIRECT_SCENE_CAMERA,
  }),
  // features/home (step 6.2): the zero-state sheet, its session on the free map and the chrome that rides on it. Besides the features/
  // rule: it imports no other feature (opening a side or a route, the stop session and the camera come in its Deps).
  appSrcBlock(['app/src/features/home/**/*.ts'], {
    patterns: [
      FEATURES_PATTERN,
      {
        regex: '^\\.\\.(?:$|/(?!\\.\\.(?:/|$))(?!home(?:/|$)))|(?:^|/)features(?:$|/(?!home(?:/|$)))',
        message: 'features/home imports no other feature; take what it needs in its Deps.',
      },
    ],
    syntax: NO_DIRECT_SCENE_CAMERA,
  }),
  // features/search (step 6.3): the search box, its results, the bus route keypad and their wiring. Besides the features/ rule: it
  // imports no other feature (the follow view, the stop and route screens and the zero-state sheet come in SearchScreenDeps by shape).
  appSrcBlock(['app/src/features/search/**/*.ts'], {
    patterns: [
      FEATURES_PATTERN,
      {
        regex: '^\\.\\.(?:$|/(?!\\.\\.(?:/|$))(?!search(?:/|$)))|(?:^|/)features(?:$|/(?!search(?:/|$)))',
        message: 'features/search imports no other feature; take what it needs in its Deps.',
      },
    ],
    syntax: NO_DIRECT_SCENE_CAMERA,
  }),
  {
    // platform/: the live port implementations, over browser and Capacitor APIs. They serve features, never import them.
    files: ['app/src/platform/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(?:^|/)(?:ui|features|shell|renderers|backends|adapters)(?:/|$)|(?:^|/)main(?:[.]ts)?$',
              message: 'platform/ implements ports; it does not import features, UI or renderers.',
            },
            NO_SIM,
            NO_APP,
          ],
        },
      ],
    },
  },
  {
    // sim/: fakes over the ports and core/, with no platform, UI or SDK code, so tests and dev builds can run them anywhere.
    files: ['app/src/sim/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex:
                '(?:^|/)(?:ui|features|shell|renderers|backends|adapters|platform|data)(?:/|$)|(?:^|/)(?:main|perf)(?:[.]ts)?$|^@capacitor/|^maplibre-gl|^node:',
              message: 'sim/ builds on ports/, core/ and services/ only (no Node imports: dev builds run it in the browser).',
            },
            NO_APP,
          ],
        },
      ],
    },
  },
  {
    // The predictor boundary (predictorBoundary above) holds for every linted file, alongside each directory's own import rules.
    files: ['**/*.{js,mjs,cjs,ts,mts,cts}'],
    plugins: { tpbus: { rules: { 'predictor-boundary': predictorBoundary } } },
    rules: { 'tpbus/predictor-boundary': 'error' },
  },
  {
    // Tests, offline pipelines, research and browser flows parse loosely-typed feed JSON; `any` is fine there.
    files: [
      'app/tests/**',
      'app/scripts/**',
      'app/research/**',
      'app/e2e/**',
      'app/vite.config.ts',
      'proxy/**',
      'ota/**',
      'watch/**',
      'site/**',
    ],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
);
