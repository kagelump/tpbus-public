#ifndef TPBUS_RIDE_PASSED_H
#define TPBUS_RIDE_PASSED_H

/* After the get-off alert: whether the rider is carried past the stop. A wrong "you've passed it" is worse than none, so it takes good
   positions that follow each other, at a bus's speed, along a part of the route that nothing before the stop comes near. A route that
   ends at the stop, or goes back the way it came, never says so. */
typedef struct RidePassed RidePassed;

enum { RIDE_NOT_PASSED = -1, RIDE_OFF = -2 };

/* The route's stops in order, as longitude and latitude, some of them before the get-off stop at index `destination` and some after it.
   NULL when there is none before or after, or a position is not valid. */
RidePassed *ride_passed_create(const double *lon_lat, int count, int destination);
void ride_passed_destroy(RidePassed *passed);
/* Takes a fix (`timestamp` in ms; `speed` in m/s, NaN when not known). RIDE_NOT_PASSED; RIDE_OFF once the rider has most likely got off, and nothing more is to be said; or
   the index of the next stop the bus comes to, `count` when none is left. */
int ride_passed_fix(RidePassed *passed, double lon, double lat, double accuracy, double timestamp, double speed);
#endif
