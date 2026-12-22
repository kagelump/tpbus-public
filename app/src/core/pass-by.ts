/**
 * New Taipei's feed lists points on freeways and expressways among a route's stops, so its own system can follow the bus there:
 * "國道3號42Km(虛擬站不停靠)", a "virtual stop, not served" (English "Virtual Stop"). Buses drive past them and nobody can board or get
 * off. They stay in the route's sequence, which ETA joins, road shapes and ride tracking are matched to, but are never shown as a stop,
 * named as the way a bus goes, counted, or used by the trip planner. The get-off reminder's tracker still follows them as rows, marked
 * `passBy` in its snapshot (core/ride-reminder): the journey bar (core/journey), the phone's own notification and the alert leave them out.
 */
export const isPassBy = (stop: { name?: string | null }): boolean =>
  !!stop.name && (stop.name.includes('虛擬站') || stop.name === 'Virtual Stop');

/** How many of a sequence's rows strictly between two occurrences are such points: what to take off a difference of occurrences. */
export const passBysBetween = (rows: readonly ({ name?: string | null } | null | undefined)[] | undefined, after: number, before: number) =>
  (rows ?? []).filter(v => !!v).filter((v, i) => i > after && i < before && isPassBy(v!)).length;
