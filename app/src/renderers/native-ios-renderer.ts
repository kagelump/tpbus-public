// Native iOS transport for TPBusRenderer v1.
import { loadBaseStyle } from '../data/base-style';
import { isThemeId, type ThemeId } from '../core/theme';
import { RENDERER_PROTOCOL_VERSION, type BasemapState, type RendererEvent } from '../renderer-api';
import { NativeRendererClient, nativeRendererPlugin as Plugin, type NativeRendererBridge } from './native-renderer-client';
import { nativeCrossingPaint, nativeThemePaints } from './native-theme-paints';
import { work } from '../measurement/work';

export type { NativeRendererBridge } from './native-renderer-client';

type DirectWindow = Window & {
  webkit?: { messageHandlers?: { tpbusRenderer?: { postMessage(body: string): void } } };
  __tpbusRendererEvent?: (event: RendererEvent) => void;
};

/**
 * The Swift renderer compiles its style once, at initialize, in the map theme of the moment. A later theme change (the scene's
 * `basemap.theme`) reaches it as a `basemapPaints` message: the themed colours of its layers (native-theme-paints.ts), set in place,
 * and of its zebra crossings.
 * A binary without the message ignores it (an unknown kind), so this needs no protocol version.
 */
export function themedPosting(
  post: (json: string) => void,
  loadStyle: () => Promise<{ layers?: unknown[] }> = () => loadBaseStyle(fetch) as Promise<{ layers?: unknown[] }>,
) {
  let style: Promise<{ layers?: unknown[] }> | undefined;
  /** The theme the native style is in, or is about to be. */
  let shown: ThemeId | undefined;
  /** The newest basemap the page sent: a renderer that finished initializing follows it, not its (possibly older) initial scene. */
  let latest: BasemapState | undefined;
  const themeOf = (basemap: BasemapState | undefined): ThemeId | undefined =>
    basemap ? (isThemeId(basemap.theme) ? basemap.theme : 'sage') : undefined;
  return {
    /** A new renderer: its style is compiled in the scene's theme, or is the bundled unthemed one if that failed. Send it the colours. */
    restart() {
      shown = undefined;
    },
    /** The basemap to follow once a renderer has started: the newest the page sent, else the one it started with. */
    current(initial: BasemapState | undefined): BasemapState | undefined {
      return latest ?? initial;
    },
    /** Recolour the native style if this scene's theme is not the one it is in. */
    follow(basemap: BasemapState | undefined) {
      if (basemap) latest = basemap;
      const theme = themeOf(basemap);
      if (!theme || theme === shown) return;
      shown = theme;
      style ??= loadStyle().catch(err => {
        style = undefined;
        throw err;
      });
      style.then(
        s => {
          if (shown !== theme) return; // a newer theme was chosen meanwhile: its own message follows
          try {
            post(
              JSON.stringify({
                protocolVersion: RENDERER_PROTOCOL_VERSION,
                kind: 'basemapPaints',
                paints: work('base_style', () => [...nativeThemePaints(s, theme), nativeCrossingPaint(theme)]),
              }),
            );
          } catch {
            shown = undefined; // a style it cannot read: load it again next time
            style = undefined;
          }
        },
        () => {
          // No base style. The basemap is deduplicated upstream, so the next try is the next basemap change or a resume.
          if (shown === theme) shown = undefined;
        },
      );
    },
  };
}

/**
 * A tap this soon after a map gesture ended belongs to that gesture's touch. iOS's tap recogniser allows a finger about 45 pt of travel,
 * so a short drag pans the map and also counts as a tap; and it reports a tap only after the double-tap wait (about 0.35 s after the
 * lift), so the window is that and a margin for the bridge. A quick tap that catches a gliding map is dropped too (its touch ends the
 * glide): the rider taps again.
 */
export const DRAG_TAP_MS = 450;

/** The events without the taps that were short map drags: a tap during a gesture (or its glide), or within DRAG_TAP_MS of its end. */
export function withoutDragTaps(fn: (e: RendererEvent) => void, now: () => number = () => performance.now()): (e: RendererEvent) => void {
  let moving = false;
  let endedAt = -Infinity;
  return e => {
    if (e.kind === 'cameraGestureStarted') moving = true;
    else if (e.kind === 'cameraGestureEnded') {
      moving = false;
      endedAt = now();
    } else if (e.kind === 'status' && e.status.phase !== 'ready')
      moving = false; // a renderer that went away ends no gesture
    // Nor does a gesture's glide cut short by an instant camera command: a completed command means no gesture has the camera.
    else if (e.kind === 'cameraCommandEnded' && e.outcome === 'completed') moving = false;
    else if (e.kind === 'tap' && (moving || now() - endedAt < DRAG_TAP_MS)) return;
    fn(e);
  };
}

function defaultNativeBridge(): NativeRendererBridge {
  const listeners = new Set<(e: RendererEvent) => void>();
  const win = window as DirectWindow;
  if (!win.__tpbusRendererEvent) {
    win.__tpbusRendererEvent = (e: RendererEvent) => {
      for (const fn of listeners) fn(e);
    };
  }
  const post = (json: string) => win.webkit?.messageHandlers?.tpbusRenderer?.postMessage(json);
  const theme = themedPosting(post);
  return {
    initialize: async opts => {
      const caps = await Plugin.initialize(opts);
      // The new renderer exists only now: colours posted while it started went to the old one (or none), so send them again.
      theme.restart();
      theme.follow(theme.current(JSON.parse(opts.payload).initialScene?.basemap));
      return caps;
    },
    suspend: () => Plugin.suspend(),
    resume: opts => {
      const done = Plugin.resume(opts);
      theme.follow(JSON.parse(opts.payload).snapshot?.basemap);
      return done;
    },
    dispose: () => Plugin.dispose(),
    applyStyleConfig: opts => Plugin.applyStyleConfig(opts),
    getDiagnostics: () => Plugin.getDiagnostics(),
    resetDiagnostics: () => Plugin.resetDiagnostics(),
    postDirect: json => {
      post(json);
      // Fleet and camera envelopes are frequent and never carry a basemap: skip re-parsing them.
      if (json.includes('"basemap"')) theme.follow(JSON.parse(json).transaction?.replace?.basemap);
    },
    subscribeDirect: fn => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export class NativeIOSRenderer extends NativeRendererClient {
  constructor(
    opts: { bridge?: NativeRendererBridge; loadBaseStyleJson?: (theme: string, stopTheme?: string) => Promise<string | undefined> } = {},
  ) {
    const bridge = opts.bridge ?? defaultNativeBridge();
    super({ ...bridge, subscribeDirect: fn => bridge.subscribeDirect(withoutDragTaps(fn)) }, opts);
  }
}
