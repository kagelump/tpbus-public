// These functions execute in the page via Playwright; keep them self-contained.
export function installInstrumentation(mode) {
  const { ctl, adapter } = window.__tpbus,
    map = adapter.map;
  const state = (window.__perfInstrumentation = {
    enabled: false,
    frame: null,
    frames: [],
    diagnostics: [],
    suppressed: 0,
    startTime: 0,
    pendingPaint: new Map(),
    pendingGlobal: undefined,
    deferredFrame: null,
    flushed: false,
    capabilities: [],
  });
  const record = (kind, start, detail) =>
    state.diagnostics.push({ kind, startMs: start - state.startTime, ms: performance.now() - start, detail });
  const time = (field, fn, args) => {
    const start = performance.now();
    try {
      return fn(...args);
    } finally {
      if (state.frame) {
        const elapsed = performance.now() - start;
        state.frame[field] += elapsed;
        state.frame[field + 'Calls']++;
        if (field === 'paint') state.frame.paintDetails.push({ property: args[0] + '.' + args[1], ms: elapsed });
      }
    }
  };
  const global = map.setGlobalStateProperty.bind(map);
  map.setGlobalStateProperty = function (key, value) {
    if (!state.enabled) return global(key, value);
    if (!state.flushed && key === 'stylized') {
      if (mode === 'theme-frozen') {
        state.suppressed++;
        state.pendingGlobal = value;
        return map;
      }
      if (mode === 'theme-before') value = 1;
    }
    return time('global', global, [key, value]);
  };
  const paint = map.setPaintProperty.bind(map);
  map.setPaintProperty = function (id, property, value, ...rest) {
    if (!state.enabled) return paint(id, property, value, ...rest);
    if (!state.flushed && property.endsWith('opacity')) {
      if (mode === 'overlays-after' && /^(st-lane[0-4]|st-chev|isl-area|isl-shadow|isl-top|isl-edge|zebra)$/.test(id)) {
        state.suppressed++;
        state.pendingPaint.set(id + '.' + property, [id, property, value, ...rest]);
        return map;
      }
      if (mode === 'symbols-before' && (/^pl-/.test(id) || adapter.labelLayers.includes(id))) value = 0;
    }
    return time('paint', paint, [id, property, value, ...rest]);
  };
  for (const [object, method, field] of [
    [map, 'jumpTo', 'camera'],
    [adapter.labels, 'setStylized', 'labels'],
  ]) {
    const original = object[method].bind(object);
    object[method] = (...args) => (state.enabled ? time(field, original, args) : original(...args));
  }
  const onFrame = ctl.onFrame.bind(ctl);
  ctl.onFrame = (...args) => (state.enabled ? time('sheet', onFrame, args) : onFrame(...args));
  const render = ctl.render.bind(ctl);
  ctl.render = function (...args) {
    if (!state.enabled) return render(...args);
    const frame = { startMs: performance.now() - state.startTime, p: ctl.p, paintDetails: [] };
    for (const field of ['camera', 'global', 'paint', 'labels', 'sheet']) {
      frame[field] = 0;
      frame[field + 'Calls'] = 0;
    }
    state.frame = frame;
    const start = performance.now();
    try {
      return render(...args);
    } finally {
      frame.total = performance.now() - start;
      state.frame = null;
      state.frames.push(frame);
    }
  };

  // Private renderer hooks are optional and version-specific. Record which ones
  // were installed instead of silently treating an absent hook as zero work.
  for (const [object, method, kind] of [
    [map, '_render', 'mapRender'],
    [map.painter, 'render', 'draw'],
    [map.style, '_updatePlacement', 'placement'],
    [map.style, '_reloadSource', 'reloadSource'],
    [map.style, '_updateWorkerLayers', 'workerLayers'],
  ]) {
    if (typeof object?.[method] !== 'function') continue;
    state.capabilities.push(kind);
    const original = object[method].bind(object);
    object[method] = function (...args) {
      if (!state.enabled) return original(...args);
      const start = performance.now();
      try {
        return original(...args);
      } finally {
        record(kind, start, kind === 'reloadSource' ? args[0] : undefined);
      }
    };
  }
  const apply = adapter.apply.bind(adapter);
  adapter.apply = function (frame) {
    if (state.enabled && !state.flushed && ['decor-before', 'decor-after', 'labels-before-decor-after'].includes(mode)) {
      state.deferredFrame = frame;
      const before = mode === 'decor-before',
        hideLabels = before || mode === 'labels-before-decor-after';
      return apply({
        ...frame,
        channels: { stylized: before ? 1 : 0, markers: hideLabels ? 0 : 1, buildings: before ? 0 : 1, labels: hideLabels ? 0 : 1 },
      });
    }
    return apply(frame);
  };
  state.start = start => {
    state.startTime = start;
    state.frames = [];
    state.diagnostics = [];
    state.suppressed = 0;
    state.pendingPaint.clear();
    state.pendingGlobal = undefined;
    state.deferredFrame = null;
    state.flushed = false;
    state.enabled = true;
  };
  state.flush = () => {
    if (state.flushed) return;
    state.flushed = true;
    const start = performance.now();
    if (['decor-after', 'labels-before-decor-after'].includes(mode) && state.deferredFrame) apply(state.deferredFrame);
    for (const args of state.pendingPaint.values()) paint(...args);
    if (state.pendingGlobal !== undefined) global('stylized', state.pendingGlobal);
    state.pendingPaint.clear();
    state.pendingGlobal = undefined;
    record('flushDeferred', start);
  };
  state.finish = () => {
    state.flush();
    state.enabled = false;
    return { frames: state.frames, diagnostics: state.diagnostics, suppressed: state.suppressed, capabilities: state.capabilities };
  };
  return state.capabilities;
}

