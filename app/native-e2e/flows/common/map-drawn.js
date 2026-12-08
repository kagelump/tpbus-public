/* global MAP_WAIT, http, json -- Maestro's script globals: the -e variables, its http client and JSON parser */
// Asks the runner (MAP_WAIT, run.mjs) whether the map is drawn, until it is or for about 48 s: each answer takes up to 4 s. It never
// fails the flow: the runner's check of the map-* screenshot that follows is the judge.
if (typeof MAP_WAIT !== 'undefined' && MAP_WAIT) {
  for (let i = 0; i < 12; i++) {
    let drawn;
    try {
      drawn = json(http.get(MAP_WAIT).body).drawn === true;
    } catch {
      break; // no runner to ask
    }
    if (drawn) break;
  }
}
