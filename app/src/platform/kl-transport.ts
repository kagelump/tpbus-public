// How the page reaches Keelung eBus (services/intercity KlTransport). The site sends no CORS headers, so a browser page cannot read it:
// the native app asks through the Capacitor HTTP plugin (in @capacitor/core: no config change, so it ships over the air), the dev server
// through its own proxy (vite.config.ts `/__kl`), and a web build not at all (it shows the timetable, and says so). Tainan's bus site
// (2384.tainan.gov.tw) runs the same vendor API (`prj=tn`) and is reached the same ways (dev proxy `/__tn`). Taoyuan's bus site
// (tao.ibus.lhy.com.tw, feed `ty`) has its own JSON API, also without CORS headers, reached the same ways (dev proxy `/__ty`): one POST
// per direction. Its pages send a CSRF token, but the API answered without one or any cookie (2026-12-13); a 403 would mean that
// changed, and fails the direction like any other error (the stop shows the timetable).
// Hsinchu City's, Hsinchu County's and Yunlin's bus sites (feeds `hz`, `hq`, `yl`; core/hc-eta) run one older build of that system:
// one JSON POST per site route id, answered without a CSRF token or cookie (2026-12-15), reached the same ways (dev proxies `/__hz`,
// `/__hq`, `/__yl`).
// Taichung's bus site (feed `tc`; core/tc-eta) answers GraphQL with no token or cookie (2026-12-15), reached the same ways (dev proxy
// `/__tc`).
// TaiwanBus (feed `tb`; core/tb-eta) answers plain GETs with no key or cookie and no CORS headers (dev proxy `/__tb`).
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { tyRouteId } from '../core/ty-eta';
import { hcRouteId } from '../core/hc-eta';
import { tcQuery } from '../core/tc-eta';
import { tbKey } from '../core/tb-eta';
import type { LiveFeed } from '../core/intercity';
import type { KlTransport } from '../services/intercity';
import { timeoutSignal } from './timeout-signal';

export const KL_ORIGIN = 'https://ebus.klcba.gov.tw';
/** One route direction's stop rows with their ETAs. */
export const KL_ETA_PATH = '/IMP/jsp/rwd_api/ajax_routeinfo_pathattr.jsp';
/** The dev server's proxy to KL_ORIGIN. */
export const KL_DEV_PROXY = '/__kl';
const TIMEOUT_MS = 10_000;
/** Each vendor-API feed's site (core/intercity LiveFeed): the same ETA path, its own origin, dev proxy and `prj`. */
export const FEED_SITES: Record<'tn', { origin: string; devProxy: string; prj: string }> = {
  tn: { origin: 'https://2384.tainan.gov.tw', devProxy: '/__tn', prj: 'tn' },
};
/** Taoyuan's bus site: one direction's stops, ETAs and buses. */
export const TY_ORIGIN = 'https://tao.ibus.lhy.com.tw';
export const TY_LIVE_PATH = '/ibusWeb/api/routeLive/';
export const TY_DEV_PROXY = '/__ty';
const tyBody = (route: number) => ({ routeIds: tyRouteId(route), withShape: false });
/** Hsinchu's and Yunlin's bus sites: one direction's stops and ETAs (and its line, which the site always adds). */
export const HC_SITES: Record<'hz' | 'hq' | 'yl', { origin: string; devProxy: string }> = {
  hz: { origin: 'https://hisatisfy.hccg.gov.tw', devProxy: '/__hz' },
  hq: { origin: 'https://ibus.hsinchu.gov.tw', devProxy: '/__hq' },
  yl: { origin: 'https://ebus.yunlin.gov.tw', devProxy: '/__yl' },
};
export const HC_DETAILS_PATH = '/ibusWeb/ibus_gis/getRouteDetails/';
const isHc = (feed: LiveFeed): feed is 'hz' | 'hq' | 'yl' => feed in HC_SITES;
/** Taichung's bus site: one route's live rows and buses (both directions) per GraphQL request. */
export const TC_ORIGIN = 'https://citybus.taichung.gov.tw';
export const TC_GRAPHQL_PATH = '/ebus/graphql';
export const TC_DEV_PROXY = '/__tc';
/** TaiwanBus (the Highway Bureau's site): one direction's stops and ETAs per GET. It blocks an address that asks too often, so it is
 *  only ever asked from the device itself. */
export const TB_ORIGIN = 'https://www.taiwanbus.tw';
export const TB_LIVE_PATH = '/eBUSPage/Query/ws/getRData.ashx';
export const TB_DEV_PROXY = '/__tb';
const tbQuery = (route: number) => `?type=4&key=${encodeURIComponent(tbKey(route))}`;

const form = (path: number) => ({ id: String(path), goback: '0', prj: 'kl' });
const feedForm = (feed: 'tn', route: number, goback: 0 | 1) => ({
  id: String(route),
  goback: String(goback),
  Lang: 'cht',
  prj: FEED_SITES[feed].prj,
});

