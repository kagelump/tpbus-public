#include "matcher.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define CANDIDATES 12
#define FRESH_MS 15000
#define MAX_GAP_MS 25000
/* The rough minutes hold, counting down, across fixes that do not advance (a light, a repeated fix), for at most this long. */
#define ETA_HOLD_MS 20000
#define MAX_SPEED 32
#define MIN_ALERT_DISTANCE 12
/* Where points the bus only drives past lie between the last stop and the destination, that leg is a freeway run of 4 to 27 km: "get off
   next" as it starts would come up to half an hour early. It waits until the destination is this near, by distance or, at the bus's
   present speed, by time, whichever comes first. A leg without such points alerts as it starts. */
#define LONG_LEG_LEAD 2000
#define LONG_LEG_LEAD_SECONDS 180
/* Forward movement counts once it adds up to 5 m at walking pace or faster within this window, so a bus crawling in traffic at
   3-4 m/s still counts at one fix a second. Past the window the count starts again from the latest fix, as dwell jitter must not add up. */
#define ADVANCE_WINDOW_MS 4000
#define MIN_ADVANCE 5
/* Stop order (no road shape): a fix this near a stop's point has been at that stop. The order may skip up to ROW_WINDOW - 1 rows
   whose points the bus went by at a distance. */
#define ROW_RADIUS 35
#define ROW_WINDOW 4
/* The bus has left the stop before the destination once it is this far from it (less on a short leg). */
#define ROW_LEFT 60
/* How far a road may run from the straight line between two stops, at least; a quarter of the line's length on long ones. */
#define CORRIDOR 150
/* Without any stop seen, the bus must have come this much closer to the destination. */
#define CLOSING 200
/* Average speed over GROUND_MS or more that no walk to the stop reaches. */
#define RIDING_SPEED 3
#define GROUND_MS 5000
#define RAD 0.017453292519943295

typedef struct { double x, y, s, distance, progress; } Vertex;
typedef struct {
    double progress, lateral, from, advanced_at, speed, anchored_at;
    /* Where and when the current forward count started (the last advance, or the latest fix once the window passed). */
    double mark, mark_at;
    int consecutive, steps, passed, anchored;
    bool reliable;
} Hypothesis;

/* The rows of the stop list the bus may be at, from the order in which it came near their points. A place the route visits twice gives
   two rows until a later stop fits only one of them. */
typedef struct { bool *at, started; int first, steps; } Rows;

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
    bool proximity;
    double approach_x, approach_y;
    double previous_x, previous_y, previous_at, closing_from;
    /* The last estimate (seconds to the stop) and the fix it came from; eta_at 0 when there is none. */
    double eta, eta_at;
    bool has_previous;
    int closing_steps;
    /* Stop order only. `rows` is the order followed so far; `other` is one that contradicts it, and replaces it after two steps.
       `waiting` is the boarding stop until the rider has been there (-1: none, or a ride started on board). */
    Rows rows, other;
    bool *near, riding, has_start;
    int waiting;
    double start_x, start_y, ground_x, ground_y, ground_at, ground_speed;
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
    m->rows.at = calloc((size_t)stops, sizeof(bool));
    m->other.at = calloc((size_t)stops, sizeof(bool));
    m->near = calloc((size_t)stops, sizeof(bool));
    if (!m->vertices || !m->stops || !m->pass_by || !m->rows.at || !m->other.at || !m->near) goto invalid;
    m->vertex_count = count;
    m->stop_count = stops;
    m->destination = destination;
    m->boarding = m->waiting = boarding;
    m->lon = coordinates[0];
    m->lat = coordinates[1];
    m->lon_scale = 111320 * cos(m->lat * RAD);
    m->last_fix = m->last_match = m->ground_at = -INFINITY;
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
    free(m->rows.at);
    free(m->other.at);
    free(m->near);
    free(m);
}

void ride_matcher_use_stop_sequence(RideMatcher *m) { m->stop_sequence = true; }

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
    m->lon = lon;
    m->lat = lat;
    m->lon_scale = 111320 * cos(lat * RAD);
    m->last_fix = m->last_match = -INFINITY;
    if (coordinate(from_lon, from_lat)) {
        double dx = (lon - from_lon) * m->lon_scale, dy = (lat - from_lat) * 111320;
        double length = hypot(dx, dy);
        if (length >= 35 && length < 1500) {
            m->approach_x = dx / length;
            m->approach_y = dy / length;
        }
    }
    return m;
}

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
    m->eta_at = 0; /* the held minutes were to the old stop */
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

