// The page's response to the connection changing, shared by bootstrap.ts and the L3 kernel (step 4.8). Back online: clear the data
// worker's ETA backoff first, then the open route's, the open stop's and the home sheet's watches poll now instead of waiting out a backoff earned while
// offline. Offline: the route's watch pauses unless its timetable is on the phone (core/live-demand `routeEtaNeed`). The route sheet repaints either way.

export interface ConnectivityDeps {
  arrivals: { connectionRestored(): void };
  routeArrivals: { connection(online: boolean): void; repaint(): void };
  stopArrivals: { retryNow(): void };
  /** The home sheet (none in the kernel). */
  home?: { retryNow(): void };
  /** The scheduled regions: one that failed to load is asked for again. */
  regions?: { retry(): Promise<void> };
}

export function connectionChanged(online: boolean, d: ConnectivityDeps): void {
  if (online) d.arrivals.connectionRestored();
  if (online) void d.regions?.retry();
  d.routeArrivals.connection(online);
  if (online) d.stopArrivals.retryNow(); // the stop poller's own state callback paints "loading"
  if (online) d.home?.retryNow();
  d.routeArrivals.repaint();
}
