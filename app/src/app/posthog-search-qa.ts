import { createPostHogQaSession } from '../adapters/posthog';
import { noopAnalytics, type Analytics } from '../analytics';

type Inputs = {
  development: boolean;
  native: boolean;
  location: () => URL;
  bundleVersion: string;
  projectToken: string | undefined;
  region: string | undefined;
};

const searchEvents = new Set(['search_started', 'search_results_shown', 'search_no_results', 'search_abandoned', 'search_unavailable']);
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Explicit, per-page QA for synthetic browser searches. Never used by a release build. */
export function createPostHogSearchQa(inputs: Inputs, send?: typeof fetch) {
  const eligible = () => {
    if (!inputs.development || inputs.native) return false;
    const url = inputs.location();
    return (url.protocol === 'http:' || url.protocol === 'https:') && localHosts.has(url.hostname) && url.searchParams.has('fixture');
  };
  const { projectToken, region } = inputs;
  if (!eligible() || !projectToken || (region !== 'us' && region !== 'eu')) return undefined;
  let session: ReturnType<typeof createPostHogQaSession> | undefined;
  const stop = () => {
    session?.stop();
    session = undefined;
  };
  const start = () => {
    if (!eligible()) return false;
    if (session) return true;
    const next = createPostHogQaSession(
      { environment: 'beta', platform: 'web', bundle_version: inputs.bundleVersion },
      { enabled: true, region, projectToken },
      { allowed: eligible },
      send,
    );
    if (next.analytics === noopAnalytics) return false;
    session = next;
    return true;
  };
  const analytics: Analytics = {
    track(event) {
      if (!eligible()) {
        stop();
        return;
      }
      if (searchEvents.has(event.name)) session?.analytics.track(event);
    },
  };
  return { analytics, controls: Object.freeze({ start, stop }) };
}
