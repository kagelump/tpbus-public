import { parseArgs } from 'node:util';

export const EXPERIMENTS = [
  'baseline',
  'overlays-after',
  'theme-before',
  'symbols-before',
  'decor-before',
  'decor-after',
  'labels-before-decor-after',
  'theme-frozen',
];

export const HELP = `Usage: npm run perf -- [options]
  --iterations 10 --warmup 2     Measured repetitions and warmups
  --scenario all|open           Open/expand/collapse/close, or opening only
  --cpu 1                       CDP CPU slowdown, at least 1
  --gpu default|vulkan|swiftshader
  --profile none|cpu|trace|both  Use separate unprofiled runs for timing comparisons
  --instrument                  Scene timings, renderer timings and source reloads
  --experiment NAME             Opening-only diagnostic; implies --instrument
  --observe-ms 350               Observe deferred work after controller settlement
  --local-style                 Bundle the style; tiles/glyphs can still use network
  --screenshot                  Save the first measured open result
  --browser PATH                Chromium executable (or CHROME_PATH)
  --url URL                     Existing server; otherwise start Vite preview
  --output perf-results         Directory, relative to app/ unless absolute
  --width 390 --height 780 --dpr 2 --frame-budget 16.67
  --stop 信義敦化 --timeout 60000 --headed
  --freeze-global-state         Alias for --experiment theme-frozen

Experiments: ${EXPERIMENTS.join(', ')}
Experiments alter visuals only in the browser; application source is unchanged.
Build first with npm run build. Reports, profiles and traces belong in perf-results/.
`;

export function parseOptions(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      url: { type: 'string' },
      browser: { type: 'string' },
      iterations: { type: 'string', default: '10' },
      warmup: { type: 'string', default: '2' },
      cpu: { type: 'string', default: '1' },
      gpu: { type: 'string', default: 'default' },
      profile: { type: 'string', default: 'none' },
      scenario: { type: 'string', default: 'all' },
      experiment: { type: 'string', default: 'baseline' },
      output: { type: 'string', default: 'perf-results' },
      width: { type: 'string', default: '390' },
      height: { type: 'string', default: '780' },
      dpr: { type: 'string', default: '2' },
      stop: { type: 'string', default: '信義敦化' },
      timeout: { type: 'string', default: '60000' },
      'frame-budget': { type: 'string', default: '16.67' },
      'observe-ms': { type: 'string', default: '350' },
      'local-style': { type: 'boolean', default: false },
      screenshot: { type: 'boolean', default: false },
      headed: { type: 'boolean', default: false },
      instrument: { type: 'boolean', default: false },
      'freeze-global-state': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) return { help: true };
  const numeric = (name, min, integer = false) => {
    const value = Number(values[name]);
    if (!Number.isFinite(value) || value < min || (integer && !Number.isInteger(value))) throw Error(`Invalid --${name}: ${values[name]}`);
    return value;
  };
  const choice = (name, choices) => {
    if (!choices.includes(values[name])) throw Error(`Invalid --${name}; choose ${choices.join(', ')}`);
    return values[name];
  };
  if (values['freeze-global-state']) {
    if (values.experiment !== 'baseline') throw Error('Use either --freeze-global-state or --experiment');
    values.experiment = 'theme-frozen';
  }
  const experiment = choice('experiment', EXPERIMENTS);
  const scenario = choice('scenario', ['all', 'open']);
  if (experiment !== 'baseline' && scenario !== 'open') throw Error('--experiment requires --scenario open');
  const timeout = numeric('timeout', 1),
    observeMs = numeric('observe-ms', 0);
  if (observeMs >= timeout) throw Error('--observe-ms must be less than --timeout');
  if (values.url && !['http:', 'https:'].includes(new URL(values.url).protocol)) throw Error('--url must use HTTP or HTTPS');
  return {
    iterations: numeric('iterations', 1, true),
    warmup: numeric('warmup', 0, true),
    cpu: numeric('cpu', 1),
    gpu: choice('gpu', ['default', 'vulkan', 'swiftshader']),
    profile: choice('profile', ['none', 'cpu', 'trace', 'both']),
    scenario,
    experiment,
    width: numeric('width', 1, true),
    height: numeric('height', 1, true),
    dpr: numeric('dpr', 0.1),
    frameBudgetMs: numeric('frame-budget', 1),
    timeout,
    observeMs,
    output: values.output,
    url: values.url,
    browser: values.browser,
    stop: values.stop,
    headed: values.headed,
    localStyle: values['local-style'],
    screenshot: values.screenshot,
    instrument: values.instrument || experiment !== 'baseline',
  };
}
