import { describe, it, expect } from 'vitest';
import { parseDeepLink } from '../src/core/deeplink';

describe('launch links', () => {
  it('reads a stop link, encoded or not', () => {
    expect(parseDeepLink('#/stop/place:tpe:L123')).toEqual({ kind: 'stop', placeId: 'place:tpe:L123' });
    expect(parseDeepLink(`#/stop/${encodeURIComponent('place:ntpc:L9')}`)).toEqual({ kind: 'stop', placeId: 'place:ntpc:L9' });
  });
  it('reads a route link with an optional direction', () => {
    expect(parseDeepLink('#/route/tpe%3A10417')).toEqual({ kind: 'route', routeId: 'tpe:10417' });
    expect(parseDeepLink('#/route/ntpc:17700/0')).toEqual({ kind: 'route', routeId: 'ntpc:17700', direction: 0 });
    expect(parseDeepLink('#/route/ntpc:17700/1')).toEqual({ kind: 'route', routeId: 'ntpc:17700', direction: 1 });
    expect(parseDeepLink('#/route/tpe:1/2')).toBeNull(); // not a direction
  });
  it('is no link for anything else', () => {
    for (const h of ['', '#', '#/', '#/stop/', '#/route/', '#/about', 'stop/x']) expect(parseDeepLink(h), h).toBeNull();
  });
  it('treats a broken percent-escape as no link instead of throwing', () => {
    for (const h of ['#%', '#/stop/%', '#/stop/%E0%A4', '#/stop/abc%zz', '#/route/%', '#/route/%E5%8F/1', '#/x%'])
      expect(parseDeepLink(h), h).toBeNull();
  });
});
