/* Line driver for the shared C get-off matcher (app/native/ride-reminder/matcher.c), so a vitest test can run the same rides through it
   and the TypeScript reference matcher (tests/ride-matcher-native.test.ts). Reads commands from stdin, one per line; prints one line each.
     route <vertices> <stops> <destination> <boarding> <0: road | 1: stop sequence | 2: road with gaps | 3: road, and legs>, then <vertices> lines "lon lat", then <stops> lines "vertex metres"
                                                   -> "ok" or "refused"
     passby <stop>                                 -> "ok"
     proximity <lon> <lat> <fromLon> <fromLat>     -> "ok" or "refused"
     within <metres>                               -> "ok"
     readywithin <metres>                          -> "ok"
     ready                                         -> "1" or "0": whether "get ready" is due as of the latest fix
     fix <lon> <lat> <accuracy> <timestamp> <now> <speed|nan> <bearing|nan>
                                                   -> "state reason alert lastPassed next remaining highConfidence"
     silent <now>                                  -> as `fix`: the alert that goes out without another good fix, once its time has come
     left                                          -> the seconds left for the rider to read, or -1
     change <destination> <now>                    -> "1" or "0"
   Build: cc -std=c99 -Wall -Wextra -Werror native/ride-reminder/matcher.c tests/native/ride_matcher_driver.c -lm */
#include "../../native/ride-reminder/matcher.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
    RideMatcher *m = NULL;
    char cmd[32];
    while (scanf("%31s", cmd) == 1) {
        if (!strcmp(cmd, "route")) {
            int n, stops, destination, boarding, sequence;
            if (scanf("%d %d %d %d %d", &n, &stops, &destination, &boarding, &sequence) != 5 || n < 1 || stops < 1) return 2;
            double *coords = malloc(sizeof(double) * 2 * (size_t)n), *metres = malloc(sizeof(double) * (size_t)stops);
            int *vertices = malloc(sizeof(int) * (size_t)stops);
            if (!coords || !metres || !vertices) return 2;
            for (int i = 0; i < n; i++)
                if (scanf("%lf %lf", &coords[2 * i], &coords[2 * i + 1]) != 2) return 2;
            for (int i = 0; i < stops; i++)
                if (scanf("%d %lf", &vertices[i], &metres[i]) != 2) return 2;
            if (m) ride_matcher_destroy(m);
            m = ride_matcher_create(coords, n, vertices, metres, stops, destination, boarding);
            if (m && sequence == 1) ride_matcher_use_stop_sequence(m);
            if (m && sequence == 2) ride_matcher_use_road_gaps(m);
            if (m && sequence == 3) ride_matcher_use_legs(m);
            free(coords);
            free(metres);
            free(vertices);
            puts(m ? "ok" : "refused");
        } else if (!strcmp(cmd, "passby")) {
            int stop;
            if (scanf("%d", &stop) != 1 || !m) return 2;
            ride_matcher_mark_pass_by(m, stop);
            puts("ok");
        } else if (!strcmp(cmd, "proximity")) {
            double lon, lat, from_lon, from_lat;
            if (scanf("%lf %lf %lf %lf", &lon, &lat, &from_lon, &from_lat) != 4) return 2;
            if (m) ride_matcher_destroy(m);
            m = ride_matcher_create_proximity(lon, lat, from_lon, from_lat);
            puts(m ? "ok" : "refused");
        } else if (!strcmp(cmd, "within")) {
            double metres;
            if (scanf("%lf", &metres) != 1 || !m) return 2;
            ride_matcher_warn_within(m, metres);
            puts("ok");
        } else if (!strcmp(cmd, "readywithin")) {
            double metres;
            if (scanf("%lf", &metres) != 1 || !m) return 2;
            ride_matcher_ready_within(m, metres);
            puts("ok");
        } else if (!strcmp(cmd, "ready")) {
            if (!m) return 2;
            puts(ride_matcher_ready(m) ? "1" : "0");
        } else if (!strcmp(cmd, "fix")) {
            double lon, lat, accuracy, timestamp, now, speed, bearing;
            if (scanf("%lf %lf %lf %lf %lf %lf %lf", &lon, &lat, &accuracy, &timestamp, &now, &speed, &bearing) != 7 || !m) return 2;
            RideMatchResult r = ride_matcher_fix(m, lon, lat, accuracy, timestamp, now, speed, bearing);
            printf("%d %d %d %d %d %d %d\n", r.state, r.reason, r.alert, r.last_passed, r.next, r.remaining, r.high_confidence ? 1 : 0);
        } else if (!strcmp(cmd, "silent")) {
            double now;
            if (scanf("%lf", &now) != 1 || !m) return 2;
            RideMatchResult r = ride_matcher_silent(m, now);
            printf("%d %d %d %d %d %d %d\n", r.state, r.reason, r.alert, r.last_passed, r.next, r.remaining, r.high_confidence ? 1 : 0);
        } else if (!strcmp(cmd, "left")) {
            if (!m) return 2;
            printf("%.1f\n", ride_matcher_seconds_left(m));
        } else if (!strcmp(cmd, "change")) {
            int destination;
            double now;
            if (scanf("%d %lf", &destination, &now) != 2 || !m) return 2;
            puts(ride_matcher_change(m, destination, now) ? "1" : "0");
        } else {
            return 2;
        }
        fflush(stdout);
    }
    if (m) ride_matcher_destroy(m);
    return 0;
}
