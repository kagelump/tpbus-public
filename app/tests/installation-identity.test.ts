import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createInstallationIdentity, parseInstallationId } from '../src/core/installation-identity';
import { createPostHogQaSession } from '../src/adapters/posthog';
import { createSentryQaSession } from '../src/adapters/sentry';
import { measurementTestContext } from './support/measurement';

function memoryStore() {
  let persisted: string | undefined;
  return {
    loadOrCreate: vi.fn(async () => (persisted ??= randomUUID())),
    rotate: vi.fn(async () => (persisted = randomUUID())),
  };
}

it('loads a persistent UUID once through concurrent initialization and keeps independent installs distinct', async () => {
  const storage = memoryStore();
  const identity = createInstallationIdentity(storage);
  expect(identity.current()).toBeUndefined();
  const existing = await identity.initialize();
  expect(parseInstallationId(existing)).toBe(existing);
  expect(existing).toBeDefined();
  expect(await Promise.all(Array.from({ length: 12 }, () => identity.initialize()))).toEqual(Array(12).fill(existing));
  expect(storage.loadOrCreate).toHaveBeenCalledOnce();
  expect(await createInstallationIdentity(storage).initialize()).toBe(existing);
  expect(await createInstallationIdentity(memoryStore()).initialize()).not.toBe(existing);
});

it('never exposes malformed or volatile IDs and keeps failed reads from repeated generation attempts', async () => {
  for (const get of [
    async () => 'corrupted',
    async () => {
      throw new Error('locked');
    },
  ]) {
    const loadOrCreate = vi.fn(get);
    const identity = createInstallationIdentity({ loadOrCreate, rotate: async () => undefined });
    expect(await identity.initialize()).toBeUndefined();
    expect(await identity.initialize()).toBeUndefined();
    expect(identity.current()).toBeUndefined();
    expect(loadOrCreate).toHaveBeenCalledOnce();
  }
});

it('serializes startup with reset, invalidates immediately and coalesces concurrent rotations', async () => {
  const first = randomUUID(),
    next = randomUUID();
  let finish!: (id: string) => void;
  const rotate = vi.fn(async () => next);
  const identity = createInstallationIdentity({ loadOrCreate: () => new Promise(resolve => (finish = resolve)), rotate });
  const startup = identity.initialize();
  await Promise.resolve();
  const cancel = vi.fn(() => expect(identity.current()).toBeUndefined());
  identity.onReset(cancel);
  const reset = identity.reset();
  expect(identity.reset()).toBe(reset);
  expect(cancel).toHaveBeenCalledOnce();
  expect(rotate).not.toHaveBeenCalled();
  finish(first);
  expect(await startup).toBeUndefined();
  expect(await reset).toBe(next);
  expect(await identity.initialize()).toBe(next);
  expect(rotate).toHaveBeenCalledOnce();
});

it('uses the identical UUID in both vendor payloads only when authorized and aborts those sessions across reset', async () => {
  const store = memoryStore();
  const identity = createInstallationIdentity(store);
  const id = await identity.initialize();
  const context = { ...measurementTestContext, environment: 'beta' } as const;
  let granted = false;
  const policy = { allowed: () => granted };
  const send = vi
    .fn<typeof fetch>()
    .mockImplementation(
      (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    );
  const start = () => {
    const posthog = createPostHogQaSession(
      context,
      { enabled: true, region: 'eu', projectToken: 'phc_testfixture' },
      policy,
      send,
      identity,
    );
    const sentry = createSentryQaSession(
      context,
      { enabled: true, dsn: 'https://0123456789abcdef0123456789abcdef@o123.ingest.sentry.io/456' },
      policy,
      Date.now,
      send,
      identity,
    );
    return () => {
      posthog.analytics.track({ name: 'app_opened' });
      sentry.observability.error('startup_failed');
    };
  };
  const emit = start();
  emit();
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();
  granted = true;
  emit();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  const body = (i: number) => String(send.mock.calls[i]?.[1]?.body);
  expect(JSON.parse(body(0))).toMatchObject({ distinct_id: id, properties: { $process_person_profile: false } });
  expect(JSON.parse(body(1).split('\n')[2]!)).toMatchObject({ user: { id } });
  emit(); // queued but not yet dispatched
  const rotated = await identity.reset();
  expect(rotated).not.toBe(id);
  expect(send.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  emit();
  await Promise.resolve();
  expect(send).toHaveBeenCalledTimes(2);
  expect(await createInstallationIdentity(store).initialize()).toBe(rotated);
});
