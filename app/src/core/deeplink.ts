// The link a launch URL carries in its hash: `#/stop/<place id>` or `#/route/<route id>[/<direction>]`. Pure.

export type DeepLink = { kind: 'route'; routeId: string; direction?: 0 | 1 } | { kind: 'stop'; placeId: string };

/**
 * Parse `location.hash`. Anything that is not one of the two links is null, and so is a link with a broken percent-escape (`#/stop/%`,
 * a truncated `%E5%8F`): a hand-edited or cut-off URL then opens the app on the map instead of stopping the launch with a URIError.
 */
export function parseDeepLink(hash: string): DeepLink | null {
  try {
    const route = /^#\/route\/([^/]+)(?:\/([01]))?$/.exec(hash);
    if (route) {
      const routeId = decodeURIComponent(route[1]!);
      return route[2] === undefined ? { kind: 'route', routeId } : { kind: 'route', routeId, direction: route[2] === '0' ? 0 : 1 };
    }
    const stop = /^#\/stop\/(.+)$/.exec(decodeURIComponent(hash));
    return stop ? { kind: 'stop', placeId: stop[1]! } : null;
  } catch (e) {
    if (e instanceof URIError) return null;
    throw e;
  }
}
