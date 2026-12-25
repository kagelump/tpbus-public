#include "matcher.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define CANDIDATES 12
#define BOARDING_AFTER 110 /* The first match is at most this far past the boarding stop. */
#define FRESH_MS 15000
#define MAX_GAP_MS 25000
/* The estimate at the present speed holds, counting down, across fixes that do not advance (a light, a repeated fix), for at most this long. */
#define ETA_HOLD_MS 20000
#define MAX_SPEED 32
#define MIN_ALERT_DISTANCE 12
/* On a long last leg (a freeway run can be 27 km) "get off next" as it starts would come up to half an hour early. It waits until the
   destination is this near, by distance or, at the bus's present speed, by time, whichever comes first. A shorter leg alerts as it starts. */
#define LONG_LEG_LEAD 2000
#define LONG_LEG_LEAD_SECONDS 180
/* While it waits, GPS can be lost until past the destination. Each good fix sets a time by which the alert goes out without another one:
   when the bus could be that near, at its speed or this one (100 km/h, a freeway's) if that is more, and never sooner than SILENT_MIN_MS.
   It starts once the bus has driven this far past the last stop: a rider still waiting there is not on the leg. */
#define SILENT_SPEED (100 / 3.6)
#define SILENT_MIN_MS 20000
#define SILENT_FROM 60
/* Forward movement counts once it adds up to 5 m at walking pace or faster within this window, so a bus crawling in traffic at
   3-4 m/s still counts at one fix a second. Past the window the count starts again from the latest fix, as dwell jitter must not add up. */
#define ADVANCE_WINDOW_MS 4000
#define MIN_ADVANCE 5
/* Legs. A second way to follow the ride, beside the road or, in stop order, in place of it. The stops are joined by straight lines, which the road leaves, so the ride is followed as a cost per leg:
   how badly the movement so far fits a bus now between that stop and the next. The cost is counted per metre moved, so that waiting and
   the rate of fixes do not matter, and no single stop has to be seen. */
#define LEG_STEP 25 /* Movement counts once it adds up to this many metres, or the fix's accuracy if that is more. */
#define LEG_UNIT 50 /* Moving this far straight away from the next stop costs 1. */
#define LEG_DETOUR 100 /* So does a way past the stops between that is this much longer than the straight move. */
#define LEG_MAX_COST 8 /* No leg is ever further behind than this, so a wrong guess can be put right. */
#define LEG_LEAD .5 /* The leg to the destination must fit better than every earlier one by this much. */
#define LEG_WIDTH 150 /* How far a road may run from the straight line, at least; a third of its length on long legs. */
/* The bus has left the stop before the destination once it is this far from it (less on a short leg). */
#define LEG_LEFT 60
#define ROAD_BESIDE 32 /* Where the whole road is known: no farther beside it than this, and the fix's accuracy. */
/* On the bus: this far in at most RIDING_MS. No walk is that fast, and a GPS jump is shorter. */
#define RIDING_DISTANCE 60
#define RIDING_MS 20000
/* The minutes the rider reads. A bus's usual time for a way (as the trip planner has it, src/core/planner/network.ts, along the road):
   this fast between stops, faster on what a stretch without stops has beyond the first kilometres, and a halt at each stop it serves. */
#define CITY_SPEED 5.5
#define EXPRESS_SPEED 20
#define EXPRESS_FROM 4800
#define DWELL_SECONDS 20
/* The ride's own pace corrects it: its time so far against the usual time for the way it drove, over about the last PACE_WINDOW seconds,
   with PACE_PRIOR seconds of a usual ride mixed in so that one halt early on does not count for much. */
#define PACE_WINDOW 600
#define PACE_PRIOR 300
#define PACE_FROM 60 /* It counts from this far past where the phone was first placed: until then the rider may be waiting. */
#define PACE_GAP 60 /* Seconds without a good fix, after which the time between is left out. */
#define PACE_STEADY 45 /* The time left goes up only once it is this many seconds (a quarter of it, near the stop) more: a halt is not a delay. */
/* A location-only alert. */
#define NEAR_WARNING 130 /* It goes out this far from the destination, or farther if the page says so, */
#define NEAR_WARNING_MAX 400 /* and never farther than this. */
#define NEAR_WARNING_MIN 20 /* Where the bus comes near on its way to the stop before, not until this near, or until it has left that stop. */
#define NEAR_WARNING_S 30 /* Between the two: this many seconds at the bus's speed. */
#define READY_WITHIN 300 /* "Get ready" goes out this far from the destination, or farther where the bus is fast, */
#define READY_WITHIN_MAX 600 /* and never farther than this. */
#define READY_S 60 /* Between the two: this many seconds at the bus's speed. */
#define READY_AHEAD_S 15 /* Not when the alert itself is nearer than this many seconds. */
#define NEAR_FAR 130 /* Someone never seen this far from the destination is already there: no alert. */
#define NEAR_CLOSER 30 /* The bus must have come this much nearer since it last turned away. */
#define NEAR_STEP 15 /* Movement is counted in steps of this many metres, or the fix's accuracy if that is more. */
#define NEAR_RIDING 3 /* Metres a second: faster than a run. */
#define NEAR_ACCURACY 35
#define NEAR_AT_STOP 45 /* This near the stop before, the bus has been there, */
#define NEAR_LEFT 25 /* and this much farther from it than it came, it has left. Less where the destination is close by. */
#define NEAR_PASSED 60 /* It came this near the destination, */
#define NEAR_GAP 500 /* Metres without a fix that a straight line may bridge on the last leg; half that, and 40 s, before. */
#define NEAR_GONE 90 /* and is this much farther again: it has passed. */
#define RAD 0.017453292519943295

typedef struct { double x, y, s, distance, progress; } Vertex;
typedef struct {
    double progress, lateral, from, advanced_at, speed, anchored_at;
    /* Where and when the current forward count started (the last advance, or the latest fix once the window passed). */
    double mark, mark_at;
    int consecutive, steps, passed, anchored;
    bool reliable;
} Hypothesis;