static RideMatchResult proximity_result(RideMatcher *m, double x, double y, double timestamp, double accuracy) {
    double elapsed = (timestamp - m->previous_at) / 1000;
    if (accuracy > 16 || elapsed > 12) {
        m->has_previous = false;
        m->closing_steps = 0;
        if (accuracy > 16) return result(RIDE_UNCERTAIN, RIDE_INACCURATE);
    }
    if (m->has_previous && elapsed < 1) return result(RIDE_TRACKING, RIDE_VALID);
    double remaining = hypot(x, y);
    double dx = x - m->previous_x, dy = y - m->previous_y;
    double moved = hypot(dx, dy), previous = hypot(m->previous_x, m->previous_y);
    bool had_previous = m->has_previous;
    m->has_previous = true;
    m->previous_x = x;
    m->previous_y = y;
    m->previous_at = timestamp;
    if (!had_previous || moved < 8 || moved / elapsed < 2 || moved / elapsed > MAX_SPEED ||
        previous - remaining < 6 || fabs(dx * y - dy * x) > moved * fmax(8, 18 - accuracy / 2) ||
        ((m->approach_x || m->approach_y) && (dx * m->approach_x + dy * m->approach_y < .65 * moved))) {
        m->closing_steps = 0;
        return result(RIDE_ACQUIRING, RIDE_VALID);
    }
    if (!m->closing_steps) m->closing_from = previous;
    m->closing_steps++;
    RideMatchResult out = result(RIDE_TRACKING, RIDE_VALID);
    double warning = fmin(130, fmax(40, (moved / elapsed) * 13));
    if (m->closing_steps >= 3 && m->closing_from >= warning + 30 && m->closing_from - remaining >= fmax(35, 3 * accuracy) &&
        remaining >= MIN_ALERT_DISTANCE && remaining <= warning) {
        out.state = RIDE_APPROACHING;
        out.alert = RIDE_QUALIFIED;
    }
    return out;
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
        if (m->boarding >= 0 && (s < m->stops[m->boarding] - 45 || s > m->stops[m->boarding] + 110)) continue;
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

/* Moves `rows` on to the rows near this fix (`m->near`) that continue it in order. Unchanged, and false, when none does. */
static bool follow(const RideMatcher *m, Rows *rows) {
    bool found = false;
    for (int k = 0; k < m->stop_count && !found; ++k)
        for (int from = k; from >= 0 && from > k - ROW_WINDOW && !found; --from) found = m->near[k] && (!rows->started || rows->at[from]);
    if (!found) return false;
    int first = -1;
    /* From the end, so that the rows it reads are still the old ones. */
    for (int k = m->stop_count - 1; k >= 0; --k) {
        bool at = false;
        for (int from = k; from >= 0 && from > k - ROW_WINDOW && !at; --from) at = m->near[k] && (!rows->started || rows->at[from]);
        /* A row reached over others may be one the bus only drives by on its way to them: the row it came from stays possible too. */
        if (!at && rows->at[k] && k + 1 < m->stop_count && !m->near[k + 1])
            for (int to = k + 2; to < m->stop_count && to < k + ROW_WINDOW; ++to) at = at || m->near[to];
        rows->at[k] = at;
        if (at) first = k;
    }
    rows->steps += rows->started && first > rows->first;
    rows->first = first;
    rows->started = true;
    return true;
}

static void forget(const RideMatcher *m, Rows *rows) {
    memset(rows->at, 0, sizeof(bool) * (size_t)m->stop_count);
    rows->started = false;
    rows->steps = 0;
}

static void track_rows(RideMatcher *m, double x, double y, double accuracy, double timestamp) {
    if (!m->has_start) {
        m->has_start = true;
        m->start_x = x;
        m->start_y = y;
    }
    double elapsed = timestamp - m->ground_at;
    if (accuracy <= 24 && !(elapsed < GROUND_MS)) {
        double speed = hypot(x - m->ground_x, y - m->ground_y) / (elapsed / 1000);
        m->ground_speed = speed <= MAX_SPEED ? speed : 0;
        m->riding = m->riding || m->ground_speed >= RIDING_SPEED;
        m->ground_x = x;
        m->ground_y = y;
        m->ground_at = timestamp;
    }
    bool any = false;
    for (int k = 0; k < m->stop_count; ++k) any = (m->near[k] = from_stop(m, k, x, y) <= ROW_RADIUS) || any;
    if (!any) return;
    if (m->waiting >= 0 && m->near[m->waiting]) {
        forget(m, &m->rows);
        forget(m, &m->other);
        m->rows.at[m->waiting] = m->rows.started = true;
        m->rows.first = m->waiting;
        m->waiting = -1;
        m->riding = false; /* the way to the stop does not count */
        return;
    }
    if (follow(m, &m->rows)) {
        forget(m, &m->other);
        return;
    }
    if (!follow(m, &m->other)) {
        forget(m, &m->other);
        follow(m, &m->other);
    }
    if (m->other.steps < 2) return;
    Rows old = m->rows;
    m->rows = m->other;
    m->other = old;
    forget(m, &m->other);
}

/* Whether the bus may be on its way from this row to the next two, on the way to the row `before`. */
static bool toward(const RideMatcher *m, int row, int before, double x, double y) {
    for (int k = row; k < row + 2 && k < before; ++k) {
        Vertex a = point(m, m->stops[k]), b = point(m, m->stops[k + 1]);
        double dx = b.x - a.x, dy = b.y - a.y, length = hypot(dx, dy);
        double u = length > 0 ? fmin(1, fmax(0, ((x - a.x) * dx + (y - a.y) * dy) / (length * length))) : 0;
        if (hypot(x - a.x - dx * u, y - a.y - dy * u) <= fmax(CORRIDOR, length * .25)) return true;
    }
    return false;
}

/* The alert by straight-line distance, for a ride tracked by stop order: chords between stops leave the road, so the matched progress
   seldom reaches the destination, and never on a long leg. True on every fix from the moment the bus is on its way from the last stop
   before the destination, and near enough by the long-leg rule. `row` gets the last row known passed, or -1. */
static bool leg_alert(const RideMatcher *m, double x, double y, int *row) {
    const int dest = m->destination, before = stop_before(m);
    double left = from_stop(m, dest, x, y);
    *row = -1;
    if (!m->riding || m->waiting >= 0 || left < MIN_ALERT_DISTANCE ||
        left > fmax(LONG_LEG_LEAD, m->ground_speed * LONG_LEG_LEAD_SECONDS)) return false;
    for (int k = 0; k < dest; ++k) {
        /* Of rows side by side the bus is at the last. The destination itself does not count: the bus has not come from there. */
        if (m->rows.started && (!m->rows.at[k] || (k + 1 < dest && m->rows.at[k + 1]))) continue;
        if (k < before && toward(m, k, before, x, y)) return false;
        if (k >= before && m->rows.started) *row = k;
    }
    /* No stop seen yet: the ride began on this leg, or far from the route. */
    if (!m->rows.started) return left <= from_stop(m, dest, m->start_x, m->start_y) - CLOSING;
    if (*row < 0) return false;
    Vertex from = point(m, m->stops[before]), to = point(m, m->stops[dest]);
    return from_stop(m, before, x, y) >= fmin(ROW_LEFT, fmax(20, hypot(to.x - from.x, to.y - from.y) * .3));
}

static RideMatchResult match(RideMatcher *m, double x, double y, double accuracy, double timestamp, double speed, double bearing);

RideMatchResult ride_matcher_fix(RideMatcher *m, double lon, double lat, double accuracy,
                                 double timestamp, double now, double speed, double bearing) {
    if (!isfinite(now) || !isfinite(timestamp) || timestamp <= m->last_fix ||
        timestamp > now + 1000 || now - timestamp > FRESH_MS) return result(RIDE_UNCERTAIN, RIDE_STALE);
    if (timestamp - m->last_match > MAX_GAP_MS) m->hypothesis_count = m->misses = 0;
    m->last_fix = timestamp;
    if (!coordinate(lon, lat) || !isfinite(accuracy) || accuracy <= 0 || accuracy > 45) {
        if (m->proximity) {
            m->has_previous = false;
            m->closing_steps = 0;
        } else lose(m);
        return result(RIDE_UNCERTAIN, RIDE_INACCURATE);
    }
    double x = (lon - m->lon) * m->lon_scale, y = (lat - m->lat) * 111320;
    if (m->proximity) return proximity_result(m, x, y, timestamp, accuracy);
    RideMatchResult out = match(m, x, y, accuracy, timestamp, speed, bearing);
    if (!m->stop_sequence) return out;
    track_rows(m, x, y, accuracy, timestamp);
    int row;
    if (out.state == RIDE_MISSED || out.alert || !leg_alert(m, x, y, &row)) return out;
    if (out.last_passed < 0 && row >= 0) {
        out.last_passed = row;
        out.next = row + 1;
        out.remaining = m->destination - row;
        out.high_confidence = true;
    }
    out.state = RIDE_APPROACHING;
    out.reason = RIDE_VALID;
    out.alert = RIDE_QUALIFIED;
    return out;
}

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
    double arrival = dest == m->stop_count - 1 ? m->stops[dest] - 3 : m->stops[dest] + margin(m, dest);
    if (h->reliable && moving && h->progress >= arrival) {
        out.state = RIDE_MISSED;
        out.remaining = 0;
    } else if (moving && remaining >= MIN_ALERT_DISTANCE) {
        int before = stop_before(m);
        bool near = (before == dest - 1 && !m->pass_by[before]) || remaining <= fmax(LONG_LEG_LEAD, h->speed * LONG_LEG_LEAD_SECONDS);
        if (h->reliable && near && h->progress >= m->stops[before] + margin(m, before)) out.alert = RIDE_NEXT_STOP;
        else if (upcoming >= before && remaining <= fmin(210, h->speed * 20) && h->lateral <= 22) out.alert = RIDE_QUALIFIED;
        if (out.alert) out.state = RIDE_APPROACHING;
    }
    return out;
}
