import { describe, expect, it } from 'vitest';
import { createNativeDiagnostics } from '../src/adapters/native-diagnostics';
import { renderTelemetryQa } from '../src/ui/telemetry-preview';

describe('native diagnostics bridge', () => {
  it('does nothing on a binary without the plugin', async () => {
    const native = createNativeDiagnostics(() => false);
    expect(await native.status()).toBeUndefined();
    expect(await native.setEnabled(true)).toBe(false);
    expect(await native.testCrash()).toBe(false);
  });

  it('treats a failing plugin as unconfigured and off', async () => {
    // In the test runner the plugin is the web proxy, which rejects every call.
    const native = createNativeDiagnostics(() => true);
    expect(await native.status()).toBeUndefined();
    expect(await native.setEnabled(true)).toBe(false);
    expect(await native.testCrash()).toBe(false);
  });

  it('shows native crash reporting and its test button in the QA section only when the binary has a DSN', () => {
    const state = { analytics: { configured: false, on: false }, diagnostics: { configured: false, on: false } };
    expect(renderTelemetryQa('en', state, '')).not.toContain('native');
    const off = renderTelemetryQa('en', state, '', { configured: true, on: false });
    expect(off).toContain('Sentry native crash reporting: off');
    expect(off).toMatch(/data-telemetry-qa-action="crash"[^>]* disabled/);
    const on = renderTelemetryQa('zh-Hant', state, '', { configured: true, on: true });
    expect(on).toContain('Sentry 原生當機回報');
    expect(on).not.toMatch(/data-telemetry-qa-action="crash"[^>]* disabled/);
  });
});