struct RideMatcher {
    Vertex *vertices;
    bool *pass_by; /* per stop: the bus only drives past it */
    /* last_fix: the newest fix taken (fixes must arrive in order); last_match: the fix the hypotheses come from. */
    double *stops, lon, lat, lon_scale, last_fix, last_match;
    int vertex_count, stop_count, destination, boarding, hypothesis_count;
    /* One fix that matches nothing (a GPS spike, a bad course, one inaccurate fix) is set aside and the track kept; a second in a row
       drops the track as before. 1 while a fix is set aside. */
    int misses;
    bool stop_sequence;
    bool legs; /* follow the ride by legs too: always with stop_sequence, else as the shells ask */
    bool gaps; /* the road shape has gaps */
    bool proximity;
    double approach_x, approach_y;
    double previous_x, previous_y, previous_at, closing_from;
    /* The last estimate (seconds to the stop) and the fix it came from; eta_at 0 when there is none. */
    double eta, eta_at;
    bool has_previous;
    /* Location only. `approach_*` is the stop before, `coming` whether the last step came from its side; `farthest` and `nearest` are
       distances from the destination, `warn_within` the farthest out the alert may go. */
    bool has_approach, seen_approach, left_approach, passes_first, coming;
    double approach_near, approach_far, farthest, nearest, warn_within;
    double ready_within; /* 0: no "get ready" on this ride */
    bool ready;
    int ride_steps;
    /* With `legs` only. leg_cost[k]: the leg from stop k to stop k + 1. `leg_*` is where movement was last counted, `from_*` where it was before that, `ride_*` where the
       present measure of riding began. */
    double *leg_cost, leg_x, leg_y, from_x, from_y, ride_x, ride_y, ride_at, last_x, last_y, last_at, ground_speed;
    int board, alerted; /* alerted: the destination the alert was given for, or -1 */
    bool riding, spiked;
    /* While the alert waits on a long last leg: when it goes out if no good fix comes (0: not waiting), and what it would say. */
    double alert_by;
    RideMatchResult waiting;
    /* The rider's minutes: the last place counted and when, the time spent and the usual time for the way driven (PACE_*). `steady`:
       the seconds last given (0: none), `seconds_left`: the same, or -1 when the latest fix does not say. */
    double pace_progress, pace_at, spent, usual, seconds_left, steady;
    bool placed, paced;
    Hypothesis hypotheses[CANDIDATES];
};

static bool coordinate(double lon, double lat) {
    return isfinite(lon) && fabs(lon) <= 180 && isfinite(lat) && fabs(lat) < 90;
}

RideMatcher *ride_matcher_create(const double *coordinates, int count, const int *indices,
                                const double *metres, int stops, int destination, int boarding) {
    if (!coordinates || !indices || !metres || count < 2 || count > 50000 ||
        stops < 2 || stops > 1000 || boarding < -1 || destination <= (boarding < 0 ? 0 : boarding) ||
        destination >= stops || !coordinate(coordinates[0], coordinates[1])) return NULL;

    RideMatcher *m = calloc(1, sizeof(*m));
    if (!m) return NULL;
    m->vertices = calloc((size_t)count, sizeof(Vertex));
    m->stops = calloc((size_t)stops, sizeof(double));
    m->pass_by = calloc((size_t)stops, sizeof(bool));
    m->leg_cost = calloc((size_t)stops, sizeof(double));
    if (!m->vertices || !m->stops || !m->pass_by || !m->leg_cost) goto invalid;
    m->vertex_count = count;
    m->stop_count = stops;
    m->destination = destination;
    m->boarding = m->board = boarding;
    m->alerted = -1;
    m->lon = coordinates[0];
    m->lat = coordinates[1];
    m->lon_scale = 111320 * cos(m->lat * RAD);
    m->last_fix = m->last_match = m->last_at = m->ride_at = -INFINITY;
    m->seconds_left = -1;
    for (int i = 0; i < count; ++i) {
        double lon = coordinates[i * 2], lat = coordinates[i * 2 + 1];
        if (!coordinate(lon, lat)) goto invalid;
        Vertex *v = &m->vertices[i];
        v->x = (lon - m->lon) * m->lon_scale;
        v->y = (lat - m->lat) * 111320;
        if (i) v->s = v[-1].s + hypot(v->x - v[-1].x, v->y - v[-1].y);
    }
    if (m->vertices[count - 1].s > 1000000) goto invalid;
    for (int i = 0; i < stops; ++i) {
        int index = indices[i];
        if (index < 0 || index >= count || (i && index <= indices[i - 1]) || !isfinite(metres[i])) goto invalid;
        m->stops[i] = m->vertices[index].s;
        if (fabs(metres[i] - m->stops[i]) > 1 || (i && m->stops[i] <= m->stops[i - 1])) goto invalid;
    }
    return m;
invalid:
    ride_matcher_destroy(m);
    return NULL;
}

void ride_matcher_destroy(RideMatcher *m) {
    if (!m) return;
    free(m->vertices);
    free(m->stops);
    free(m->pass_by);
    free(m->leg_cost);
    free(m);
}

void ride_matcher_use_stop_sequence(RideMatcher *m) { m->stop_sequence = m->legs = true; }

void ride_matcher_use_legs(RideMatcher *m) { m->legs = true; }

void ride_matcher_use_road_gaps(RideMatcher *m) { m->legs = m->gaps = true; }

void ride_matcher_mark_pass_by(RideMatcher *m, int stop) {
    if (m->pass_by && stop >= 0 && stop < m->stop_count) m->pass_by[stop] = true;
}

/* The last stop before the destination that the bus serves (the first row when it serves none). */
static int stop_before(const RideMatcher *m) {
    int before = m->destination - 1;
    while (before > 0 && m->pass_by[before]) before--;
    return before;
}

RideMatcher *ride_matcher_create_proximity(double lon, double lat, double from_lon, double from_lat) {
    if (!coordinate(lon, lat) || (lon == 0 && lat == 0)) return NULL;
    RideMatcher *m = calloc(1, sizeof(*m));
    if (!m) return NULL;
    m->proximity = true;
    m->warn_within = NEAR_WARNING;
    m->lon = lon;
    m->lat = lat;
    m->lon_scale = 111320 * cos(lat * RAD);
    m->last_fix = m->last_match = -INFINITY;
    m->seconds_left = -1;
    if (coordinate(from_lon, from_lat)) {
        double dx = (lon - from_lon) * m->lon_scale, dy = (lat - from_lat) * 111320;
        double length = hypot(dx, dy);
        if (length >= 35 && length < 1500) {
            m->has_approach = true;
            m->approach_near = INFINITY;
            m->approach_x = -dx;
            m->approach_y = -dy;
        }
    }
    return m;
}

