package org.hinoka.tpbus.renderer

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.PorterDuff
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.view.Surface
import android.view.TextureView
import android.view.View
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Single-buffer composition (#242 Phase A). MapLibre renders into a private SurfaceTexture instead of
 * presenting its own TextureView. One EGL thread latches each map buffer, reads the camera stamped on it
 * by [FrameStamp], asks the UI thread to draw [TransitOverlay] with exactly that camera into a second
 * (hardware Canvas) SurfaceTexture, then draws both into one output buffer and swaps once. Android can
 * drop output buffers but can never show map and overlay pixels from different cameras.
 *
 * Bus and signal ticks redraw only the overlay and reuse the latched map texture: MapLibre does not
 * render for them. Private to the backend; nothing here crosses the renderer API.
 */
internal class Compositor(
    private val producerView: TextureView,
    private val outputView: TextureView,
    private val density: Float,
    /** UI thread. Draws the overlay in physical pixels for the given camera onto a cleared canvas. */
    private val drawOverlay: (Canvas, FrameCamera) -> Unit,
    /** UI thread. The pairing hook is unusable on this device or SDK; the backend should fail. */
    private val failed: () -> Unit,
) : TextureView.SurfaceTextureListener {
    private val main = Handler(Looper.getMainLooper())
    private val producer = requireNotNull(producerView.surfaceTextureListener) { "Expected a MapLibre surface listener" }
    @Volatile private var active = false
    @Volatile private var expectStamps = false
    private var session: Session? = null // UI thread; never reused across output surfaces.

    @Volatile var mapLatches = 0L
    @Volatile var stampMisses = 0L
    @Volatile var composites = 0L
    @Volatile var overlayOnlyComposites = 0L

    init {
        // MapLibre 13.8.0's GLES render thread reads getSurfaceTexture() from its own view rather than the
        // listener argument; keep that view out of HWUI so only the compositor consumes its buffers.
        producerView.visibility = View.INVISIBLE
        producerView.surfaceTextureListener = null
        outputView.isOpaque = false
        outputView.surfaceTextureListener = this
    }

    fun setActive(on: Boolean) {
        active = on
        if (on) overlayChanged()
    }

    /** True while the current style contains the stamp layer; misses only count against the hook then. */
    fun setExpectStamps(on: Boolean) {
        expectStamps = on
        session?.let { s -> s.worker.post { s.missStreak = 0 } }
    }

    /** Overlay content changed. Coalesced; composites with the latched map buffer without waking MapLibre. */
    fun overlayChanged() {
        val s = session ?: return
        s.worker.post { s.run(s.gate.overlayChanged()) }
    }

    fun resetCounters() { mapLatches = 0; stampMisses = 0; composites = 0; overlayOnlyComposites = 0 }

    override fun onSurfaceTextureAvailable(output: SurfaceTexture, width: Int, height: Int) {
        val next = Session(output, width, height)
        session = next
        next.worker.post {
            if (!next.create()) return@post
            main.post {
                if (session !== next) return@post
                producerView.setSurfaceTexture(next.input)
                next.worker.post {
                    if (next.closed) return@post
                    next.attachInput()
                    main.post {
                        if (session !== next) return@post
                        next.input.setDefaultBufferSize(next.width, next.height)
                        next.producerAttached = true
                        producer.onSurfaceTextureAvailable(next.input, next.width, next.height)
                    }
                }
            }
        }
    }

    override fun onSurfaceTextureSizeChanged(output: SurfaceTexture, width: Int, height: Int) {
        val s = session ?: return
        if (width <= 0 || height <= 0) return
        s.width = width
        s.height = height
        s.worker.post { s.resizeOverlay() }
        if (s.producerAttached) {
            s.input.setDefaultBufferSize(width, height)
            producer.onSurfaceTextureSizeChanged(s.input, width, height)
        }
    }

    override fun onSurfaceTextureDestroyed(output: SurfaceTexture): Boolean {
        val s = session ?: return true
        session = null
        if (s.producerAttached) producer.onSurfaceTextureDestroyed(s.input)
        s.closed = true
        s.worker.post {
            s.release()
            output.release()
        }
        return false // Owned by the EGL thread until it has released its window surface.
    }

    override fun onSurfaceTextureUpdated(output: SurfaceTexture) = Unit

    /** UI thread: draw the overlay requested for [camera] into the session's overlay surface. */
    private fun paintOverlay(s: Session, camera: FrameCamera) {
        if (session !== s || s.closed || !active) {
            s.worker.post { s.overlaySkipped() }
            return
        }
        val canvas = s.overlaySurface.lockHardwareCanvas()
        try {
            canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
            drawOverlay(canvas, camera)
        } finally {
            s.overlaySurface.unlockCanvasAndPost(canvas) // The posted buffer completes the request.
        }
        // Watch the buffer, not the request: a busy UI thread delays painting but is not a broken surface.
        val seq = ++s.overlayPosts
        s.worker.post { s.watchOverlay(seq) }
    }

    private fun fail() = main.post { if (active) failed() }

    private inner class Session(output: SurfaceTexture, @Volatile var width: Int, @Volatile var height: Int) {
        private val thread = HandlerThread("TPBusComposition").apply { start() }
        val worker = Handler(thread.looper)
        val gate = CompositionGate()
        private val window = Surface(output)
        private val stamp = DoubleArray(StampedCamera.FIELDS)
        private val mapTransform = FloatArray(16)
        private val overlayTransform = FloatArray(16)
        private val quad = ByteBuffer.allocateDirect(8 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
            .apply { put(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f)).position(0) }
        private val overlayTimeout = Runnable { if (!closed && active) fail() }
        var overlayPosts = 0L // UI thread
        private var overlayFrames = 0L
        @Volatile var closed = false
        var producerAttached = false // UI thread
        var missStreak = 0
        private var camera: StampedCamera? = null
        private var latchedTimestamp = 0L
        private var compositedLatch = -1L
        private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
        private var context: EGLContext = EGL14.EGL_NO_CONTEXT
        private var target: EGLSurface = EGL14.EGL_NO_SURFACE
        private var program = 0
        private var vertex = 0
        private var mapTransformUniform = 0
        private var overlayTransformUniform = 0
        private var mapTexture = 0
        private var overlayTexture = 0
        lateinit var input: SurfaceTexture
        private lateinit var overlayInput: SurfaceTexture
        lateinit var overlaySurface: Surface

        fun create(): Boolean = try {
            display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
            val version = IntArray(2)
            require(EGL14.eglInitialize(display, version, 0, version, 1), "initialize")
            val attrs = intArrayOf(EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT, EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT,
                EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8, EGL14.EGL_NONE)
            val configs = arrayOfNulls<EGLConfig>(1)
            val count = IntArray(1)
            require(EGL14.eglChooseConfig(display, attrs, 0, configs, 0, 1, count, 0) && count[0] > 0, "config")
            context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0)
            target = EGL14.eglCreateWindowSurface(display, configs[0], window, intArrayOf(EGL14.EGL_NONE), 0)
            require(EGL14.eglMakeCurrent(display, target, target, context), "make current")
            val textures = IntArray(2)
            GLES20.glGenTextures(2, textures, 0)
            mapTexture = textures[0]
            overlayTexture = textures[1]
            program = GLES20.glCreateProgram()
            GLES20.glAttachShader(program, compile(GLES20.GL_VERTEX_SHADER, VERTEX))
            GLES20.glAttachShader(program, compile(GLES20.GL_FRAGMENT_SHADER, FRAGMENT))
            GLES20.glLinkProgram(program)
            GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, count, 0)
            check(count[0] != 0) { GLES20.glGetProgramInfoLog(program) }
            GLES20.glUseProgram(program)
            vertex = GLES20.glGetAttribLocation(program, "vertex")
            mapTransformUniform = GLES20.glGetUniformLocation(program, "mapTransform")
            overlayTransformUniform = GLES20.glGetUniformLocation(program, "overlayTransform")
            GLES20.glUniform1i(GLES20.glGetUniformLocation(program, "basemap"), 0)
            GLES20.glUniform1i(GLES20.glGetUniformLocation(program, "overlay"), 1)
            GLES20.glDisable(GLES20.GL_BLEND)
            input = SurfaceTexture(false) // Detached: MapLibre's TextureView adopts it before we attach.
            input.setDefaultBufferSize(width, height)
            GLES20.glActiveTexture(GLES20.GL_TEXTURE1)
            bindExternal(overlayTexture)
            overlayInput = SurfaceTexture(overlayTexture)
            overlayInput.setDefaultBufferSize(width, height)
            overlayInput.setOnFrameAvailableListener({ overlayFrame() }, worker)
            overlaySurface = Surface(overlayInput)
            true
        } catch (_: RuntimeException) {
            fail()
            false
        }

        fun attachInput() {
            GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
            input.attachToGLContext(mapTexture)
            bindExternal(mapTexture)
            input.setOnFrameAvailableListener({ if (!closed) run(gate.mapQueued()) }, worker)
        }

        fun resizeOverlay() { if (!closed && ::overlayInput.isInitialized) overlayInput.setDefaultBufferSize(width, height) }

        fun run(step: CompositionGate.Step) {
            if (closed) return
            when (step) {
                CompositionGate.Step.NONE -> Unit
                CompositionGate.Step.LATCH -> run(gate.latched(latch(gate.takeQueuedMaps())))
                CompositionGate.Step.OVERLAY -> {
                    val c = camera ?: return run(gate.overlayDone())
                    main.post { paintOverlay(this, c) }
                }
            }
        }

        /** Latches the newest of [queued] map buffers and looks up the exact camera stamped on it. */
        private fun latch(queued: Int): Boolean {
            try {
                repeat(queued.coerceAtLeast(1)) { input.updateTexImage() }
            } catch (_: RuntimeException) {
                return false
            }
            val timestamp = input.timestamp
            if (timestamp != 0L && timestamp == latchedTimestamp && camera != null) return true
            latchedTimestamp = timestamp
            input.getTransformMatrix(mapTransform)
            mapLatches++
            if (FrameStamp.read(timestamp, stamp)) {
                camera = StampedCamera(stamp.copyOf())
                missStreak = 0
                return true
            }
            // Leave the last complete composite on screen until a buffer arrives with a known camera.
            camera = null
            stampMisses++
            if (expectStamps && ++missStreak == MISS_LIMIT) fail()
            return false
        }

        fun overlaySkipped() = run(gate.overlayDone())

        fun watchOverlay(seq: Long) { if (overlayFrames < seq) worker.postDelayed(overlayTimeout, OVERLAY_TIMEOUT_MS) }

        private fun overlayFrame() {
            if (closed) return
            overlayFrames++
            worker.removeCallbacks(overlayTimeout)
            try {
                overlayInput.updateTexImage()
                overlayInput.getTransformMatrix(overlayTransform)
                composite()
            } catch (_: RuntimeException) {
                fail()
            }
            run(gate.overlayDone())
        }

        private fun composite() {
            val c = camera ?: return
            if (!active || closed || !c.fits(width, height, density)) return
            GLES20.glViewport(0, 0, width, height)
            // updateTexImage() binds on whichever unit is active; rebind both before sampling.
            GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, mapTexture)
            GLES20.glActiveTexture(GLES20.GL_TEXTURE1)
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, overlayTexture)
            GLES20.glUniformMatrix4fv(mapTransformUniform, 1, false, mapTransform, 0)
            GLES20.glUniformMatrix4fv(overlayTransformUniform, 1, false, overlayTransform, 0)
            GLES20.glEnableVertexAttribArray(vertex)
            GLES20.glVertexAttribPointer(vertex, 2, GLES20.GL_FLOAT, false, 0, quad)
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
            if (active && !closed && EGL14.eglSwapBuffers(display, target)) {
                composites++
                if (compositedLatch == mapLatches) overlayOnlyComposites++
                compositedLatch = mapLatches
            }
        }

        fun release() {
            worker.removeCallbacksAndMessages(null)
            if (::input.isInitialized) input.release()
            if (::overlaySurface.isInitialized) overlaySurface.release()
            if (::overlayInput.isInitialized) overlayInput.release()
            if (display != EGL14.EGL_NO_DISPLAY) {
                EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
                if (target != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, target)
                if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context)
                EGL14.eglReleaseThread()
                EGL14.eglTerminate(display)
            }
            window.release()
            thread.quitSafely()
        }
    }

    private companion object {
        /** Consecutive unstamped buffers, with the stamp layer installed, before the hook is declared broken. */
        const val MISS_LIMIT = 90
        /** A posted hardware Canvas buffer should reach the compositor within a few display frames. */
        const val OVERLAY_TIMEOUT_MS = 1500L

        const val VERTEX = """
            attribute vec2 vertex;
            uniform mat4 mapTransform;
            uniform mat4 overlayTransform;
            varying vec2 mapUv;
            varying vec2 overlayUv;
            void main() {
                gl_Position = vec4(vertex, 0., 1.);
                vec4 uv = vec4((vertex + 1.) * .5, 0., 1.);
                mapUv = (mapTransform * uv).xy;
                overlayUv = (overlayTransform * uv).xy;
            }
        """
        // Both inputs are premultiplied; the output TextureView is translucent until the basemap is opaque.
        const val FRAGMENT = """
            #extension GL_OES_EGL_image_external : require
            precision mediump float;
            varying vec2 mapUv;
            varying vec2 overlayUv;
            uniform samplerExternalOES basemap;
            uniform samplerExternalOES overlay;
            void main() {
                vec4 o = texture2D(overlay, overlayUv);
                gl_FragColor = o + texture2D(basemap, mapUv) * (1. - o.a);
            }
        """

        fun bindExternal(texture: Int) {
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
        }

        fun compile(kind: Int, source: String): Int {
            val shader = GLES20.glCreateShader(kind)
            GLES20.glShaderSource(shader, source)
            GLES20.glCompileShader(shader)
            val okay = IntArray(1)
            GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, okay, 0)
            check(okay[0] != 0) { GLES20.glGetShaderInfoLog(shader) }
            return shader
        }

        fun require(okay: Boolean, step: String) = check(okay) { "$step EGL error ${Integer.toHexString(EGL14.eglGetError())}" }
    }
}
