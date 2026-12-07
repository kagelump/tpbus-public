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
const REQUEST_TIMEOUT_MS = 5000;

export interface PostHogQaConfig {
  /** Explicit authorization for an isolated QA session, never a production project token. */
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
 * Sends only explicit events against a QA project. The browser SDK's offline retry queue cannot be reliably
 * cancelled on withdrawal. A single first-party call to PostHog's public Capture API has no replay mechanism.
 */
export function createPostHogQaSession(
  context: MeasurementContext,
  config: PostHogQaConfig | null,
  policy: DeliveryPolicy,
  send: typeof fetch = fetch,
  // Only a separately authorized release may supply the identity binding. The isolated QA harness does not.
  identity?: Pick<InstallationIdentity, 'current' | 'onReset'>,
): PostHogQaSession {
  if (context.environment !== 'beta' || config?.enabled !== true || !/^phc_[a-zA-Z0-9]{8,128}$/.test(config.projectToken)) return disabled;
  if (!Object.hasOwn(endpoint, config.region)) return disabled;
  const url = endpoint[config.region],
    token = config.projectToken;
  const inFlight = new Set<AbortController>();
  let stopped = false,
    attempts = 0,
    distinctId: string | undefined;
  const allowed = () => !stopped && attempts < MAX_REQUESTS_PER_RUN && policy.allowed() === true && (!identity || !!identity.current());
  const analytics = createAnalytics(context, { allowed }, async ({ event, schema_version }, release) => {
    if (inFlight.size >= MAX_IN_FLIGHT || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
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
    }
  });
  function stop() {
    stopped = true;
    distinctId = undefined;
    for (const controller of inFlight) controller.abort();
    releaseIdentity?.();
  }
  const releaseIdentity = identity?.onReset(stop);
  return { analytics, stop };
}
