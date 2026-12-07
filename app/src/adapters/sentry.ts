import { BrowserClient, defaultStackParser, makeFetchTransport, type Breadcrumb, type Event } from '@sentry/browser';
import type { InstallationIdentity } from '../core/installation-identity';
import type { MeasurementContext } from '../measurement/context';
import type { DeliveryPolicy } from '../measurement/delivery';
import { createObservability, noopObservability, type Observability } from '../observability';

const MAX_ATTEMPTS = 100;
const MAX_PENDING = 2;
const MAX_BREADCRUMBS = 12;
const TIMEOUT_MS = 5000;

export interface SentryQaConfig {
  /** An isolated QA project; this adapter is not wired into normal builds. */
  enabled: boolean;
  dsn: string;
  timingSampleRate?: number;
}

interface SentryQaSession {
  observability: Observability;
  /** Abort unsent work and destroy this QA session on permission withdrawal or teardown. */
  stop(): void;
}

const disabled: SentryQaSession = { observability: noopObservability, stop() {} };

function cloudDsn(value: string): string | null {
  try {
    const dsn = new URL(value);
    if (
      dsn.protocol === 'https:' &&
      /^o\d+\.ingest(?:\.(?:us|de))?\.sentry\.io$/.test(dsn.hostname) &&
      /^[a-f0-9]{32}$/.test(dsn.username) &&
      /^\/\d+$/.test(dsn.pathname) &&
      !dsn.password &&
      !dsn.port &&
      !dsn.search &&
      !dsn.hash
    )
      return dsn.href;
  } catch {
    /* incomplete config */
  }
  return null;
}

const hexId = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join('');

export function createSentryQaSession(
  context: MeasurementContext,
  config: SentryQaConfig | null,
  policy: DeliveryPolicy,
  now: () => number,
  send: typeof fetch = fetch,
  // Only a separately authorized release may supply the identity binding. The isolated QA harness does not.
  identity?: Pick<InstallationIdentity, 'current' | 'onReset'>,
): SentryQaSession {
  const dsn = context.environment === 'beta' && config?.enabled === true && cloudDsn(config.dsn);
  if (!dsn) return disabled;
  const rate = config?.timingSampleRate ?? 0.1;
  const inFlight = new Set<AbortController>();
  const breadcrumbs: Breadcrumb[] = [];
  let client: BrowserClient | undefined,
    stopped = false,
    attempts = 0;
  const allowed = () => !stopped && attempts < MAX_ATTEMPTS && policy.allowed() === true && (!identity || !!identity.current());

  const guardedFetch: typeof fetch = async (input, init) => {
    if (!allowed() || inFlight.size >= MAX_PENDING || (typeof navigator !== 'undefined' && navigator.onLine === false))
      throw new Error('QA delivery disabled or unavailable');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    inFlight.add(controller);
    attempts++;
    try {
      return await send(input, {
        ...init,
        signal: controller.signal,
        referrerPolicy: 'no-referrer',
        credentials: 'omit',
        redirect: 'error',
        keepalive: false,
      });
    } finally {
      clearTimeout(timeout);
      inFlight.delete(controller);
    }
  };

  const observability = createObservability(context, { allowed }, now, (record, release) => {
    if (record.kind === 'breadcrumb') {
      if (breadcrumbs.length === MAX_BREADCRUMBS) breadcrumbs.shift();
      breadcrumbs.push({ category: 'tpbus', message: record.name, timestamp: Date.now() / 1000 });
      return;
    }
    // Aggregate metrics remain local to the renderer/feed owners until the native payload audit.
    if (record.kind === 'metric' || (record.kind === 'timing' && !(rate > 0 && rate <= 1 && Math.random() < rate))) return;
    client ??= new BrowserClient({
      dsn,
      transport: options => makeFetchTransport({ ...options, bufferSize: MAX_PENDING }, guardedFetch),
      stackParser: defaultStackParser,
      integrations: [],
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
      sendClientReports: false,
    });
    const id = identity?.current();
    if (identity && !id) return;
    const timestamp = Date.now() / 1000;
    const envelope: Event = {
      event_id: hexId(16),
      timestamp,
      platform: 'javascript',
      environment: release.environment,
      release: `org.hinoka.tpbus.web@${release.bundle_version}`,
      tags: { ...release },
      ...(id ? { user: { id } } : {}),
    };
    // sendEvent takes a fully prepared event. Do not use captureException or a global scope:
    // only the fields constructed here can reach the SDK, even if another client has global handlers.
    if (record.kind === 'error') {
      client.sendEvent({
        ...envelope,
        level: 'error',
        message: record.cause ? `${record.code}:${record.cause}` : record.code,
        // Each cause groups on its own, so one failure class cannot hide inside another.
        fingerprint: record.cause ? ['tpbus', record.code, record.cause] : ['tpbus', record.code],
        ...(record.cause ? { tags: { ...release, cause: record.cause } } : {}),
        breadcrumbs: [...breadcrumbs],
      });
    } else {
      client.sendEvent({
        ...envelope,
        type: 'transaction',
        transaction: record.name,
        transaction_info: { source: 'custom' },
        start_timestamp: timestamp - record.duration_ms / 1000,
        contexts: {
          trace: {
            trace_id: hexId(16),
            span_id: hexId(8),
            op: 'tpbus.operation',
            status: record.outcome === 'ok' ? 'ok' : 'internal_error',
          },
        },
      });
    }
  });

  function stop() {
    stopped = true;
    breadcrumbs.length = 0;
    for (const controller of inFlight) controller.abort();
    // Closing removes the SDK's lifecycle listeners. The transport is already disabled.
    if (client) void Promise.resolve(client.close(TIMEOUT_MS)).catch(() => {});
    client = undefined;
    releaseIdentity?.();
  }
  const releaseIdentity = identity?.onReset(stop);
  return { observability, stop };
}
