import type { StaticIndex } from './types';

/** Sources in this index that have no branch-id -> route-id entries (`routeIdByPath`): their live buses cannot be placed on a route. */
export function missingPathSources(index: Pick<StaticIndex, 'sources' | 'routeIdByPath'>): string[] {
  const keys = Object.keys(index.routeIdByPath ?? {});
  return (index.sources ?? ['tpe']).filter(s => !keys.some(k => k.startsWith(`${s}:P`)));
}

/**
 * The cities (source namespaces) whose buses can serve these boarding sides, from the routes that visit them. A Taipei-only stop needs only the Taipei
 * feed; polling New Taipei's citywide blob for it would be wasted bandwidth and parsing.
 */
export function sourcesServing(index: Pick<StaticIndex, 'visitsByLocation'>, locationIds: readonly string[]): string[] {
  const out = new Set<string>();
  for (const id of locationIds)
    for (const v of index.visitsByLocation[id] ?? []) {
      const i = v.routeId.indexOf(':');
      if (i > 0) out.add(v.routeId.slice(0, i));
    }
  return [...out];
}