void ride_matcher_warn_within(RideMatcher *m, double metres) {
    if (isfinite(metres)) m->warn_within = fmin(NEAR_WARNING_MAX, fmax(NEAR_WARNING_MIN, metres));
}

void ride_matcher_ready_within(RideMatcher *m, double metres) {
    m->ready_within = metres >= READY_WITHIN ? fmin(READY_WITHIN_MAX, metres) : 0;
}

bool ride_matcher_ready(const RideMatcher *m) { return m->ready; }

static const Hypothesis *unique(const RideMatcher *m) {
    const Hypothesis *best = NULL;
    for (int i = 0; i < m->hypothesis_count; ++i)
        if (!best || m->hypotheses[i].lateral < best->lateral) best = &m->hypotheses[i];
    if (!best) return NULL;
    for (int i = 0; i < m->hypothesis_count; ++i) {
        const Hypothesis *h = &m->hypotheses[i];
        if (fabs(h->progress - best->progress) > 20 && h->lateral <= best->lateral + 14) return NULL;
    }
    return best;
}

bool ride_matcher_change(RideMatcher *m, int destination, double now) {
    if (m->proximity) return false;
    const Hypothesis *h = unique(m);
    if (destination <= (m->boarding < 0 ? 0 : m->boarding) || destination >= m->stop_count ||
        !h || !h->reliable || h->consecutive < 2 ||
        (m->stop_sequence && (h->anchored < 0 || now - h->anchored_at > 90000)) || !isfinite(now) ||
        now < m->last_match || now - m->last_match > FRESH_MS ||
        m->stops[destination] - h->progress <= MIN_ALERT_DISTANCE) return false;
    m->destination = destination;
    m->eta_at = m->steady = 0; /* the held minutes were to the old stop */
    m->alert_by = 0;
    return true;
}

static Vertex point(const RideMatcher *m, double s) {
    const Vertex *v = m->vertices;
    int lo = 0, hi = m->vertex_count - 2;
    while (lo < hi) {
        int mid = (lo + hi + 1) / 2;
        if (v[mid].s <= s) lo = mid;
        else hi = mid - 1;
    }
    double span = v[lo + 1].s - v[lo].s;
    double u = span > 0 ? fmin(1, fmax(0, (s - v[lo].s) / span)) : 0;
    return (Vertex){.x = v[lo].x + u * (v[lo + 1].x - v[lo].x), .y = v[lo].y + u * (v[lo + 1].y - v[lo].y)};
}

static double margin(const RideMatcher *m, int stop) {
    double end = stop + 1 < m->stop_count ? m->stops[stop + 1] : m->vertices[m->vertex_count - 1].s;
    return fmin(18, fmax(6, (end - m->stops[stop]) * .12));
}

static int passed(const RideMatcher *m, double s, const Hypothesis *previous) {
    int lo = -1, hi = m->stop_count - 1;
    while (lo < hi) {
        int mid = (lo + hi + 1) / 2;
        if (m->stops[mid] <= s + .5) lo = mid;
        else hi = mid - 1;
    }
    int crossed = lo < 0 ? -1 : (s >= m->stops[lo] + margin(m, lo) ? lo : lo - 1);
    if (previous && previous->passed > crossed && s >= m->stops[previous->passed]) return previous->passed;
    return crossed;
}

static RideMatchResult result(int state, int reason) {
    return (RideMatchResult){.state = state, .reason = reason, .last_passed = -1, .next = -1,
                             .remaining = -1, .distance = -1, .estimated_seconds = -1};
}

static double lead(double speed) { return fmax(LONG_LEG_LEAD, speed * LONG_LEG_LEAD_SECONDS); }

/* The alert goes out at `at` unless a good fix moves it, saying what `out` knows. */
static void arm(RideMatcher *m, RideMatchResult out, double at) {
    m->alert_by = at;
    out.state = RIDE_APPROACHING;
    out.reason = RIDE_VALID;
    out.alert = RIDE_QUALIFIED;
    out.high_confidence = false;
    out.estimated_seconds = -1;
    m->waiting = out;
}

/* A fix that places the bus on the last leg, `left` metres from the destination, with the alert still to come. A leg it need not wait on arms nothing. */
static void wait_on(RideMatcher *m, RideMatchResult out, double timestamp, double left, double speed) {
    double beyond = left - lead(speed);
    if (beyond > 0 || m->alert_by > 0) arm(m, out, timestamp + fmax(SILENT_MIN_MS, beyond / fmax(speed, SILENT_SPEED) * 1000));
}

double ride_matcher_alert_by(const RideMatcher *m) { return m->alert_by; }

RideMatchResult ride_matcher_silent(const RideMatcher *m, double now) {
    return m->alert_by > 0 && now >= m->alert_by ? m->waiting : result(RIDE_UNCERTAIN, RIDE_STALE);
}

/* Whether the bus has left the stop before the destination. */
static void follow_approach(RideMatcher *m, double x, double y) {
    if (!m->has_approach) return;
    /* At the stop before while within NEAR_AT_STOP of it; gone from it once farther than the nearest it came. Where the bus came
       by the destination first, as on the other side of the road, it may yet come back to this stop: then it has not left it. */
    const double from = hypot(x - m->approach_x, y - m->approach_y);
    if (m->left_approach) {
        m->approach_far = fmax(m->approach_far, from);
        if (m->passes_first && from < m->approach_far - 30) {
            m->left_approach = false;
            m->approach_near = INFINITY;
        }
    }
    if (!m->seen_approach && from > NEAR_AT_STOP && hypot(x, y) < .6 * hypot(m->approach_x, m->approach_y)) m->passes_first = true;
    if (!m->left_approach) {
        if (from <= NEAR_AT_STOP) {
            m->approach_near = fmin(m->approach_near, from);
            m->seen_approach = true;
        }
        const double left = fmin(NEAR_LEFT, fmax(12, .3 * hypot(m->approach_x, m->approach_y)));
        if (from >= m->approach_near + left) {
            m->left_approach = true;
            m->approach_far = from;
        }
    }
}

