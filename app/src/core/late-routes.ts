// The city route directions whose buses were seen leaving after their published last departure (scripts/build-late-routes.ts writes the
// list, from recorded nights): what is known of their last bus is not enough for the tag (core/last-bus). Only the
// data worker and the planner import it, so the launch script does not carry it.
import late from './late-routes.json';

const LATE: ReadonlySet<string> = /*#__PURE__*/ new Set(late.routes);
/** `key`: `routeId:direction`. */
export const runsLate = (key: string): boolean => LATE.has(key);
