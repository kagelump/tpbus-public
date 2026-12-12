// The page's service alerts (core/service-alerts.ts, data/alert-feed.ts): both cities' alert feeds, fetched when a stop or route first
// asks and again when that copy is FRESH_MS old, never at launch and never on a timer. A city whose feed fails keeps its last good
// alerts; a failure never touches arrivals, which come from other feeds. The validity windows are checked when an alert is shown, so an
// old copy shows no lapsed alert.
import { alertBook, EMPTY_ALERT_BOOK, mergeAlerts, type AlertBook, type ServiceAlert } from '../core/service-alerts';
import type { City } from '../core/types';
import type { Clock, Log } from '../ports';

/** How old a copy may get before a stop or route asks again. The feed changes during the day (same-day closures are added). */
export const ALERTS_FRESH_MS = 15 * 60_000;
/** After a failed fetch, the earliest a city is asked again. */
export const ALERTS_RETRY_MS = 2 * 60_000;

export interface ServiceAlertsDeps {
  cities: readonly City[];
  /** One city's alerts (data/alert-feed.ts fetchAlertFeed); rejects on a network or parse failure. */
  fetch(city: City): Promise<ServiceAlert[]>;
  /** Called when the merged alerts changed: repaint the open stop or route. */
  onChange(): void;
  clock: Clock;
  log?: Log;
}

interface CityState {
  alerts: ServiceAlert[] | null;
  /** When the last attempt finished (good or not), and whether it failed. */
  at: number;
  failed: boolean;
  inFlight: boolean;
}

export class ServiceAlerts {
  private readonly cities = new Map<City, CityState>();
  private current: AlertBook = EMPTY_ALERT_BOOK;
  /** The merged alerts as last published, to tell a real change from a refresh that brought the same notices. */
  private signature = '[]';

  constructor(private readonly d: ServiceAlertsDeps) {
    for (const c of d.cities) this.cities.set(c, { alerts: null, at: -Infinity, failed: false, inFlight: false });
  }

  /** The alerts held now (possibly none yet). Does not fetch: call `want` where a screen shows them. */
  book(): AlertBook {
    return this.current;
  }

  /** A screen that shows alerts is open: fetch any city whose copy is missing or old. Cheap to call on every render. */
  want(): void {
    const now = this.d.clock.now();
    for (const [city, s] of this.cities) {
      if (s.inFlight) continue;
      const due = s.failed ? s.at + ALERTS_RETRY_MS : s.alerts ? s.at + ALERTS_FRESH_MS : -Infinity;
      if (now < due) continue;
      s.inFlight = true;
      const t0 = this.d.log?.mark();
      this.d.fetch(city).then(
        alerts => {
          Object.assign(s, { alerts, at: this.d.clock.now(), failed: false, inFlight: false });
          this.d.log?.line(`alerts ${city}`, t0, { n: alerts.length });
          this.rebuild();
        },
        (e: unknown) => {
          Object.assign(s, { at: this.d.clock.now(), failed: true, inFlight: false });
          this.d.log?.line(`alerts ${city} failed`, t0, { error: String(e) });
        },
      );
    }
  }

  private rebuild(): void {
    const lists = [...this.cities.values()].flatMap(s => (s.alerts ? [s.alerts] : []));
    const merged = mergeAlerts(lists),
      signature = JSON.stringify(merged);
    if (signature === this.signature) return; // same notices: no repaint, so an open strip keeps its state and focus
    this.signature = signature;
    this.current = alertBook(merged);
    this.d.onChange();
  }
}
