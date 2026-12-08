// src/app/diagnostics.ts and src/app/measurement.ts (refactor Phase 0 steps 0.5 and 0.9).
import { describe, it, expect, vi } from 'vitest';
import { createDiagnostics, installDiagnostics, type DiagnosticsDeps } from '../src/app/diagnostics';
import { createMeasurement } from '../src/app/measurement';
import { noopAnalytics } from '../src/analytics';
import { noopObservability } from '../src/observability';
import type { MeasurementContext } from '../src/measurement/context';
import type { AnalyticsEvent } from '../src/analytics';

const context: MeasurementContext = { environment: 'production', platform: 'ios', bundle_version: '1.0.0' };
const started: AnalyticsEvent = { name: 'search_started', properties: { mode: 'text' } };

function deps(): DiagnosticsDeps {
  return {
    nav: () => ({ stack: [] }) as never,
    mounted: () => 'stop',
    stop: () => ({ placeId: 'p1', locId: null, refresh: null, unchanged: false, hasResult: true }),
    route: () => ({ routeId: 'tpe:307', direction: 0, truncated: true, partial: false }),
    home: () => ({ shown: true }),
    follow: () => null,
    followSuspended: () => ({ state: 'held', routeId: 'tpe:307', direction: 0 }),
    view: () => null,
    bridge: () => [],
    lang: () => 'en',
    cameraAnimating: () => false,
    signalFeatures: () => null,
    gl: () => null,
    otaChecked: () => false,
    journey: () => null,
    openStop: vi.fn(),
    openRoute: vi.fn(),
    back: vi.fn(),
    closeToMap: vi.fn(),
    setLanguage: vi.fn(),
    dropSignalDirections: vi.fn(),
    planJourney: vi.fn(),
    commitJourney: vi.fn(),
  };
}

describe('diagnostics surface', () => {
  it('reads through to its getters on every call, and is versioned', () => {
    let screen: 'map' | 'stop' = 'map';
    const diag = createDiagnostics({ ...deps(), mounted: () => screen });
    expect(diag.version).toBe(2);
    expect(diag.mounted()).toBe('map');
    screen = 'stop';
    expect(diag.mounted()).toBe('stop');
    expect(diag.stop()).toMatchObject({ placeId: 'p1', hasResult: true });
    expect(diag.followSuspended()).toEqual({ state: 'held', routeId: 'tpe:307', direction: 0 });
    expect(diag.route()).toEqual({ routeId: 'tpe:307', direction: 0, truncated: true, partial: false });
    expect(Object.isFrozen(diag) && Object.isFrozen(diag.actions)).toBe(true);
  });

  it('reads the map backend’s fields through on every call', () => {
    let animating = false;
    const gl = { map: {}, stops: {}, labels: {}, buses: {}, signals: {}, scene: {}, tileSummary: () => null },
      heads = [{ k: 'h' as const, id: 'd:SHJRJ10' }];
    const diag = createDiagnostics({ ...deps(), cameraAnimating: () => animating, gl: () => gl, signalFeatures: () => heads });
    expect(diag.cameraAnimating()).toBe(false);
    animating = true;
    expect(diag.cameraAnimating()).toBe(true);
    expect(diag.gl()).toBe(gl);
    expect(createDiagnostics(deps()).gl()).toBeNull();
    expect(diag.signalFeatures()).toBe(heads);
    expect(createDiagnostics(deps()).signalFeatures()).toBeNull();
    let checked = false;
    const ota = createDiagnostics({ ...deps(), otaChecked: () => checked });
    expect(ota.otaChecked()).toBe(false);
    checked = true;
    expect(ota.otaChecked()).toBe(true);
  });

  it('passes actions on with their arguments', () => {
    const d = deps();
    const diag = createDiagnostics(d);
    diag.actions.openStop('p1', 'loc2');
    diag.actions.openRoute('r9', 1);
    diag.actions.back();
    diag.actions.closeToMap();
    diag.actions.setLanguage('zh-Hant');
    diag.actions.dropSignalDirections();
    const key = { routeId: 'tpe:R9001', direction: 0 as const, boarding: 0, alighting: 3 };
    diag.actions.planJourney('tpe:L1', 'tpe:L4');
    diag.actions.commitJourney(key);
    expect(d.planJourney).toHaveBeenCalledWith('tpe:L1', 'tpe:L4');
    expect(d.commitJourney).toHaveBeenCalledWith(key);
    expect(d.openStop).toHaveBeenCalledWith('p1', 'loc2');
    expect(d.openRoute).toHaveBeenCalledWith('r9', 1);
    expect(d.back).toHaveBeenCalledOnce();
    expect(d.closeToMap).toHaveBeenCalledOnce();
    expect(d.setLanguage).toHaveBeenCalledWith('zh-Hant');
    expect(d.dropSignalDirections).toHaveBeenCalledOnce();
  });

  it('install keeps the old keys and getters, and adds diagnostics and legacy', () => {
    let n = 1;
    const target: { __tpbus?: unknown } = {};
    const diag = createDiagnostics(deps());
    const hook = installDiagnostics(
      target,
      {
        old: 'kept',
        get count() {
          return n;
        },
      },
      diag,
    );
    expect(target.__tpbus).toBe(hook);
    expect(hook.old).toBe('kept');
    n = 2;
    expect(hook.count).toBe(2);
    expect(hook.diagnostics).toBe(diag);
    expect(hook.legacy).toBe(hook);
    expect(hook.legacy.count).toBe(2);
    // `legacy` is an alias, not a new key a flow enumerating the old ones would trip over.
    expect(Object.keys(hook)).toEqual(['old', 'count', 'diagnostics']);
  });
});

describe('createMeasurement', () => {
  it('gives the no-op ports without a release (every build today)', () => {
    expect(createMeasurement()).toEqual({ analytics: noopAnalytics, observability: noopObservability });
    expect(createMeasurement(null).analytics).toBe(noopAnalytics);
  });

  it('delivers through a release’s sinks when its policy allows', async () => {
    const sink = vi.fn();
    const m = createMeasurement({ context, policy: { allowed: () => true }, now: () => 0, sinks: { analytics: sink } });
    m.analytics.track(started);
    await Promise.resolve();
    expect(sink).toHaveBeenCalledOnce();
    expect(m.observability).toBe(noopObservability); // no observability sink: still the no-op port
  });

  it('delivers nothing when the policy refuses', async () => {
    const sink = vi.fn();
    const m = createMeasurement({ context, policy: { allowed: () => false }, now: () => 0, sinks: { analytics: sink } });
    m.analytics.track(started);
    await Promise.resolve();
    expect(sink).not.toHaveBeenCalled();
  });
});
