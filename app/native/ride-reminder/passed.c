#include "passed.h"
#include <math.h>
#include <stdbool.h>
#include <stdlib.h>

/* The same places and distances as the page's "You've passed" (src/core/trip/past.ts). */
#define SURE_M 150
#define OFF_M 80
#define CLEAR_M 60
/* A road can leave the straight line between two stops by this share of its length: for a rider not yet seen at the stop. */
#define BEND 0.2
/* Positions jump back by up to this much. */
#define BACK_M 15
#define GOOD_M 30
/* Faster than a bicycle: a rider may get off and take one along the same road. */
#define BUS_MPS 5.5
/* So much of it in a straight line, beyond what the positions may be off by: a walker's place on the route can jump ahead at a corner. */
#define MOVED_MPS 2.5
/* Slower than this by the phone's own measure, it is a bicycle or a walker, or no bus on its way. */
#define SLOW_MPS 5
#define DRIVEN_MS 10000
/* Two fixes farther apart than this do not follow each other. */
#define GAP_MS 15000
/* Seen this near to the stop... */
#define STOP_M 60
/* ...and there for this long, or not carried past it for that long: off the bus, and perhaps on another by now. A bus held for longer than
   that says nothing more either. The latter counts from the first place past it for a rider who came by it unseen. */
#define STAY_MS 60000
#define OFF_MS 180000

typedef struct { double x, y; } Point;
/* A fix beyond the stop: metres along the way, when and where. */
typedef struct { double m, at, accuracy; Point place; } Mark;

struct RidePassed {
    int count, destination;
    double lon, lat, lon_scale;
    double last_fix, at_stop, stay, behind;
    /* The route may come by the stop on its way there: seen at it, the rider may have far to go. */
    bool by_first;
    /* No good fix for a while: the rider may have come by the stop unseen. */
    bool silent;
    bool off;
    double last_good;
    /* The start of the present run at a bus's speed, and its latest fix. */
    bool running;
    Mark from, last;
    Point stops[];
};

static bool valid(double lon, double lat) {
    return isfinite(lon) && isfinite(lat) && fabs(lon) <= 180 && fabs(lat) < 90;
}

/* The distance to the line between two stops, its length and how far along it the nearest point is. */
static double to_leg(Point a, Point b, Point at, double *length, double *share) {
    double dx = b.x - a.x, dy = b.y - a.y, square = dx * dx + dy * dy;
    *length = sqrt(square);
    *share = square > 0 ? fmin(1, fmax(0, ((at.x - a.x) * dx + (at.y - a.y) * dy) / square)) : 0;
    return hypot(a.x + *share * dx - at.x, a.y + *share * dy - at.y);
}

RidePassed *ride_passed_create(const double *lon_lat, int count, int destination) {
    if (!lon_lat || count < 3 || count > 1000 || destination < 1 || destination >= count - 1) return NULL;
    for (int i = 0; i < count; i++) if (!valid(lon_lat[2 * i], lon_lat[2 * i + 1])) return NULL;
    RidePassed *p = calloc(1, sizeof(RidePassed) + sizeof(Point) * (size_t)count);
    if (!p) return NULL;
    p->count = count;
    p->destination = destination;
    p->lon = lon_lat[2 * destination];
    p->lat = lon_lat[2 * destination + 1];
    p->lon_scale = 111320 * cos(p->lat * acos(-1) / 180);
    p->at_stop = p->behind = p->last_fix = p->last_good = -1;
    for (int i = 0; i < count; i++)
        p->stops[i] = (Point){(lon_lat[2 * i] - p->lon) * p->lon_scale, (lon_lat[2 * i + 1] - p->lat) * 111320};
    double length, share;
    for (int i = 1; i < destination; i++)
        if (to_leg(p->stops[i - 1], p->stops[i], p->stops[destination], &length, &share) - BEND * length <= STOP_M) p->by_first = true;
    return p;
}

void ride_passed_destroy(RidePassed *p) { free(p); }

/* Metres along the route from the get-off stop, and the stop that comes next; -1 when not surely on that part of it. */
static double beyond(const RidePassed *p, Point at, int *next) {
    double before = INFINITY, after = INFINITY, way = 0, found = -1, length, share;
    for (int i = 1; i < p->count; i++) {
        double off = to_leg(p->stops[i - 1], p->stops[i], at, &length, &share);
        if (i <= p->destination) {
            before = fmin(before, off - (p->at_stop < 0 || p->by_first ? BEND * length : 0));
            continue;
        }
        if (off < after) {
            after = off;
            found = way + share * length;
            *next = i;
        }
        way += length;
    }
    if (after > OFF_M || before - after < CLEAR_M) return -1;
    if (found >= way - OFF_M) *next = p->count;
    return found;
}

int ride_passed_fix(RidePassed *p, double lon, double lat, double accuracy, double timestamp, double speed) {
    if (!isfinite(timestamp) || (p->last_fix >= 0 && timestamp <= p->last_fix)) return RIDE_NOT_PASSED;
    p->last_fix = timestamp;
    double since_stop = p->at_stop >= 0 ? p->at_stop : p->behind;
    if (p->off || (since_stop >= 0 && timestamp - since_stop > OFF_MS)) return RIDE_OFF;
    /* A run holds over a poor fix, as long as the next good one comes soon. */
    if (!valid(lon, lat) || !isfinite(accuracy) || accuracy <= 0 || accuracy > GOOD_M) return RIDE_NOT_PASSED;
    /* Too long without a good one to know whether the rider is still on the same bus. */
    if (p->last_good >= 0 && timestamp - p->last_good > OFF_MS) {
        p->off = true;
        return RIDE_OFF;
    }
    if (p->last_good >= 0 && timestamp - p->last_good > GAP_MS) p->silent = true;
    double since = p->last_good < 0 ? 0 : timestamp - p->last_good;
    bool first = p->last_good < 0;
    p->last_good = timestamp;
    Point at = {(lon - p->lon) * p->lon_scale, (lat - p->lat) * 111320};
    if (hypot(at.x, at.y) <= STOP_M) {
        if (p->at_stop < 0) p->at_stop = timestamp; else p->stay += since;
        if (p->stay >= STAY_MS) {
            p->off = true;
            return RIDE_OFF;
        }
    }
    int next = p->count;
    double m = beyond(p, at, &next);
    /* The alert came without a position, and the first one is past the stop already. */
    if (first && m >= 0) p->silent = true;
    if (m < 0 || !p->silent) p->behind = -1; else if (p->behind < 0) p->behind = timestamp;
    if (m < 0) {
        p->running = false;
    } else if (!p->running || timestamp - p->last.at > GAP_MS || m < p->last.m - BACK_M) {
        p->running = true;
        p->from = p->last = (Mark){m, timestamp, accuracy, at};
    } else {
        double seconds = (timestamp - p->from.at) / 1000;
        p->last = (Mark){m, timestamp, accuracy, at};
        bool fast = m - p->from.m >= BUS_MPS * seconds;
        double moved = hypot(at.x - p->from.place.x, at.y - p->from.place.y) - hypot(accuracy, p->from.accuracy);
        if (timestamp - p->from.at >= DRIVEN_MS) {
            if (fast && m >= SURE_M && moved >= MOVED_MPS * seconds && (p->at_stop >= 0 || p->silent) && !(speed < SLOW_MPS)) return next;
            /* Slow, or not far enough yet: what counts is the last stretch. */
            if (!fast) p->from = p->last;
        }
    }
    return RIDE_NOT_PASSED;
}
