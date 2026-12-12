import { describe, expect, it, vi } from 'vitest';
import { readTelemetryChoice } from '../src/measurement/choices';
import { createFeedbackLink, type FeedbackLinkDeps } from '../src/measurement/feedback-link';
import { createSharingChoice, sharingChoiceKey } from '../src/measurement/sharing';
import { renderSharingChoice } from '../src/ui/sharing-choice';

const a = '0b9e2f4c-3c1a-4f7e-9d2b-6a1c5e8f7a90';
const b = '7d4c1b2a-9e8f-4a6b-8c5d-3e2f1a0b9c8d';

function harness(opts: { mayLink?: boolean; storage?: Map<string, string>; revoke?: FeedbackLinkDeps['revoke'] } = {}) {
  const storage = opts.storage ?? new Map<string, string>();
  let id: string | undefined = a;
  const revoke = vi.fn(opts.revoke ?? (async () => {}));
  const store = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) };
  // A QA-style gate: linking needs an explicit grant, and a build that may not link never does.
  const sharing = createSharingChoice({
    storage: store,
    allows: (_signal, saved) => (opts.mayLink ?? true) && readTelemetryChoice(saved ?? null, 2) === 'granted',
  });
  const link = createFeedbackLink({ storage: store, allowed: () => sharing.allows('feedback_link'), current: () => id, revoke });
  sharing.subscribe(() => void link.changed());
  const set = async (on: boolean) => {
    sharing.set(on);
    await link.changed();
  };
  return { link, sharing, set, storage, revoke, setId: (next: string | undefined) => (id = next) };
}

describe('feedback link', () => {
  it('attaches nothing until the person turns sharing on, and nothing where the build may not link', async () => {
    const h = harness();
    expect(h.sharing.choice).toBeUndefined();
    expect(h.link.attach()).toBeUndefined();
    await h.set(true);
    expect(h.link.attach()).toBe(a);
    expect(JSON.parse(h.storage.get(sharingChoiceKey)!)).toEqual({ revision: 2, collection: 'granted' });
    const closed = harness({ mayLink: false, storage: h.storage });
    expect(closed.sharing.choice).toBe('granted');
    expect(closed.sharing.offered).toEqual([]);
    expect(closed.link.attach()).toBeUndefined();
  });

  it('withdraws the shared link when sharing goes off or the ID resets, retrying until confirmed', async () => {
    const h = harness();
    await h.set(true);
    await h.link.sent(a);
    expect(h.revoke).not.toHaveBeenCalled();
    await h.set(false);
    expect(h.revoke).toHaveBeenCalledWith(a);
    expect(h.link.attach()).toBeUndefined();

    let online = false;
    const r = harness({
      revoke: async () => {
        if (!online) throw new Error('offline');
      },
    });
    await r.set(true);
    await r.link.sent(a);
    r.setId(undefined);
    await r.link.reset();
    expect(r.revoke).toHaveBeenCalledTimes(1);
    // The next launch retries the unconfirmed withdrawal from storage.
    online = true;
    const next = harness({ storage: r.storage });
    await next.link.resume();
    expect(next.revoke).toHaveBeenCalledWith(a);
    await next.link.resume();
    expect(next.revoke).toHaveBeenCalledTimes(1);
  });

  it('withdraws a report that finished sending after sharing went off or the ID changed', async () => {
    const h = harness();
    await h.set(true);
    const attached = h.link.attach()!;
    await h.set(false);
    await h.link.sent(attached);
    expect(h.revoke).toHaveBeenCalledWith(a);
    await h.set(true);
    h.setId(b);
    await h.link.sent(a);
    expect(h.revoke).toHaveBeenCalledTimes(2);
  });

  it('ignores unreadable or out-of-date choices and corrupt link records', () => {
    const storage = new Map([
      [sharingChoiceKey, JSON.stringify({ revision: 1, collection: 'granted' })],
      ['tpbus.feedback-link.v1', '{not json'],
    ]);
    const h = harness({ storage });
    expect(h.sharing.choice).toBeUndefined();
    expect(h.link.attach()).toBeUndefined();
  });

  it('renders the bilingual switch, describing only what this build sends', () => {
    const all = ['analytics', 'diagnostics', 'feedback_link'] as const;
    expect(renderSharingChoice('zh-Hant', true, all)).toContain('分享使用情況與診斷資料');
    expect(renderSharingChoice('zh-Hant', true, all)).toContain('role="switch" aria-checked="true"');
    expect(renderSharingChoice('zh-Hant', true, all)).toContain('不包含 GPS 位置或搜尋內容');
    expect(renderSharingChoice('en', false, all)).toContain('role="switch" aria-checked="false"');
    expect(renderSharingChoice('en', false, all)).toContain('https://tpbus.hinoka.org/privacy/"');
    expect(renderSharingChoice('zh-Hant', false, all)).toContain('/privacy/zh-Hant/"');
    const reportsOnly = renderSharingChoice('en', false, ['feedback_link']);
    expect(reportsOnly).toContain('LINE support');
    expect(reportsOnly).not.toContain('GPS');
    const telemetryOnly = renderSharingChoice('en', true, ['analytics', 'diagnostics']);
    expect(telemetryOnly).toContain('installation ID');
    expect(telemetryOnly).not.toContain('LINE');
  });
});
