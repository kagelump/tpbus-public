// Repo-wide ESLint (flat config). Run from the repo root: `npm run lint`.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import { execFileSync } from 'node:child_process';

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
      '(?:^|/)(?:ui|data|renderers|renderer-backends|renderer-host)/|(?:^|/)(?:main|ota)(?:[.][cm]?ts)?$|^\\./(?:map-|bus-layer|stop-layer|signal-layer|native-map/)',
    message: 'Use renderer-api instead of importing renderer implementations.',
  },
  NO_SIM,
  NO_APP,
];
/** The prediction contract and the geometry it shares stand alone (#543): the production predictor goes private at the split. */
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
    files: ['app/src/core/{prediction,geometry}/**/*.ts', 'app/src/core/{feed-clock,stop-events,geo,types}.ts'],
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
  // UI through main.ts (later src/app/), so neither imports the other.
  appSrcBlock(['app/src/**/*.ts'], { ignores: [...RESTRICTED_DIRS, 'app/src/ui/**', 'app/src/renderers/**'] }),
  // The other files at the top of app/src (perf.ts, ota.ts, …) reach src/app/ as `./app`: only main.ts may.
  appSrcBlock(['app/src/*.ts'], { ignores: ['app/src/main.ts'], patterns: [NO_APP_FROM_ROOT] }),
  // main.ts subscribes to shell/events' channels: the map host's and the sheet controller's hook slots are bound once (step 1.8), and an
  // assignment would silently take a slot from its channel.
  appSrcBlock(['app/src/main.ts'], {
    syntax: [
      {
        // The object bare, or behind a non-null assertion or a cast (`nativeHost!.onX`, `(adapter as T).onX`).
        selector:
          "AssignmentExpression[left.type='MemberExpression'][left.property.name=/^on[A-Z]/]:matches([left.object.name=/^(?:adapter|ctl|nativeHost)$/], [left.object.expression.name=/^(?:adapter|ctl|nativeHost)$/])",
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
          "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(?:setThemes|setLanguage|setLocations|setIslands|setCrossings|setLanes|setLaneFocus|setYou|setHeading|setRideProfile|setStopMarks|setRideAhead|setRideWatches|setPlaces|setRoute|setRouteFocusVisible|setRouteChrome|setTopPadding)$/]:matches([callee.object.name=/^(?:adapter|nativeHost)$/], [callee.object.expression.name=/^(?:adapter|nativeHost)$/])",
        message: 'Write the map intent (mapIntent.write*, presentation/map-intent) instead of calling the map backend.',
      },
    ],
  }),
  appSrcBlock(['app/src/ui/**/*.ts'], {
    ignores: RESTRICTED_DIRS,
    patterns: [
      { regex: '(?:^|/)renderers(?:/|$)', message: 'ui/ does not import renderers/; take what it needs as a dependency from main.ts.' },
    ],
  }),
  appSrcBlock(['app/src/renderers/**/*.ts'], {
    patterns: [{ regex: '(?:^|/)ui(?:/|$)', message: 'renderers/ does not import ui/; shared code belongs in presentation/ or core/.' }],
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
              // #543: the production predictor is private; services take a predictor through core/prediction/contract.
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
    patterns: [
      {
        regex:
          '(?:^|/)(?:backends|platform|adapters|renderers|data)(?:/|$)|(?:^|/)(?:main|ota)(?:[.]ts)?$|^(?:@(?:capacitor|capgo|ionic|maplibre)/|(?:maplibre-gl|mapbox-gl|deck[.]gl)(?:/|$))',
        message:
          'features/ take services, ports and callbacks in their Deps, never a backend, platform code, an adapter, OTA, data/, an SDK or main.ts.',
      },
    ],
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