/* A location-only ride. Movement is counted in steps of at least NEAR_STEP, from `previous_*`, so the spacing of the fixes, a halt and a
   crawl do not matter. The rider has ridden once two steps in a row were faster than a run. From then on the alert goes out at the
   first fix within the warning distance, if the steps have come nearer by enough since the way last turned away. */
static RideMatchResult proximity_result(RideMatcher *m, double x, double y, double timestamp, double accuracy) {
    if (accuracy > NEAR_ACCURACY) return result(RIDE_UNCERTAIN, RIDE_INACCURATE);
    const RideMatchResult tracking = result(RIDE_TRACKING, RIDE_VALID);
    const double remaining = hypot(x, y);
    if (!m->has_previous) {
        follow_approach(m, x, y);
        m->farthest = remaining;
        m->has_previous = true;
        m->closing_from = remaining;
        m->nearest = INFINITY;
        m->previous_x = x;
        m->previous_y = y;
        m->previous_at = timestamp;
        return tracking;
    }
    const double dx = x - m->previous_x, dy = y - m->previous_y, moved = hypot(dx, dy);
    const double elapsed = (timestamp - m->previous_at) / 1000;
    /* Too far for the time, but the fixes may be that far out: wait for the next one. */
    if (moved > MAX_SPEED * elapsed && moved - 2 * accuracy <= MAX_SPEED * elapsed) return tracking;
    const double speed = moved / elapsed;
    if (speed > MAX_SPEED) { /* a jump: nothing before it says where the bus is headed */
        m->previous_x = x;
        m->previous_y = y;
        m->previous_at = timestamp;
        m->closing_from = remaining;
        m->ride_steps = 0;
        m->coming = false;
        return result(RIDE_TRACKING, RIDE_MOTION);
    }
    m->farthest = fmax(m->farthest, remaining);
    follow_approach(m, x, y);
    const bool last_leg = m->left_approach;
    if (moved >= fmax(NEAR_STEP, accuracy)) {
        m->previous_x = x;
        m->previous_y = y;
        m->previous_at = timestamp;
        m->ground_speed = speed;
        if (speed < NEAR_RIDING) m->ride_steps = 0;
        else if (++m->ride_steps >= 2) m->riding = true;
        /* From the side the bus comes from: once it has been at the stop before, whichever way the road then turns. */
        m->coming = !m->has_approach || m->seen_approach || -(dx * m->approach_x + dy * m->approach_y) >= 0;
        const bool beyond = dx * x + dy * y > 0; /* the destination is behind the bus */
        if (beyond || hypot(x - dx, y - dy) - remaining < .4 * moved) m->closing_from = remaining;
        /* It went by within this step. Not over a long gap, which says too little about the way taken. */
        const bool short_gap = last_leg ? moved <= NEAR_GAP : moved <= NEAR_GAP / 2 && elapsed <= 40;
        if (beyond && m->coming && m->farthest >= NEAR_FAR && short_gap && dx * (x - dx) + dy * (y - dy) < 0)
            m->nearest = fmin(m->nearest, fabs(dx * y - dy * x) / moved);
    } else if (elapsed > 12) { /* standing or crawling: measure the next step from here */
        m->previous_x = x;
        m->previous_y = y;
        m->previous_at = timestamp;
    }
    if (!m->riding || m->farthest < NEAR_FAR) return tracking;
    /* Where the bus comes this near earlier too, only its last leg can pass the destination. */
    if (!last_leg && m->warn_within < NEAR_PASSED + 30) m->nearest = INFINITY;
    else if (m->coming) m->nearest = fmin(m->nearest, remaining);
    /* Gone by without an alert, as when there was no position on the way there. */
    const double passed = m->has_approach ? fmin(NEAR_PASSED, .5 * hypot(m->approach_x, m->approach_y)) : NEAR_PASSED; /* the stop before is no pass */
    if (m->nearest <= passed && remaining >= m->nearest + NEAR_GONE) return result(RIDE_MISSED, RIDE_VALID);
    /* Seen at the stop before and gone from it: 130 m is safe, however near the bus came earlier. */
    const double within = last_leg ? fmax(NEAR_WARNING, m->warn_within) : m->warn_within;
    const double warning = fmin(within, fmax(NEAR_WARNING, m->ground_speed * NEAR_WARNING_S));
    const bool closing = m->closing_from - remaining >= fmax(NEAR_CLOSER, 2 * accuracy);
    /* The bus may still be at the stop before, or on its way there: this step says only that the destination is about a minute away. */
    m->ready = closing && m->coming && remaining <= fmin(m->ready_within, fmax(READY_WITHIN, m->ground_speed * READY_S)) &&
               remaining >= warning + m->ground_speed * READY_AHEAD_S;
    if (m->coming && remaining >= MIN_ALERT_DISTANCE && remaining <= warning && closing) {
        RideMatchResult out = result(RIDE_APPROACHING, RIDE_VALID);
        out.alert = RIDE_QUALIFIED;
        return out;
    }
    return tracking;
}

static RideMatchResult stop_sequence_result(const RideMatcher *m, const Hypothesis *h, double timestamp, double remaining, bool moving) {
    const int dest = m->destination;
    const bool anchored = h->reliable && h->anchored >= 0 && timestamp - h->anchored_at <= 90000;
    if (!anchored) return result(RIDE_UNCERTAIN, RIDE_OFF_ROUTE);
    RideMatchResult out = result(RIDE_TRACKING, RIDE_VALID);
    // Chords can cut across curves and parallel roads. Report progress only within the leg backed by a recent stop fix.
    if (h->passed <= h->anchored && h->passed + 1 < m->stop_count) {
        out.last_passed = h->passed;
        out.next = h->passed + 1;
        out.remaining = dest > h->passed ? dest - h->passed : 0;
        out.high_confidence = true;
    }
    if (h->anchored == dest - 1 && h->passed == dest - 1 && moving && h->lateral <= 16 &&
        remaining >= MIN_ALERT_DISTANCE && remaining <= fmin(160, fmax(40, h->speed * 14))) {
        out.state = RIDE_APPROACHING;
        out.alert = RIDE_QUALIFIED;
    }
    if (h->anchored >= dest && moving && (h->passed >= dest || (dest == m->stop_count - 1 && remaining <= 3)))
        return result(RIDE_MISSED, RIDE_VALID);
    return out;
}

