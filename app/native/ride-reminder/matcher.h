#ifndef TPBUS_RIDE_MATCHER_H
#define TPBUS_RIDE_MATCHER_H
#include <stdbool.h>

typedef struct RideMatcher RideMatcher;

enum RideMatchState { RIDE_ACQUIRING, RIDE_UNCERTAIN, RIDE_TRACKING, RIDE_APPROACHING, RIDE_MISSED };
enum RideFixReason { RIDE_VALID, RIDE_STALE, RIDE_INACCURATE, RIDE_OFF_ROUTE, RIDE_AMBIGUOUS, RIDE_MOTION };
enum RideAlert { RIDE_NO_ALERT, RIDE_NEXT_STOP, RIDE_QUALIFIED };

typedef struct {
    int state, reason, alert, last_passed, next, remaining;
    bool high_confidence;
    double distance, estimated_seconds;
} RideMatchResult;

/* Stop positions are validated against cumulative geometry. The matcher owns its copied geometry. */
RideMatcher *ride_matcher_create(const double *lon_lat, int count, const int *vertices,
                                const double *metres, int stops, int destination, int boarding);
/* The vertices are stop locations. Progress needs a recent fix at a stop, and there is no distance or ETA. The alert comes once the
   movement so far fits the bus having left the last stop before the destination, and it is near the destination in a straight line. */
void ride_matcher_use_stop_sequence(RideMatcher *matcher);
/* The bus only drives past this stop index: it is matched like the others, but "next stop" counts from the last stop not marked. */
void ride_matcher_mark_pass_by(RideMatcher *matcher, int stop);
/* A location-only alert never reports stop order or ETA. Set the approach to NaN if unknown. */
RideMatcher *ride_matcher_create_proximity(double lon, double lat, double from_lon, double from_lat);
void ride_matcher_destroy(RideMatcher *matcher);
bool ride_matcher_change(RideMatcher *matcher, int destination, double now_ms);
RideMatchResult ride_matcher_fix(RideMatcher *matcher, double lon, double lat, double accuracy,
                                 double timestamp, double now, double speed, double bearing);
#endif
