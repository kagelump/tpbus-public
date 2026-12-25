#include "matcher.h"
#include "passed.h"
#include <jni.h>
#include <stdint.h>

JNIEXPORT jlong JNICALL Java_org_hinoka_tpbus_RideMatcher_create(JNIEnv *env, jobject self,
    jdoubleArray coords, jintArray vertices, jdoubleArray metres, jint destination, jint boarding, jboolean stop_sequence) {
    (void)self;
    jsize coordinates = (*env)->GetArrayLength(env, coords);
    jsize stops = (*env)->GetArrayLength(env, vertices);
    if (coordinates < 4 || coordinates > 100000 || coordinates % 2 ||
        stops < 2 || stops > 1000 || stops != (*env)->GetArrayLength(env, metres)) return 0;
    jdouble *c = (*env)->GetDoubleArrayElements(env, coords, NULL);
    if (!c) return 0;
    jint *v = (*env)->GetIntArrayElements(env, vertices, NULL);
    jdouble *d = v ? (*env)->GetDoubleArrayElements(env, metres, NULL) : NULL;
    RideMatcher *matcher = d ? ride_matcher_create(c, coordinates / 2, v, d, stops, destination, boarding) : NULL;
    if (matcher && stop_sequence) ride_matcher_use_stop_sequence(matcher);
    if (d) (*env)->ReleaseDoubleArrayElements(env, metres, d, JNI_ABORT);
    if (v) (*env)->ReleaseIntArrayElements(env, vertices, v, JNI_ABORT);
    (*env)->ReleaseDoubleArrayElements(env, coords, c, JNI_ABORT);
    return (jlong)(intptr_t)matcher;
}

JNIEXPORT void JNICALL Java_org_hinoka_tpbus_RideMatcher_destroy(JNIEnv *env, jobject self, jlong handle) {
    (void)env; (void)self;
    ride_matcher_destroy((RideMatcher *)(intptr_t)handle);
}

JNIEXPORT void JNICALL Java_org_hinoka_tpbus_RideMatcher_markPassBy(JNIEnv *env, jobject self, jlong handle, jint stop) {
    (void)env; (void)self;
    ride_matcher_mark_pass_by((RideMatcher *)(intptr_t)handle, stop);
}

JNIEXPORT void JNICALL Java_org_hinoka_tpbus_RideMatcher_useLegs(JNIEnv *env, jobject self, jlong handle) {
    (void)env; (void)self;
    ride_matcher_use_legs((RideMatcher *)(intptr_t)handle);
}

JNIEXPORT void JNICALL Java_org_hinoka_tpbus_RideMatcher_useRoadGaps(JNIEnv *env, jobject self, jlong handle) {
    (void)env; (void)self;
    ride_matcher_use_road_gaps((RideMatcher *)(intptr_t)handle);
}

JNIEXPORT jlong JNICALL Java_org_hinoka_tpbus_RideMatcher_createProximity(JNIEnv *env, jobject self,
    jdouble lon, jdouble lat, jdouble from_lon, jdouble from_lat) {
    (void)env; (void)self;
    return (jlong)(intptr_t)ride_matcher_create_proximity(lon, lat, from_lon, from_lat);
}

JNIEXPORT void JNICALL Java_org_hinoka_tpbus_RideMatcher_warnWithin(JNIEnv *env, jobject self, jlong handle, jdouble metres) {
    (void)env; (void)self;
    ride_matcher_warn_within((RideMatcher *)(intptr_t)handle, metres);
}

JNIEXPORT void JNICALL Java_org_hinoka_tpbus_RideMatcher_readyWithin(JNIEnv *env, jobject self, jlong handle, jdouble metres) {
    (void)env; (void)self;
    ride_matcher_ready_within((RideMatcher *)(intptr_t)handle, metres);
}

JNIEXPORT jboolean JNICALL Java_org_hinoka_tpbus_RideMatcher_ready(JNIEnv *env, jobject self, jlong handle) {
    (void)env; (void)self;
    return ride_matcher_ready((RideMatcher *)(intptr_t)handle);
}

JNIEXPORT jboolean JNICALL Java_org_hinoka_tpbus_RideMatcher_change(JNIEnv *env, jobject self, jlong handle, jint destination, jdouble now) {
    (void)env; (void)self;
    return ride_matcher_change((RideMatcher *)(intptr_t)handle, destination, now);
}

static jdoubleArray pack(JNIEnv *env, RideMatchResult r) {
    double values[] = {r.state, r.reason, r.alert, r.last_passed, r.next, r.remaining, r.high_confidence, r.distance, r.estimated_seconds};
    jdoubleArray output = (*env)->NewDoubleArray(env, 9);
    if (output) (*env)->SetDoubleArrayRegion(env, output, 0, 9, values);
    return output;
}

JNIEXPORT jdoubleArray JNICALL Java_org_hinoka_tpbus_RideMatcher_fix(JNIEnv *env, jobject self, jlong handle,
    jdouble lon, jdouble lat, jdouble accuracy, jdouble timestamp, jdouble now, jdouble speed, jdouble bearing) {
    (void)self;
    return pack(env, ride_matcher_fix((RideMatcher *)(intptr_t)handle, lon, lat, accuracy, timestamp, now, speed, bearing));
}

JNIEXPORT jdouble JNICALL Java_org_hinoka_tpbus_RideMatcher_alertBy(JNIEnv *env, jobject self, jlong handle) {
    (void)env; (void)self;
    return ride_matcher_alert_by((RideMatcher *)(intptr_t)handle);
}

JNIEXPORT jdouble JNICALL Java_org_hinoka_tpbus_RideMatcher_secondsLeft(JNIEnv *env, jobject self, jlong handle) {
    (void)env; (void)self;
    return ride_matcher_seconds_left((RideMatcher *)(intptr_t)handle);
}

JNIEXPORT jdoubleArray JNICALL Java_org_hinoka_tpbus_RideMatcher_silent(JNIEnv *env, jobject self, jlong handle, jdouble now) {
    (void)self;
    return pack(env, ride_matcher_silent((RideMatcher *)(intptr_t)handle, now));
}

JNIEXPORT jlong JNICALL Java_org_hinoka_tpbus_RidePassed_create(JNIEnv *env, jobject self, jdoubleArray stops, jint destination) {
    (void)self;
    jsize length = (*env)->GetArrayLength(env, stops);
    if (length % 2 || length > 2000) return 0;
    jdouble *s = (*env)->GetDoubleArrayElements(env, stops, NULL);
    if (!s) return 0;
    RidePassed *passed = ride_passed_create(s, length / 2, destination);
    (*env)->ReleaseDoubleArrayElements(env, stops, s, JNI_ABORT);
    return (jlong)(intptr_t)passed;
}

JNIEXPORT void JNICALL Java_org_hinoka_tpbus_RidePassed_destroy(JNIEnv *env, jobject self, jlong handle) {
    (void)env; (void)self;
    ride_passed_destroy((RidePassed *)(intptr_t)handle);
}

JNIEXPORT jint JNICALL Java_org_hinoka_tpbus_RidePassed_fix(JNIEnv *env, jobject self, jlong handle,
    jdouble lon, jdouble lat, jdouble accuracy, jdouble timestamp, jdouble speed) {
    (void)env; (void)self;
    return ride_passed_fix((RidePassed *)(intptr_t)handle, lon, lat, accuracy, timestamp, speed);
}
