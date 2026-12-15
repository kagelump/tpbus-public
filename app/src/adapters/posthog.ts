import { createAnalytics, noopAnalytics, type Analytics } from '../analytics';
import type { InstallationIdentity } from '../core/installation-identity';
import type { MeasurementContext } from '../measurement/context';
import type { DeliveryPolicy } from '../measurement/delivery';

const endpoint = {
  us: 'https://us.i.posthog.com/i/v0/e/',
  eu: 'https://eu.i.posthog.com/i/v0/e/',
} as const;

const MAX_REQUESTS_PER_RUN = 100;
const MAX_IN_FLIGHT = 2;
/**
 * Events that wait for a free request slot. A burst (a ride's end sends alerted, ride quality and ended in one tick) used to drop
 * everything past the second request: no `reminder_ended` ever arrived. Waiting events live only in memory and are cleared on stop.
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
  /** Call synchronously on withdrawal, disablement or teardown. Never reuse a stopped session. */
  stop(): void;
}

const disabled: PostHogQaSession = { analytics: noopAnalytics, stop() {} };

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
  type Pending = Parameters<NonNullable<Parameters<typeof createAnalytics>[2]>>;
  const waiting: Pending[] = [];
  const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
  /** Sends waiting events, oldest first, while a slot is free. A withdrawal or going offline clears them: nothing is kept for later. */
  const pump = () => {
    while (inFlight.size < MAX_IN_FLIGHT && waiting.length) {
      if (!allowed() || offline()) {
        waiting.length = 0;
        return;
      }
      void deliver(...waiting.shift()!).catch(() => {});
    }
  };
  const post = (record: Pending[0], release: Pending[1]) => {
    if (!allowed()) {
      waiting.length = 0;
      return;
    }
    // A full queue gives up its oldest event, so the end of a burst (a ride's `reminder_ended`) is the part that survives.
    if (waiting.length >= MAX_WAITING) waiting.shift();
    waiting.push([record, release]);
    pump();
  };
  const deliver = async ({ event, schema_version }: Pending[0], release: Pending[1]): Promise<void> => {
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
          event: event.name,
          distinct_id: id,
          properties: { ...release, ...event.properties, schema_version, $process_person_profile: false, $geoip_disable: true },
        }),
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
  const analytics = createAnalytics(context, { allowed }, post);
  function stop() {
    stopped = true;
    distinctId = undefined;
    waiting.length = 0;
    for (const controller of inFlight) controller.abort();
    releaseIdentity?.();
  }
  const releaseIdentity = identity?.onReset(stop);
  return { analytics, stop };
}
