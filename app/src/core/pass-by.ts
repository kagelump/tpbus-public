/**
 * New Taipei's feed lists points on freeways and expressways among a route's stops, so its own system can follow the bus there:
 * "國道3號42Km(虛擬站不停靠)", a "virtual stop, not served" (English "Virtual Stop"). Buses drive past them and nobody can board or get
 * off. They stay in the route's sequence, which ETA joins, road shapes and ride tracking are matched to, but are never shown as a stop,
 * named as the way a bus goes, or used by the trip planner.
 */
export const isPassBy = (stop: { name?: string | null }): boolean => !!stop.name && stop.name.includes('虛擬站');
