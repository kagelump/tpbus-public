// Android NativeAndroidRenderer composition (#242): a no-draw MapLibre custom layer that tags the
// EGL buffer being rendered with a unique presentation timestamp and records the camera used to
// render it. The compositor latches that buffer from its SurfaceTexture, reads the timestamp and
// looks up the exact camera, so the overlay is drawn with the transform of the map pixels it is
// composited with. See docs/archive/android-renderer-phase-a.md and app/docs/android-native-renderer.md.
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <jni.h>
#include <mln/style/layers/custom_layer_host.hpp>

#include <pthread.h>
#include <stdlib.h>
#include <time.h>

#include <array>
#include <new>

namespace {
using Params = mln::style::CustomLayerRenderParameters;

// Layout shared with FrameStamp.java: projection matrix (16), then width, height (logical px),
// zoom, bearing (degrees), pitch (radians), latitude, longitude.
constexpr size_t kFields = 23;

// A slow consumer may skip frames. Return an exact timestamp match or nothing; it is never safe
// to fall back to the latest producer camera.
struct Frame {
    jlong timestamp = 0;
    std::array<jdouble, kFields> data{};
};
pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
struct Guard {
    Guard() { pthread_mutex_lock(&lock); }
    ~Guard() { pthread_mutex_unlock(&lock); }
};
std::array<Frame, 64> frames;
size_t next = 0;
jlong lastStamp = 0;
// Resolved in createHost on the UI thread, before MapLibre can call render().
PFNEGLPRESENTATIONTIMEANDROIDPROC setPresentationTime = nullptr;

class FrameStampHost final : public mln::style::CustomLayerHost {
public:
    // MapLibre owns and deletes the host. Class-scoped allocation keeps libc++'s throwing global
    // operator new (and the exception runtime it drags in) out of this library.
    static void* operator new(size_t size) noexcept { return malloc(size); }
    static void operator delete(void* p) noexcept { free(p); }

private:
    void initialize(const mln::style::CustomLayerInitParameters&) override {}
    void contextLost() override {}
    void deinitialize() override {}

    void render(const Params& p) override {
        EGLDisplay display = eglGetCurrentDisplay();
        EGLSurface surface = eglGetCurrentSurface(EGL_DRAW);
        if (!setPresentationTime || display == EGL_NO_DISPLAY || surface == EGL_NO_SURFACE) return;

        timespec now{};
        clock_gettime(CLOCK_MONOTONIC, &now);
        jlong stamp = static_cast<jlong>(now.tv_sec) * 1000000000LL + now.tv_nsec;
        Guard guard;
        if (stamp <= lastStamp) stamp = lastStamp + 1;
        if (!setPresentationTime(display, surface, stamp)) return;
        lastStamp = stamp;
        Frame& frame = frames[next++ % frames.size()];
        frame.timestamp = stamp;
        for (size_t i = 0; i < p.projectionMatrix.size(); ++i) frame.data[i] = p.projectionMatrix[i];
        frame.data[16] = p.width;
        frame.data[17] = p.height;
        frame.data[18] = p.zoom;
        frame.data[19] = p.bearing;
        frame.data[20] = p.pitch;
        frame.data[21] = p.latitude;
        frame.data[22] = p.longitude;
    }
};
} // namespace

extern "C" JNIEXPORT jlong JNICALL Java_org_hinoka_tpbus_renderer_FrameStamp_createHost(JNIEnv*, jclass) {
    if (!setPresentationTime) {
        setPresentationTime = reinterpret_cast<PFNEGLPRESENTATIONTIMEANDROIDPROC>(eglGetProcAddress("eglPresentationTimeANDROID"));
    }
    return reinterpret_cast<jlong>(new FrameStampHost); // Ownership passes to CustomLayer; null if out of memory.
}

extern "C" JNIEXPORT jboolean JNICALL Java_org_hinoka_tpbus_renderer_FrameStamp_read(JNIEnv* env, jclass, jlong stamp, jdoubleArray out) {
    if (stamp == 0 || env->GetArrayLength(out) != static_cast<jsize>(kFields)) return JNI_FALSE;
    Frame match;
    {
        Guard guard;
        for (const Frame& frame : frames) {
            if (frame.timestamp != stamp) continue;
            match = frame;
            break;
        }
    }
    if (match.timestamp == 0) return JNI_FALSE;
    env->SetDoubleArrayRegion(out, 0, kFields, match.data.data());
    return JNI_TRUE;
}