/* A fix that matches nothing: set it aside once and keep the track; a second in a row drops it. */
static void lose(RideMatcher *m) {
    if (m->hypothesis_count && !m->misses) m->misses = 1;
    else m->hypothesis_count = m->misses = 0;
}

/* The fix's candidates on the route, each linked to the hypothesis it continues (none: a fresh start, only when there are no
   hypotheses). Returns the count kept in `next`, or -1 when more than CANDIDATES places fit; `found` counts the places that fit. */
static int collect(RideMatcher *m, double x, double y, double accuracy, double timestamp, double speed, double bearing,
                   Hypothesis *next, int *found) {
    Vertex *v = m->vertices;
    int segments = m->vertex_count - 1, count = 0;
    double elapsed = (timestamp - m->last_match) / 1000;
    *found = 0;
    for (int i = 0; i < segments; ++i) {
        double d = v[i].distance, s = v[i].progress;
        if ((i && d >= v[i - 1].distance) || (i + 1 < segments && d > v[i + 1].distance) ||
            d > fmin(32, fmax(12, accuracy + 6))) continue;
        if (m->boarding >= 0 && (s < m->stops[m->boarding] - 45 || s > m->stops[m->boarding] + BOARDING_AFTER)) continue;
        if (speed >= 3 && speed <= MAX_SPEED && bearing >= 0 && bearing < 360) {
            Vertex a = point(m, s - 10), b = point(m, s + 10);
            double heading = atan2(b.x - a.x, b.y - a.y) / RAD;
            if (fabs(remainder(bearing - heading, 360)) > 75) continue;
        }
        if (++*found > CANDIDATES) return -1;
        const Hypothesis *previous = NULL;
        double best_error = INFINITY;
        for (int j = 0; j < m->hypothesis_count; ++j) {
            const Hypothesis *h = &m->hypotheses[j];
            double travel = s - h->progress;
            if (travel < -fmin(12, accuracy) || travel > MAX_SPEED * elapsed + fmin(20, accuracy)) continue;
            double error = fabs(travel - h->speed * elapsed);
            if (error < best_error) { previous = h; best_error = error; }
        }
        if (m->hypothesis_count && !previous) continue;
        double travel = previous ? s - previous->progress : 0;
        double measured = previous ? fmax(0, travel / elapsed) : 0;
        /* Forward movement since the mark: at least 5 m, at walking pace or faster. */
        double run = previous ? s - previous->mark : 0, span = previous ? (timestamp - previous->mark_at) / 1000 : 0;
        bool advanced = previous && run >= MIN_ADVANCE && span > 0 && run / span >= 1.5 && run / span <= MAX_SPEED;
        bool restart = !previous || advanced || (timestamp - previous->mark_at) > ADVANCE_WINDOW_MS;
        bool expired = !previous || timestamp - previous->advanced_at > FRESH_MS;
        next[count++] = (Hypothesis){
            .progress = s, .lateral = d, .passed = passed(m, s, previous),
            .consecutive = previous ? previous->consecutive + 1 : 1,
            .anchored = previous ? previous->anchored : -1,
            .anchored_at = previous ? previous->anchored_at : -INFINITY,
            .steps = (expired ? 0 : previous->steps) + advanced,
            .from = expired ? (previous ? previous->progress : s) : previous->from,
            .advanced_at = advanced ? timestamp : (previous ? previous->advanced_at : -INFINITY),
            /* An advance's speed is the window's: one fix of a crawl can move 0.2 m after the last moved 4.9. */
            .speed = advanced ? run / span : measured > MAX_SPEED ? 0 : measured,
            .mark = restart ? s : previous->mark,
            .mark_at = restart ? timestamp : previous->mark_at,
            .reliable = accuracy <= 24 && d <= fmin(18, fmax(10, accuracy))
        };
        Hypothesis *candidate = &next[count - 1];
        int near = candidate->passed + 1;
        if (m->stop_sequence && candidate->reliable) {
            for (int stop = near - 1; stop <= near; ++stop) {
                if (stop < 0 || stop >= m->stop_count || fabs(s - m->stops[stop]) > 18) continue;
                Vertex anchor = point(m, m->stops[stop]);
                if (hypot(x - anchor.x, y - anchor.y) <= fmin(20, fmax(10, accuracy))) {
                    candidate->anchored = stop;
                    candidate->anchored_at = timestamp;
                }
            }
        }
    }
    return count;
}

static double from_stop(const RideMatcher *m, int stop, double x, double y) {
    Vertex at = point(m, m->stops[stop]);
    return hypot(x - at.x, y - at.y);
}

/* How far off the straight line of this leg a point is, as a share of what a road may be. */
static double off_leg(const RideMatcher *m, int leg, double x, double y, double accuracy) {
    if (leg + 1 >= m->stop_count) return from_stop(m, leg, x, y) / (LEG_WIDTH + accuracy);
    Vertex a = point(m, m->stops[leg]), b = point(m, m->stops[leg + 1]);
    double dx = b.x - a.x, dy = b.y - a.y, length = hypot(dx, dy);
    double u = length > 0 ? fmin(1, fmax(0, ((x - a.x) * dx + (y - a.y) * dy) / (length * length))) : 0;
    return hypot(x - a.x - dx * u, y - a.y - dy * u) / (fmax(LEG_WIDTH, length / 3) + accuracy);
}

static void start_legs(RideMatcher *m, double x, double y, double accuracy) {
    for (int k = 0; k < m->stop_count; ++k) {
        double off = off_leg(m, k, x, y, accuracy);
        m->leg_cost[k] = fmin(LEG_MAX_COST, 2 * off * off);
        /* The boarding stop is where the rider stood, or had just left. */
        if (m->board >= 0 && (k < m->board - 1 || k > m->board)) m->leg_cost[k] = fmin(LEG_MAX_COST, m->leg_cost[k] + (k < m->board ? 6 : 2));
    }
}

