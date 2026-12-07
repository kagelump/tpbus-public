// #272's test list (renderer context scalability), written down before the change as pending tests (#392). The cases that hold on the
// v1 wire are now tests beside the code they drive (#272):
// - one transaction per action: route open and close, rapid tap/close before a camera command or cancel, replay at the current epoch
//   (tests/scene-presenter.test.ts, 'one transaction per action (#272)');
// - stop and route close, repeated no-op, language change, data refresh, the previous place's islands and crossings cleared on a switch,
//   no read of the city's place list on a tap (tests/native-map-host.test.ts, 'context transactions (#272)');
// - at >= 12k sides: no citywide walk, one context commit per route open or close, bytes per tap under a fixed budget
//   (tests/renderer-scale.test.ts).
// Still pending: the cases below need the per-part context of contract §19 (C1–C3, C6), pending owner ratification (#270). The PR that
// implements them turns each `it.todo` into a test beside the code it drives and deletes it here.
import { describe, it } from 'vitest';

describe('#272 context transactions (pending until contract §19 is ratified)', () => {
  describe('ordinary taps send small emphasis state, not the context again', () => {
    it.todo('selected-side switch: sends the emphasis channel only, in one transaction, with the same context epoch');
    it.todo('route open: sends route occurrences and route lines as their own channels; the stop catalog stays resident');
  });

  describe('races', () => {
    it.todo('stale async results: a late lane/island/crossing arrival for a closed or replaced stop is rejected by its epoch, not sent');
    it.todo('late async arrivals for the open stop coalesce and send only the channels they change');
  });
});
