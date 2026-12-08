// The live downloads of services/ride-service-orders (`RideServiceOrdersDeps`): each city's GetRoute feed, the eBus service pages and
// the bundled snapshot, over today's transport (data/gunzip, data/asset; CapacitorHttp for eBus, which does not allow browser CORS).
import { CapacitorHttp } from '@capacitor/core';
import type { RideServiceOrdersDeps } from '../services/ride-service-orders';
import { asset } from '../data/asset';
import { fetchJsonGz } from '../data/gunzip';
import { FEED_HOSTS } from '../data/transit-feeds';
import { routeServicePaths, type Feed, type RawRoute } from '../data/taipei-parse';
import type { RideServiceSnapshot } from '../core/ride-service-order';

export const liveRideServiceDownloads: Pick<RideServiceOrdersDeps, 'routePaths' | 'page' | 'bundle'> = {
  routePaths: (source, signal) =>
    fetchJsonGz<Feed<RawRoute>>(`${FEED_HOSTS[source]}/GetRoute.gz`, signal).then(feed => routeServicePaths(feed.BusInfo, source)),
  page: (id, timeoutMs) =>
    CapacitorHttp.get({
      url: 'https://ebus.gov.taipei/Route/StopsOfRoute',
      params: { routeid: id },
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
      responseType: 'text',
    }),
  bundle: () => fetchJsonGz<RideServiceSnapshot>(asset('/geo/service-orders.json.gz')),
};