/* Counts the movement from the last counted point to this one. A leg is reached from an earlier one by way of the stops between. */
static void follow_legs(RideMatcher *m, double x, double y, double accuracy) {
    double moved = hypot(x - m->leg_x, y - m->leg_y), units = fmin(moved, 200) / LEG_UNIT;
    double best = INFINITY, before = INFINITY, way = INFINITY; /* before: the old cost of leg k - 1; way: of having come to stop k */
    for (int k = 0; k < m->stop_count; ++k) {
        Vertex last = point(m, m->stops[k ? k - 1 : 0]);
        if (k) way = fmin(way + from_stop(m, k, last.x, last.y) / LEG_DETOUR, before + from_stop(m, k, m->leg_x, m->leg_y) / LEG_DETOUR);
        before = m->leg_cost[k];
        double cost = fmin(before, way + (from_stop(m, k, x, y) - moved) / LEG_DETOUR), off = off_leg(m, k, x, y, accuracy);
        double away = k + 1 < m->stop_count ? (from_stop(m, k + 1, x, y) - from_stop(m, k + 1, m->leg_x, m->leg_y)) / moved : 0;
        m->leg_cost[k] = cost + units * (fmin(1.5, off * off / 2) + fmax(0, away));
        best = fmin(best, m->leg_cost[k]);
    }
    for (int k = 0; k < m->stop_count; ++k) m->leg_cost[k] = fmin(LEG_MAX_COST, m->leg_cost[k] - best);
    m->from_x = m->leg_x;
    m->from_y = m->leg_y;
    m->leg_x = x;
    m->leg_y = y;
}

static void track_legs(RideMatcher *m, double x, double y, double accuracy, double timestamp) {
    /* A jump no bus can make is a GPS spike, unless the next fix is out there too. */
    bool jump = hypot(x - m->last_x, y - m->last_y) > MAX_SPEED * (timestamp - m->last_at) / 1000 + accuracy + 20;
    m->spiked = jump && !m->spiked;
    if (m->spiked) return;
    m->last_x = x;
    m->last_y = y;
    m->last_at = timestamp;
    double ridden = hypot(x - m->ride_x, y - m->ride_y), elapsed = timestamp - m->ride_at;
    if (!isfinite(elapsed) || ridden >= fmax(RIDING_DISTANCE, 1.5 * accuracy) || elapsed > RIDING_MS) {
        bool rides = ridden >= fmax(RIDING_DISTANCE, 1.5 * accuracy) && elapsed <= RIDING_MS;
        if (rides && !m->riding) {
            m->riding = true;
            m->leg_x = m->ride_x;
            m->leg_y = m->ride_y;
            start_legs(m, m->ride_x, m->ride_y, accuracy);
        }
        m->ground_speed = isfinite(elapsed) ? fmin(MAX_SPEED, ridden / (elapsed / 1000)) : 0;
        m->ride_x = x;
        m->ride_y = y;
        m->ride_at = timestamp;
    }
    if (m->riding && hypot(x - m->leg_x, y - m->leg_y) >= fmax(LEG_STEP, accuracy)) {
        follow_legs(m, x, y, accuracy);
    } else if (!m->riding) {
        m->leg_x = x;
        m->leg_y = y;
    }
}

/* By straight-line distance: true on every fix from the moment the bus has left the last stop before the destination. The alert then waits
   until it is near enough by the long-leg rule. `leg` gets the leg it is on. */
static bool on_last_leg(const RideMatcher *m, double x, double y, double accuracy, int *leg) {
    const int dest = m->destination, before = stop_before(m);
    double left = from_stop(m, dest, x, y);
    if (!m->riding || left < MIN_ALERT_DISTANCE) return false;
    double earlier = INFINITY, here = INFINITY, later = INFINITY;
    for (int k = 0; k < m->stop_count; ++k) {
        double cost = m->leg_cost[k];
        if (k < before) earlier = fmin(earlier, cost);
        else if (k >= dest) later = fmin(later, cost);
        else if (cost < here) { here = cost; *leg = k; }
    }
    if (here + LEG_LEAD > earlier || here > later + LEG_LEAD || off_leg(m, *leg, x, y, accuracy) > 1.5) return false;
    /* Coming nearer, which someone on the way to the stop before the destination does not. Once given, the alert stays. */
    if (m->alerted != dest && left >= from_stop(m, dest, m->from_x, m->from_y)) return false;
    Vertex from = point(m, m->stops[before]), to = point(m, m->stops[dest]);
    return from_stop(m, before, x, y) >= fmin(LEG_LEFT, fmax(20, hypot(to.x - from.x, to.y - from.y) * .3));
}

/* How far along the road between the last stop before the destination and the destination the nearest place to (x, y) is, of those where the
   road goes the way the bus moves: a road that doubles back runs beside itself. `lateral` gets how far off it. */
static double on_road(const RideMatcher *m, double x, double y, double *lateral) {
    double from = m->stops[stop_before(m)], to = m->stops[m->destination], best = from;
    double mx = m->riding ? x - m->from_x : 0, my = m->riding ? y - m->from_y : 0;
    *lateral = INFINITY;
    for (int i = 0; i + 1 < m->vertex_count && m->vertices[i].s < to; ++i) {
        const Vertex *a = &m->vertices[i], *b = a + 1;
        double dx = b->x - a->x, dy = b->y - a->y, length = b->s - a->s;
        if (b->s <= from || length <= 0 || ((mx != 0 || my != 0) && mx * dx + my * dy <= 0)) continue;
        double s = a->s + fmin(length, fmax(0, ((x - a->x) * dx + (y - a->y) * dy) / length));
        s = fmin(to, fmax(from, s));
        double off = hypot(x - a->x - dx * (s - a->s) / length, y - a->y - dy * (s - a->s) / length);
        if (off < *lateral) { *lateral = off; best = s; }
    }
    return best;
}

/* Whether a leg before this stop fits the ride clearly better than any from it on. */
static bool still_before(const RideMatcher *m, int stop) {
    double before = INFINITY, after = INFINITY;
    for (int k = 0; k < m->stop_count; ++k) {
        if (k < stop) before = fmin(before, m->leg_cost[k]);
        else after = fmin(after, m->leg_cost[k]);
    }
    return m->riding && before + 2 * LEG_LEAD < after;
}

static RideMatchResult match(RideMatcher *m, double x, double y, double accuracy, double timestamp, double speed, double bearing);