/** Through the native HTTP plugin (an app on a device, including one loading the dev server). */
const nativeTransport: KlTransport = {
  async fetchPath(path) {
    const r = await CapacitorHttp.post({
      url: KL_ORIGIN + KL_ETA_PATH,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      data: form(path),
      connectTimeout: TIMEOUT_MS,
      readTimeout: TIMEOUT_MS,
    });
    if (r.status < 200 || r.status >= 300) throw new Error(`Keelung eBus HTTP ${r.status}`);
    return { body: r.data, receivedAt: Date.now() };
  },
  async fetchFeed(feed, route, goback) {
    if (feed === 'ty') {
      const r = await CapacitorHttp.post({
        url: TY_ORIGIN + TY_LIVE_PATH,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Referer: `${TY_ORIGIN}/ibusWeb/routes/` },
        data: tyBody(route),
        connectTimeout: TIMEOUT_MS,
        readTimeout: TIMEOUT_MS,
      });
      if (r.status < 200 || r.status >= 300) throw new Error(`ty HTTP ${r.status}`);
      return { body: r.data, receivedAt: Date.now() };
    }
    if (feed === 'tb') {
      const r = await CapacitorHttp.get({
        url: TB_ORIGIN + TB_LIVE_PATH + tbQuery(route),
        headers: { Accept: 'application/json' },
        connectTimeout: TIMEOUT_MS,
        readTimeout: TIMEOUT_MS,
      });
      if (r.status < 200 || r.status >= 300) throw new Error(`tb HTTP ${r.status}`);
      return { body: r.data, receivedAt: Date.now() };
    }
    if (feed === 'tc') {
      const r = await CapacitorHttp.post({
        url: TC_ORIGIN + TC_GRAPHQL_PATH,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        data: tcQuery(route),
        connectTimeout: TIMEOUT_MS,
        readTimeout: TIMEOUT_MS,
      });
      if (r.status < 200 || r.status >= 300) throw new Error(`tc HTTP ${r.status}`);
      return { body: r.data, receivedAt: Date.now() };
    }
    if (isHc(feed)) {
      const r = await CapacitorHttp.post({
        url: HC_SITES[feed].origin + HC_DETAILS_PATH,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        data: { routeIds: hcRouteId(feed, route, goback) },
        connectTimeout: TIMEOUT_MS,
        readTimeout: TIMEOUT_MS,
      });
      if (r.status < 200 || r.status >= 300) throw new Error(`${feed} HTTP ${r.status}`);
      return { body: r.data, receivedAt: Date.now() };
    }
    const r = await CapacitorHttp.post({
      url: FEED_SITES[feed].origin + KL_ETA_PATH,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      data: feedForm(feed, route, goback),
      connectTimeout: TIMEOUT_MS,
      readTimeout: TIMEOUT_MS,
    });
    if (r.status < 200 || r.status >= 300) throw new Error(`${feed} HTTP ${r.status}`);
    return { body: r.data, receivedAt: Date.now() };
  },
};

/** Through the dev server's proxy (a browser on `npm run dev`). */
const devProxyTransport: KlTransport = {
  async fetchPath(path) {
    const r = await fetch(KL_DEV_PROXY + KL_ETA_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form(path)).toString(),
      signal: timeoutSignal(TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`Keelung eBus HTTP ${r.status}`);
    return { body: await r.text(), receivedAt: Date.now() };
  },
  async fetchFeed(feed, route, goback, signal) {
    if (feed === 'ty') {
      const r = await fetch(TY_DEV_PROXY + TY_LIVE_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(tyBody(route)),
        signal: signal ?? timeoutSignal(TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`ty HTTP ${r.status}`);
      return { body: await r.text(), receivedAt: Date.now() };
    }
    if (feed === 'tb') {
      const r = await fetch(TB_DEV_PROXY + TB_LIVE_PATH + tbQuery(route), {
        headers: { Accept: 'application/json' },
        signal: signal ?? timeoutSignal(TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`tb HTTP ${r.status}`);
      return { body: await r.text(), receivedAt: Date.now() };
    }
    if (feed === 'tc') {
      const r = await fetch(TC_DEV_PROXY + TC_GRAPHQL_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(tcQuery(route)),
        signal: signal ?? timeoutSignal(TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`tc HTTP ${r.status}`);
      return { body: await r.text(), receivedAt: Date.now() };
    }
    if (isHc(feed)) {
      const r = await fetch(HC_SITES[feed].devProxy + HC_DETAILS_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ routeIds: hcRouteId(feed, route, goback) }),
        signal: signal ?? timeoutSignal(TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`${feed} HTTP ${r.status}`);
      return { body: await r.text(), receivedAt: Date.now() };
    }
    const r = await fetch(FEED_SITES[feed].devProxy + KL_ETA_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(feedForm(feed, route, goback)).toString(),
      signal: signal ?? timeoutSignal(TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`${feed} HTTP ${r.status}`);
    return { body: await r.text(), receivedAt: Date.now() };
  },
};

/** This platform's way to Keelung eBus, or null when it has none (a web build). */
export function liveKlTransport(): KlTransport | null {
  if (Capacitor.isNativePlatform()) return nativeTransport;
  if (import.meta.env.DEV) return devProxyTransport;
  return null;
}
