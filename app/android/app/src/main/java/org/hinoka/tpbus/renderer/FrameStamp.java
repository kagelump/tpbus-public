package org.hinoka.tpbus.renderer;

import org.maplibre.android.style.layers.CustomLayer;

/** JNI side of app/native/frame-stamp: pairs a latched map buffer with the camera that rendered it. */
final class FrameStamp {
    static final String LAYER_ID = "tpbus-frame-stamp";

    static {
        System.loadLibrary("tpbus_frame_stamp");
    }

    private FrameStamp() {}

    /** A no-draw custom layer. Add it to every style; it never requests a repaint. */
    static CustomLayer layer() { return new CustomLayer(LAYER_ID, createHost()); }

    private static native long createHost();

    /** Copies the camera recorded (StampedCamera.FIELDS values) for exactly {@code timestamp} into {@code out}; false if none. */
    static native boolean read(long timestamp, double[] out);
}