static RideMatchResult take(RideMatcher *m, double lon, double lat, double accuracy,
                                 double timestamp, double now, double speed, double bearing) {
    if (!isfinite(now) || !isfinite(timestamp) || timestamp <= m->last_fix ||
        timestamp > now + 1000 || now - timestamp > FRESH_MS) return result(RIDE_UNCERTAIN, RIDE_STALE);
    if (timestamp - m->last_match > MAX_GAP_MS) m->hypothesis_count = m->misses = 0;
    m->last_fix = timestamp;
    m->seconds_left = -1;
    m->ready = false;
    if (!coordinate(lon, lat) || !isfinite(accuracy) || accuracy <= 0 || accuracy > 45) {
        if (!m->proximity) lose(m);
        return result(RIDE_UNCERTAIN, RIDE_INACCURATE);
    }
    double x = (lon - m->lon) * m->lon_scale, y = (lat - m->lat) * 111320;
    if (m->proximity) return proximity_result(m, x, y, timestamp, accuracy);
    if (m->legs) track_legs(m, x, y, accuracy, timestamp);
    /* The bus has left the boarding stop behind before two fixes in a row were on the road there: look for it on the whole route. The first
       good fix may already be far past it; the page names the stop only for a rider who was there within the last minute. */
    if (m->legs && !m->stop_sequence && m->boarding >= 0 && m->riding && from_stop(m, m->boarding, x, y) > BOARDING_AFTER + accuracy)
        m->boarding = -1;
    RideMatchResult out = match(m, x, y, accuracy, timestamp, speed, bearing);
    if (!m->legs) return out;
    /* A sure place on the road before the last leg outweighs the legs. */
    if (!m->stop_sequence && out.high_confidence && out.last_passed < stop_before(m)) return out;
    int leg;
    if (out.state == RIDE_MISSED || out.alert || !on_last_leg(m, x, y, accuracy, &leg)) return out;
    double left = from_stop(m, m->destination, x, y);
    if (!m->stop_sequence && !m->gaps) {
        /* The road is known all the way: the bus is on it or beside it and going its way, and the way left is the road's. */
        double lateral, along = on_road(m, x, y, &lateral);
        if (lateral <= ROAD_BESIDE + accuracy) left = fmax(left, m->stops[m->destination] - along);
        else if (m->alerted != m->destination) return out;
    }
    if (left > lead(m->ground_speed)) {
        RideMatchResult waiting = result(RIDE_APPROACHING, RIDE_VALID);
        waiting.last_passed = leg;
        waiting.next = leg + 1;
        waiting.remaining = m->destination - leg;
        waiting.distance = left; /* without the whole road a straight line: at least this far */
        wait_on(m, waiting, timestamp, left, m->ground_speed);
        return out;
    }
    if (out.last_passed < 0) {
        out.last_passed = leg;
        out.next = leg + 1;
        out.remaining = m->destination - leg;
        out.high_confidence = true;
    }
    m->alerted = m->destination;
    out.state = RIDE_APPROACHING;
    out.reason = RIDE_VALID;
    out.alert = RIDE_QUALIFIED;
    return out;
}

RideMatchResult ride_matcher_fix(RideMatcher *m, double lon, double lat, double accuracy,
                                 double timestamp, double now, double speed, double bearing) {
    RideMatchResult out = take(m, lon, lat, accuracy, timestamp, now, speed, bearing);
    if (out.state == RIDE_MISSED) m->alert_by = 0;
    if (!m->alert_by) return out;
    if (out.alert) {
        /* The runtime may still drop this alert for a poor fix after it. No good one may follow, so the time stands a little later. */
        arm(m, out, timestamp + SILENT_MIN_MS);
        return out;
    }
    const bool whole = m->legs && !m->stop_sequence && !m->gaps; /* the road is known all the way */
    if (!m->stop_sequence && accuracy <= 24 && (out.reason == RIDE_OFF_ROUTE || (whole && !m->spiked && out.reason != RIDE_STALE && !out.high_confidence))) {
        /* Not placed on the route, but well placed: the road to the destination is at least the straight line, or, beside a road known all the
           way, as long as that is. */
        double x = (lon - m->lon) * m->lon_scale, y = (lat - m->lat) * 111320, left = from_stop(m, m->destination, x, y), lateral;
        if (whole) {
            double along = on_road(m, x, y, &lateral);
            if (lateral <= ROAD_BESIDE + accuracy) left = fmax(left, m->stops[m->destination] - along);
        }
        double beyond = left - LONG_LEG_LEAD;
        if (beyond > 0) m->alert_by = fmax(m->alert_by, timestamp + beyond / SILENT_SPEED * 1000);
    }
    /* A good fix has just moved the time on, so this one is not good and none has been for long. */
    if (out.reason != RIDE_STALE && timestamp >= m->alert_by) return m->waiting;
    return out;
}

/* A bus's usual seconds from one place on the route to a later one. */
static double usual_seconds(const RideMatcher *m, double from, double to) {
    double total = 0, start = m->vertices[0].s;
    for (int i = 0; i <= m->stop_count && start < to; ++i) {
        if (i < m->stop_count && m->pass_by[i]) continue;
        double end = i < m->stop_count ? m->stops[i] : m->vertices[m->vertex_count - 1].s, length = end - start;
        double part = fmin(to, end) - fmax(from, start);
        if (part > 0) total += part / length * (fmin(length, EXPRESS_FROM) / CITY_SPEED + fmax(0, length - EXPRESS_FROM) / EXPRESS_SPEED);
        if (i < m->stop_count && end >= from && end < to) total += DWELL_SECONDS;
        start = end;
    }
    return total;
}