export function observeTransition({ selector, scenario, timeout, observeMs, event }) {
  window.__perfResult = null;
  if (!document.querySelector(selector)) throw Error('Missing trigger ' + selector);
  const onInput = input => {
    if (!(input.target instanceof Element) || !input.target.closest(selector)) return;
    document.removeEventListener(event, onInput, true);
    const instrument = scenario === 'open' ? window.__perfInstrumentation : null;
    const start = performance.now(),
      frames = [],
      frameTimes = [],
      longTasks = [];
    let first = null,
      last = null,
      ready = null,
      settled = null,
      stable = 0;
    instrument?.start(start);
    const mark = phase => performance.mark('tpbus:' + scenario + ':' + phase);
    mark('input');
    const collect = entries => {
      for (const entry of entries)
        if (entry.startTime + entry.duration > start) longTasks.push({ start: entry.startTime - start, duration: entry.duration });
    };
    const observer = new PerformanceObserver(list => collect(list.getEntries()));
    let longTasksSupported = true;
    try {
      observer.observe({ type: 'longtask', buffered: false });
    } catch {
      longTasksSupported = false;
    }
    const tick = () => {
      const now = performance.now(),
        elapsed = now - start;
      frameTimes.push(elapsed);
      if (first === null) first = elapsed;
      if (last !== null) frames.push(now - last);
      last = now;
      const app = window.__tpbus;
      if (scenario === 'open' && ready === null && app.result) ready = elapsed;
      const complete =
        scenario === 'open'
          ? app.place && app.ctl.p < 0.001 && !document.querySelector('#sheet').hidden
          : scenario === 'close'
            ? !app.place && !app.ctl.hasPlace && document.querySelector('#sheet').hidden
            : scenario === 'expand'
              ? app.ctl.p <= -0.999
              : Math.abs(app.ctl.p) < 0.001;
      if (complete) {
        if (settled === null) {
          settled = elapsed;
          mark('settled');
          instrument?.flush();
        }
        stable++;
      } else {
        stable = 0;
        settled = null;
      }
      const finished = stable >= 3 && elapsed - settled >= observeMs;
      if (finished || elapsed > timeout) {
        collect(observer.takeRecords());
        observer.disconnect();
        const instrumentation = instrument?.finish() ?? null;
        mark('complete');
        window.__perfResult = {
          firstFrameMs: first,
          settledMs: settled,
          cardsReadyMs: ready,
          frames,
          frameTimes,
          longTasks,
          longTasksSupported,
          instrumentation,
          timedOut: !finished,
        };
      } else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  document.addEventListener(event, onInput, true);
}
