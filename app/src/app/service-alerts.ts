// app/service-alerts: the service alerts' own chunk (services/service-alerts, core/service-alerts, ui/service-alerts, data/alert-feed),
// loaded with the first stop or route sheet, so none of it is in the launch bundle. The screens ask it for ready markup and the ids
// to mark: features/stop/view and ui/route-detail import none of it.
import { alertsAtLocation, alertsOnRoute } from '../core/service-alerts';
import type { Lang } from '../core/i18n';
import type { Direction, Id, StaticIndex } from '../core/types';
import { fetchAlertFeed } from '../data/alert-feed';
import { FEED_HOSTS } from '../data/transit-feeds';
import type { Clock, Log } from '../ports';
import { ServiceAlerts } from '../services/service-alerts';
import { alertRouteName, renderRouteAlertsHtml, renderStopAlertsHtml } from '../ui/service-alerts';

/** A stop side's notices, ready to show: the strip's markup ('' for none) and the visits to mark (`routeId|stopId`). */
export interface StopAlertsView {
  html: string;
  visits: ReadonlySet<string>;
}
/** A route direction's notices, ready to show: the block's markup ('' for none) and the stop ids to tag. */
export interface RouteAlertsView {
  html: string;
  stops: ReadonlySet<Id>;
}
export const NO_STOP_ALERTS: StopAlertsView = { html: '', visits: new Set() };
export const NO_ROUTE_ALERTS_VIEW: RouteAlertsView = { html: '', stops: new Set() };

export interface AlertScreens {
  /** A screen that shows alerts is open: fetch what is missing or old (services/service-alerts `want`). */
  want(): void;
  atStop(index: StaticIndex, locationId: Id, now: number, lang: Lang): StopAlertsView;
  onRoute(routeId: Id, direction: Direction, stopIds: readonly Id[], now: number, lang: Lang): RouteAlertsView;
}

export function createAlertScreens(o: { onChange(): void; clock: Clock; log?: Log }): AlertScreens {
  const service = new ServiceAlerts({
    cities: ['tpe', 'ntpc'],
    fetch: city => fetchAlertFeed(FEED_HOSTS[city], city),
    onChange: o.onChange,
    clock: o.clock,
    log: o.log,
  });
  return {
    want: () => service.want(),
    atStop(index, locationId, now, lang) {
      const at = alertsAtLocation(service.book(), index.visitsByLocation[locationId], now);
      if (!at.alerts.length) return NO_STOP_ALERTS;
      return { html: renderStopAlertsHtml(at, alertRouteName(index.routes, lang), now, lang), visits: at.visits };
    },
    onRoute(routeId, direction, stopIds, now, lang) {
      const on = alertsOnRoute(service.book(), routeId, direction, stopIds, now);
      if (!on.alerts.length) return NO_ROUTE_ALERTS_VIEW;
      return { html: renderRouteAlertsHtml(on, stopIds, now, lang), stops: on.stops };
    },
  };
}
