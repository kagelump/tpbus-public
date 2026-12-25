/* Line driver for the watcher after the get-off alert (app/native/ride-reminder/passed.c), for tests/ride-passed-native.test.ts. Reads
   commands from stdin, one per line; prints one line each.
     way <stops> <destination>, then <stops> lines "lon lat"   -> "ok" or "refused"
     fix <lon> <lat> <accuracy> <timestamp> <speed|nan>        -> the index of the next stop once passed, -1 not passed, -2 off the bus
   Build: cc -std=c99 -Wall -Wextra -Werror native/ride-reminder/passed.c tests/native/ride_passed_driver.c -lm */
#include "../../native/ride-reminder/passed.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
    RidePassed *p = NULL;
    char cmd[32];
    while (scanf("%31s", cmd) == 1) {
        if (!strcmp(cmd, "way")) {
            int stops, destination;
            if (scanf("%d %d", &stops, &destination) != 2 || stops < 1) return 2;
            double *points = malloc(sizeof(double) * 2 * (size_t)stops);
            if (!points) return 2;
            for (int i = 0; i < stops; i++)
                if (scanf("%lf %lf", &points[2 * i], &points[2 * i + 1]) != 2) return 2;
            ride_passed_destroy(p);
            p = ride_passed_create(points, stops, destination);
            free(points);
            puts(p ? "ok" : "refused");
        } else if (!strcmp(cmd, "fix")) {
            double lon, lat, accuracy, timestamp, speed;
            if (scanf("%lf %lf %lf %lf %lf", &lon, &lat, &accuracy, &timestamp, &speed) != 5 || !p) return 2;
            printf("%d\n", ride_passed_fix(p, lon, lat, accuracy, timestamp, speed));
        } else {
            return 2;
        }
    }
    ride_passed_destroy(p);
    return 0;
}