/* Counts a good fix into the ride's pace, and gives the time left by it. */
static void keep_pace(RideMatcher *m, double progress, double timestamp, double remaining, bool moving) {
    double seconds = (timestamp - m->pace_at) / 1000, driven = progress - m->pace_progress;
    if (!m->placed) {
        m->placed = true;
        m->pace_progress = progress;
        m->pace_at = timestamp;
    } else if (!m->paced) {
        if (driven < -50) { /* first placed wrongly, as on the way back of the same road */
            m->pace_progress = progress;
            m->pace_at = timestamp;
        }
        if (!moving || driven < PACE_FROM) return;
        m->paced = true;
        m->pace_progress = progress;
        m->pace_at = timestamp;
    } else {
        /* A place the bus cannot have driven to is a new track, not pace. GPS drift back at a halt is neither. */
        bool counts = seconds <= PACE_GAP && driven > -50 && driven <= MAX_SPEED * seconds + 40;
        if (counts) {
            m->spent += seconds;
            m->usual += usual_seconds(m, m->pace_progress, progress);
            double keep = fmin(1, PACE_WINDOW / m->spent);
            m->spent *= keep;
            m->usual *= keep;
        }
        else m->steady = 0;
        m->pace_progress = counts ? fmax(m->pace_progress, progress) : progress;
        m->pace_at = timestamp;
    }
    if (!m->paced) return;
    double pace = fmin(2.5, fmax(.4, (PACE_PRIOR + m->spent) / (PACE_PRIOR + m->usual)));
    double left = usual_seconds(m, m->stops[m->destination] - remaining, m->stops[m->destination]) * pace;
    if (m->steady <= 0 || left < m->steady || left > m->steady + fmin(PACE_STEADY, m->steady / 4)) m->steady = left;
    m->seconds_left = m->steady;
}

double ride_matcher_seconds_left(const RideMatcher *m) { return m->seconds_left; }

static RideMatchResult match(RideMatcher *m, double x, double y, double accuracy, double timestamp, double speed, double bearing) {
    Vertex *v = m->vertices;
    int segments = m->vertex_count - 1;
    for (int i = 0; i < segments; ++i) {
        double dx = v[i + 1].x - v[i].x, dy = v[i + 1].y - v[i].y, square = dx * dx + dy * dy;
        double u = square > 0 ? fmin(1, fmax(0, ((x - v[i].x) * dx + (y - v[i].y) * dy) / square)) : 0;
        v[i].distance = hypot(x - (v[i].x + dx * u), y - (v[i].y + dy * u));
        v[i].progress = v[i].s + u * sqrt(square);
    }
    Hypothesis next[CANDIDATES];
    int found;
    int count = collect(m, x, y, accuracy, timestamp, speed, bearing, next, &found);
    /* The fix before this one was set aside and this one continues nothing either: the track is gone, start again from here. */
    if (!count && found && m->misses) {
        m->hypothesis_count = m->misses = 0;
        count = collect(m, x, y, accuracy, timestamp, speed, bearing, next, &found);
    }
    if (count < 0) {
        m->hypothesis_count = m->misses = 0;
        return result(RIDE_UNCERTAIN, RIDE_AMBIGUOUS);
    }
    if (!count) {
        lose(m);
        return result(RIDE_UNCERTAIN, found ? RIDE_MOTION : RIDE_OFF_ROUTE);
    }
    m->hypothesis_count = count;
    m->misses = 0;
    m->last_match = timestamp;
    memcpy(m->hypotheses, next, sizeof(Hypothesis) * (size_t)count);
    const Hypothesis *h = unique(m);
    if (!h) return result(RIDE_UNCERTAIN, RIDE_AMBIGUOUS);
    if (h->consecutive < 2) return result(RIDE_ACQUIRING, RIDE_VALID);
    m->boarding = -1;

    int dest = m->destination, upcoming = h->passed + 1;
    double remaining = fmax(0, m->stops[dest] - h->progress);
    bool moving = h->steps >= 2 && h->advanced_at == timestamp && h->progress - h->from >= fmax(14, accuracy);
    if (m->stop_sequence) return stop_sequence_result(m, h, timestamp, remaining, moving);
    int before = stop_before(m);
    bool last_leg = h->progress >= m->stops[before] + margin(m, before);
    double arrival = dest == m->stop_count - 1 ? m->stops[dest] - 3 : m->stops[dest] + margin(m, dest);
    /* After a gap the road can place the bus on a later pass of the same street. It is not there while the legs clearly say otherwise: no
       alert if they are two or more legs back, and not gone by if they are still before the destination. */
    if (m->legs && last_leg && still_before(m, h->progress >= arrival ? dest : before - 1)) {
        m->hypothesis_count = 0;
        return result(RIDE_UNCERTAIN, RIDE_AMBIGUOUS);
    }
    RideMatchResult out = result(remaining <= 210 ? RIDE_APPROACHING : RIDE_TRACKING, RIDE_VALID);
    out.last_passed = h->passed;
    out.next = upcoming < m->stop_count ? upcoming : -1;
    out.remaining = dest > h->passed ? dest - h->passed : 0;
    out.distance = remaining;
    out.high_confidence = h->reliable;
    if (moving && h->reliable) {
        out.estimated_seconds = m->eta = remaining / h->speed;
        m->eta_at = timestamp;
    } else if (h->reliable && m->eta_at > 0 && timestamp >= m->eta_at && timestamp - m->eta_at <= ETA_HOLD_MS) {
        out.estimated_seconds = fmax(0, m->eta - (timestamp - m->eta_at) / 1000);
    }
    if (h->reliable) keep_pace(m, h->progress, timestamp, remaining, moving);
    bool near = remaining <= lead(h->speed);
    /* An imprecise fix can move the time on while the destination is far, but near it cannot give the alert, so the time then stands. */
    bool riding = m->alert_by > 0 || (moving && h->progress >= m->stops[before] + SILENT_FROM);
    if (h->reliable && !last_leg) m->alert_by = 0;
    else if (last_leg && riding && remaining >= MIN_ALERT_DISTANCE && (h->reliable || (m->alert_by > 0 && !near)))
        wait_on(m, out, timestamp, remaining, h->speed);
    if (h->reliable && moving && h->progress >= arrival) {
        out.state = RIDE_MISSED;
        out.remaining = 0;
    } else if (moving && remaining >= MIN_ALERT_DISTANCE) {
        if (h->reliable && near && last_leg) out.alert = RIDE_NEXT_STOP;
        /* With gaps in the road the legs give the alert where this does not, so it need not come before the stop before. */
        else if (upcoming >= before && (!m->gaps || last_leg) && remaining <= fmin(210, h->speed * 20) && h->lateral <= 22) out.alert = RIDE_QUALIFIED;
        if (out.alert) out.state = RIDE_APPROACHING;
    }
    return out;
}
