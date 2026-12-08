/* global MAP_WAIT, http, json -- Maestro's script globals: the -e variables, its http client and JSON parser */
// Asks the runner (MAP_WAIT, run.mjs) whether the map is drawn, until it is or for 12 answers (about 48 s: each takes about 4 s). It
// never fails the flow: the runner's check of the map-* screenshot that follows is the judge. A failed request (a timeout on a slow
// answer) counts as one answer, not the end of the wait.
if (typeof MAP_WAIT !== 'undefined' && MAP_WAIT) {
  for (let i = 0; i < 12; i++) {
    let drawn;
    try {
      drawn = json(http.get(MAP_WAIT).body).drawn === true;
    } catch {
      drawn = false;
    }
    if (drawn) break;
  }
}
