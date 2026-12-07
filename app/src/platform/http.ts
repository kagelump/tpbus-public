// Live Http over today's transport (data/gunzip.ts: the timeout, the iOS 16.4 abort-signal fallback, gzip without Content-Encoding).
// The transport moves here with the data services (Phase 4); until then this wraps it so nothing is duplicated.
import type { Http, HttpOptions } from '../ports';
import { FETCH_TIMEOUT_MS, fetchJsonGzTimed } from '../data/gunzip';

export const liveHttp: Http = {
  async json<T>(url: string, o: HttpOptions = {}) {
    const { json, receivedAt } = await fetchJsonGzTimed<T>(url, o.signal, o.timeoutMs ?? FETCH_TIMEOUT_MS);
    return { body: json, receivedAt };
  },
};
