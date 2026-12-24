// Every live bus site's answer read into one shape (core/kl-eta KlDirection). services/intercity loads this with its first request, so
// the parsers stay out of the launch bundle (scripts/launch-budget.mjs).
import { parseHcDirection } from './hc-eta';
import type { IntercityLivePath } from './intercity';
import { parseKlDirection, type KlDirection } from './kl-eta';
import { hcRouteId, isHcFeed } from './live-feed-ids';
import { parseTbDirection } from './tb-eta';
import { parseTcDirection } from './tc-eta';
import { parseTyDirection } from './ty-eta';

/** The answer `body` for the direction `p`, or null when it is not a usable one. */
export function parseLiveDirection(p: IntercityLivePath, body: unknown, receivedAt: number): KlDirection | null {
  const { feed, path, subRoute } = p,
    goback = p.goback ?? 0;
  if (feed === 'ty') return parseTyDirection(body, path, subRoute);
  if (feed === 'tb') return parseTbDirection(body, path, subRoute, receivedAt);
  if (feed === 'tc') return parseTcDirection(body, path, goback, subRoute, receivedAt);
  if (feed && isHcFeed(feed)) return parseHcDirection(body, path, hcRouteId(feed, path, goback), subRoute, receivedAt);
  return parseKlDirection(body, path);
}
