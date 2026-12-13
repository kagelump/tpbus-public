// The zoom the YouBike stations show from (core/bike-stations.ts), in a module of its own: the app root reads it to know when to load
// the stations' chunk, and importing core/bike-stations there would pull the whole catalog reader into the launch bundle.

/** Below this zoom the map draws no bike stations: at city scale ~3,500 badges would bury the bus stops. */
export const BIKE_MIN_ZOOM = 15;
/** The badges fade in over this much zoom above BIKE_MIN_ZOOM; a tap finds them only once they are fully drawn. */
export const BIKE_FADE_ZOOM = 0.3;
/** Load the stations this far below BIKE_MIN_ZOOM, so they are there when the map gets there. */
export const BIKE_LOAD_ZOOM = BIKE_MIN_ZOOM - 1;
