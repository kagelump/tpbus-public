// @vitest-environment happy-dom
// A cold start with no cache, no readable seed and no network shows a bilingual error with a retry that runs init again.
import { describe, it, expect, vi } from 'vitest';
import { loadWithRetry, renderStartupError, type StartupErrorDeps } from '../src/ui/startup-error';

const flush = () => new Promise(r => setTimeout(r, 0));
const panel = () => document.getElementById('startup-error');
const button = () => panel()?.querySelector<HTMLButtonElement>('[data-startup-retry]') ?? null;

function setup(first: Promise<string>, retries: (() => Promise<string>)[], over: Partial<StartupErrorDeps<string>> = {}) {
  document.body.innerHTML = '';
  const events = new EventTarget();
  const errors: unknown[] = [];
  const retry = vi.fn(() => retries.shift()!());
  let value: string | undefined;
  const done = loadWithRetry(first, {
    host: document.body,
    lang: () => 'zh-Hant',
    retry,
    onError: e => errors.push(e),
    events,
    ...over,
  }).then(v => (value = v));
  return { events, errors, retry, done, value: () => value };
}

describe('renderStartupError', () => {
  it('says the stop data could not be loaded, in both languages, with a retry', () => {
    expect(renderStartupError('zh-Hant', false)).toContain('無法載入站牌資料，請連線後重試');
    expect(renderStartupError('zh-Hant', false)).toContain('>重試</button>');
    expect(renderStartupError('en', false)).toContain("Couldn't load stop data; connect and try again");
    expect(renderStartupError('en', false)).toContain('>Retry</button>');
    expect(renderStartupError('en', false)).toContain('mascot-sorry');
  });
  it('disables the button while a retry runs', () => {
    expect(renderStartupError('en', true)).toMatch(/<button[^>]* disabled aria-busy="true">Retrying…<\/button>/);
    expect(renderStartupError('zh-Hant', true)).toContain('重試中…');
    expect(renderStartupError('en', false)).not.toContain('disabled');
  });
});

describe('loadWithRetry', () => {
  it('shows nothing when the first load succeeds', async () => {
    const t = setup(Promise.resolve('seed'), []);
    await t.done;
    expect(t.value()).toBe('seed');
    expect(panel()).toBeNull();
    expect(t.retry).not.toHaveBeenCalled();
  });

  it('a failed load shows the error; retry runs init again and removes it when that loads', async () => {
    let resolveRetry!: (v: string) => void;
    const t = setup(Promise.reject(new Error('TypeError: Failed to fetch')), [() => new Promise(r => (resolveRetry = r))]);
    await flush();
    expect(panel()?.getAttribute('role')).toBe('alertdialog');
    expect(panel()?.textContent).toContain('無法載入站牌資料，請連線後重試');
    expect(t.errors).toHaveLength(1);
    expect(document.activeElement).toBe(button());
    button()!.click();
    expect(t.retry).toHaveBeenCalledTimes(1);
    expect(button()!.disabled).toBe(true);
    button()!.click(); // a second tap while busy does nothing
    expect(t.retry).toHaveBeenCalledTimes(1);
    resolveRetry('live');
    await t.done;
    expect(t.value()).toBe('live');
    expect(panel()).toBeNull();
  });

  it('a failed retry shows the error again, ready for another try', async () => {
    const t = setup(Promise.reject(new Error('a')), [() => Promise.reject(new Error('b')), () => Promise.resolve('seed')]);
    await flush();
    button()!.click();
    await flush();
    expect(t.errors).toHaveLength(2);
    expect(button()!.disabled).toBe(false);
    expect(panel()!.textContent).toContain('重試');
    expect(t.value()).toBeUndefined();
    button()!.click();
    await t.done;
    expect(t.value()).toBe('seed');
    expect(panel()).toBeNull();
    expect(t.retry).toHaveBeenCalledTimes(2);
  });

  it('a retry that throws synchronously counts as a failure', async () => {
    const t = setup(Promise.reject(new Error('a')), [
      () => {
        throw new Error('worker gone');
      },
    ]);
    await flush();
    button()!.click();
    await flush();
    expect(t.errors).toHaveLength(2);
    expect(panel()).not.toBeNull();
    expect(button()!.disabled).toBe(false);
  });

  it('going online while the error shows retries on its own; online before any failure does not', async () => {
    let rejectFirst!: (e: Error) => void;
    const t = setup(new Promise((_, rej) => (rejectFirst = rej)), [() => Promise.resolve('live')]);
    t.events.dispatchEvent(new Event('online'));
    expect(t.retry).not.toHaveBeenCalled();
    rejectFirst(new Error('offline'));
    await flush();
    t.events.dispatchEvent(new Event('online'));
    await t.done;
    expect(t.retry).toHaveBeenCalledTimes(1);
    expect(t.value()).toBe('live');
    expect(panel()).toBeNull();
  });

  it('uses the current language', async () => {
    setup(Promise.reject(new Error('a')), [], { lang: () => 'en' });
    await flush();
    expect(panel()!.textContent).toContain("Couldn't load stop data; connect and try again");
    expect(button()!.textContent).toBe('Retry');
  });
});
