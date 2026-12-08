// What a flow attempt's app log (app.log: the unified log on iOS, logcat on Android) says about why it failed.

/**
 * The basemap requests the app logged as failed, one entry per host and error with its count, e.g.
 * `tiles.example.org: The request timed out. ×3`; empty when there are none. The iOS renderer logs each as
 * `MapLibre error: Requesting: <url> failed with error: … "<description>" …`.
 */
export function basemapFailures(log) {
  const seen = new Map();
  for (const m of log.matchAll(/MapLibre error: Requesting: https?:\/\/([^/\s]+)[^\n]*? failed with error: [^\n]*?"([^"\n]+)"/g)) {
    const key = `${m[1]}: ${m[2]}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return [...seen].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k));
}
