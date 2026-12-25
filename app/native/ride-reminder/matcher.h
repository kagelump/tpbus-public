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
/* For a complete road shape: the alert also comes as with stop order, so that a position beside the road does not lose it. A sure place on
   the road before the last leg outweighs that. Without this call the road alone decides, as in the TypeScript reference matcher. */
void ride_matcher_use_legs(RideMatcher *matcher);
/* The geometry is the road, but between some stops it is only a straight line. Progress comes from the road where the bus is on it; the
   alert also comes as with stop order, so that a gap near the destination cannot hold it back. */
void ride_matcher_use_road_gaps(RideMatcher *matcher);
/* The bus only drives past this stop index: it is matched like the others, but "next stop" counts from the last stop not marked. */
void ride_matcher_mark_pass_by(RideMatcher *matcher, int stop);
/* A location-only alert never reports stop order or ETA. Set the approach to NaN if unknown. */
RideMatcher *ride_matcher_create_proximity(double lon, double lat, double from_lon, double from_lat);
/* How far out, in metres, a location-only alert may go: the page knows how near the bus comes on the way to the stop before. Kept between 20 and 400;
   130 when not told, or NaN. Once the bus was seen to leave the stop before, at least 130. */
void ride_matcher_warn_within(RideMatcher *matcher, double metres);
/* How far out, in metres, the location-only ride's early "get ready" step may go: within it the bus comes only on its way to the
   destination (the page knows). 600 at most; none under 300, or when not told. */
void ride_matcher_ready_within(RideMatcher *matcher, double metres);
/* Whether, as of the latest fix, the bus is about a minute away: time for "get ready", which the runtime gives once. It is no alert of
   the matcher's, and changes nothing about the one that follows. */
bool ride_matcher_ready(const RideMatcher *matcher);
void ride_matcher_destroy(RideMatcher *matcher);
bool ride_matcher_change(RideMatcher *matcher, int destination, double now_ms);
RideMatchResult ride_matcher_fix(RideMatcher *matcher, double lon, double lat, double accuracy,
                                 double timestamp, double now, double speed, double bearing);
/* On a long last leg the alert waits until the destination is near. This is the time (of the fixes' clock) by which it goes out without
   another good fix, or 0 when it is not waiting. A fix that is no good then raises it by itself; with no fix at all the runtime asks
   `ride_matcher_silent`, which gives that alert once the time has come and else a stale result. */
double ride_matcher_alert_by(const RideMatcher *matcher);
RideMatchResult ride_matcher_silent(const RideMatcher *matcher, double now);
/* Seconds to the destination for the rider to read, as of the latest fix, or -1 when not known: from the way and the stops left and the
   pace of the ride so far. A result's `estimated_seconds` is at the bus's present speed, which the alert goes by: at a stop it runs away. */
double ride_matcher_seconds_left(const RideMatcher *matcher);
#endif
