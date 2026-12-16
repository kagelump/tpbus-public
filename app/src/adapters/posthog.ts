import { createAnalytics, noopAnalytics, type Analytics } from '../analytics';
import type { InstallationIdentity } from '../core/installation-identity';
import { measurementContext, type MeasurementContext } from '../measurement/context';
import type { DeliveryPolicy } from '../measurement/delivery';
import type { ExceptionProperties } from '../measurement/exceptions';

const endpoint = {
  us: 'https://us.i.posthog.com/i/v0/e/',
  eu: 'https://eu.i.posthog.com/i/v0/e/',
} as const;

const MAX_REQUESTS_PER_RUN = 100;
const MAX_IN_FLIGHT = 2;
/**
 * Events that wait for a free request slot. A burst used to drop everything past the second request (a ride's end, then three
 * events, never arrived). Waiting events live only in memory and are cleared on stop.
 */
const MAX_WAITING = 8;
const REQUEST_TIMEOUT_MS = 5000;

export interface PostHogQaConfig {
  /** The build is set up for PostHog: the QA project in a QA build, the production project in a release build. */
  enabled: boolean;
  region: keyof typeof endpoint;
  projectToken: string;
}

interface PostHogQaSession {
  analytics: Analytics;
  /**
   * Sends one `$exception` for PostHog error tracking, which bills it to the error-tracking allowance, not product analytics. The
   * caller shapes and limits it (measurement/exceptions.ts); it goes through the same switch, queue and request limits as events.
   */
  captureException(exception: ExceptionProperties): void;
  /** Call synchronously on withdrawal, disablement or teardown. Never reuse a stopped session. */
  stop(leaving?: boolean): void;
}

const disabled: PostHogQaSession = { analytics: noopAnalytics, captureException() {}, stop() {} };

/**
 * Sends only explicit events, to the project the build names (QA builds and the local fixture: the QA project). The browser SDK's offline retry queue cannot be reliably
 * cancelled on withdrawal. A single first-party call to PostHog's public Capture API has no replay mechanism.
 */
export function createPostHogQaSession(
  context: MeasurementContext,
  config: PostHogQaConfig | null,
  policy: DeliveryPolicy,
  send: typeof fetch = fetch,
  // The installed app (QA or release) supplies the installation ID; the local browser fixture does not.
  identity?: Pick<InstallationIdentity, 'current' | 'onReset'>,
): PostHogQaSession {
  if (
    (context.environment !== 'beta' && context.environment !== 'production') ||
    config?.enabled !== true ||
    !/^phc_[a-zA-Z0-9]{8,128}$/.test(config.projectToken)
  )
    return disabled;
  if (!Object.hasOwn(endpoint, config.region)) return disabled;
  const url = endpoint[config.region],
    token = config.projectToken;
  const inFlight = new Set<AbortController>();
  let stopped = false,
    attempts = 0,
    distinctId: string | undefined;
  const allowed = () => !stopped && attempts < MAX_REQUESTS_PER_RUN && policy.allowed() === true && (!identity || !!identity.current());
  type Pending = { event: string; properties: Record<string, unknown> };
  const waiting: Pending[] = [];
  const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
  /** Sends waiting events, oldest first, while a slot is free. A withdrawal or going offline clears them: nothing is kept for later. */
  const pump = () => {
    while (inFlight.size < MAX_IN_FLIGHT && waiting.length) {
      if (!allowed() || offline()) {
        waiting.length = 0;
        return;
      }
      void deliver(waiting.shift()!).catch(() => {});
    }
  };
  const post = (pending: Pending) => {
    if (!allowed()) {
      waiting.length = 0;
      return;
    }
    // A full queue gives up an exception before a usage event (a burst of errors must not cost a session's summary), and otherwise
    // its oldest event, so the end of a burst is the part that survives.
    if (waiting.length >= MAX_WAITING) {
      const exception = waiting.findIndex(p => p.event === '$exception');
      if (exception >= 0) waiting.splice(exception, 1);
      else if (pending.event === '$exception') return;
      else waiting.shift();
    }
    waiting.push(pending);
    pump();
  };
  const deliver = async ({ event, properties }: Pending): Promise<void> => {
    // getRandomValues also works in WebViews where a custom scheme isn't a secure context.
    const id = identity
      ? identity.current()
      : (distinctId ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''));
    if (!id) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    inFlight.add(controller);
    attempts++;
    try {
      await send(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: token,
          event,
          distinct_id: id,
          properties: { ...properties, $process_person_profile: false, $geoip_disable: true },
        }),
        // A summary sent as the app goes to the background must outlive the page's suspension.
        keepalive: true,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
      inFlight.delete(controller);
      pump();
    }
  };
  const analytics = createAnalytics(context, { allowed }, ({ event, schema_version }, release) =>
    post({ event: event.name, properties: { ...release, ...event.properties, schema_version } }),
  );
  const release = measurementContext(context);
  const captureException = (exception: ExceptionProperties) => {
    if (release) post({ event: '$exception', properties: { ...release, ...exception } });
  };
  /** `leaving`: the page is going away, not a withdrawal, so waiting events go out now and requests in flight are left to finish. */
  function stop(leaving = false) {
    if (leaving) while (waiting.length && allowed() && !offline()) void deliver(waiting.shift()!).catch(() => {});
    stopped = true;
    distinctId = undefined;
    waiting.length = 0;
    if (!leaving) for (const controller of inFlight) controller.abort();
    releaseIdentity?.();
  }
  const releaseIdentity = identity?.onReset(stop);
  return { analytics, captureException, stop };
}
