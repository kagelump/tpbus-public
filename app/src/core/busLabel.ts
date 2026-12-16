import { routeNameText, type Lang } from './i18n';
import type { StaticIndex } from './types';

/** The text above a bus: its route name in the UI language (English when supplied, else Chinese), or the bare route number if the route is unknown. */
export function busRouteLabel(index: Pick<StaticIndex, 'routes'>, lang: Lang, routeId: string): string {
  const r = index.routes[routeId];
  return r ? routeNameText(lang, r.name, r.nameEn) : routeId.replace(/^[a-z]+:R/, '');
}
