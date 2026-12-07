// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { createAnalytics } from '../src/analytics';
import { allowsProductionTelemetry } from '../src/measurement/rollout-policy';
import { createTelemetryPreview, renderTelemetryPreview } from '../src/ui/telemetry-preview';

it('restores one choice in either language and drops a queued event when withdrawn', async () => {
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
  const preview = createTelemetryPreview(storage);
  const container = document.createElement('div');
  container.addEventListener('change', preview.change);
  container.innerHTML = renderTelemetryPreview('en', preview.choices);
  const analytics = container.querySelector<HTMLInputElement>('[data-telemetry-preview="collection"]')!;
  const update = (checked: boolean) => {
    analytics.checked = checked;
    analytics.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const context = { environment: 'production', platform: 'ios', bundle_version: '1.2.3' } as const;
  const eligibility = () => ({
    ...context,
    ready: { analytics: true, diagnostics: true, feedback_link: true },
    savedChoices: JSON.stringify(preview.choices),
  });
  const hypothetical = {
    revision: 2,
    taiwan: { ios: { choice: 'opt_in', signals: ['analytics', 'diagnostics', 'feedback_link'] } },
  } as const;
  const sink = vi.fn();
  const port = createAnalytics(context, { allowed: () => allowsProductionTelemetry('analytics', eligibility(), hypothetical) }, sink);

  expect(analytics.checked).toBe(false);
  update(true);
  expect(allowsProductionTelemetry('analytics', eligibility())).toBe(false);
  expect(allowsProductionTelemetry('diagnostics', eligibility(), hypothetical)).toBe(true);
  expect(allowsProductionTelemetry('feedback_link', eligibility(), hypothetical)).toBe(true);
  const zh = renderTelemetryPreview('zh-Hant', createTelemetryPreview(storage).choices);
  expect(zh).toContain('分享使用與診斷資料');
  expect(zh).toMatch(/data-telemetry-preview="collection"[^>]* checked/);

  port.track({ name: 'search_started', properties: { mode: 'text' } });
  await Promise.resolve();
  expect(sink).toHaveBeenCalledOnce();
  port.track({ name: 'search_started', properties: { mode: 'text' } });
  update(false);
  await Promise.resolve();
  expect(sink).toHaveBeenCalledOnce();
  expect(createTelemetryPreview(storage).choices.collection).toBe('denied');
});
