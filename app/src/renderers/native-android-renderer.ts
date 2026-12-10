// Capacitor transport for the Kotlin renderer. Only scene changes and semantic events cross this boundary.
import type { PluginListenerHandle } from '@capacitor/core';
import { loadBaseStyle } from '../data/base-style';
import { tileIndex } from '../data/tile-cache';
import { isThemeId } from '../core/theme';
import type { BasemapState } from '../renderer-api';
import {
  compileNativeBaseStyle,
  NativeRendererClient,
  nativeRendererPlugin as plugin,
  type NativeRendererBridge,
} from './native-renderer-client';

const BASE_STYLE_RETRY_MS = 30_000;
// One base style per page: recovery renderers get new bridges but reuse it.
let baseStyle: Record<string, unknown> | undefined;
let baseStyleLoad: Promise<void> | undefined;
let baseStyleFailedAt = -Infinity;

/** Loads the base style once; after a failure (e.g. offline start) retries at most every 30 s. */
function ensureBaseStyle(): Promise<void> {
  if (baseStyle) return Promise.resolve();
  if (baseStyleLoad) return baseStyleLoad;
  if (Date.now() - baseStyleFailedAt < BASE_STYLE_RETRY_MS) return Promise.resolve();
  void tileIndex().check(); // the host the next compiled style names (data/tile-hosts.ts)
  baseStyleLoad = loadBaseStyle(fetch).then(
    style => {
      baseStyle = style as Record<string, unknown>;
    },
    () => {
      baseStyleFailedAt = Date.now(); // Native keeps its last good or bundled style.
    },
  );
  return baseStyleLoad.finally(() => (baseStyleLoad = undefined));
}

/** Test hook: forget the page-wide base style. */
export function resetAndroidBaseStyleForTests(): void {
  baseStyle = undefined;
  baseStyleLoad = undefined;
  baseStyleFailedAt = -Infinity;
}

export function androidBridge(): NativeRendererBridge {
  let listenerReady: Promise<PluginListenerHandle> | undefined;
  let sentKey: string | undefined;
  const styles = new Map<string, string>();
  // Attach the compiled base style (map + stop themes, labels in the scene language, as iOS compiles it) only when
  // it changed since the last one sent, or always for initialize/resume, which start a fresh native style.
  const withStyle = (payload: string, basemap: BasemapState | undefined, always: boolean) => {
    if (!basemap) return payload;
    if (!baseStyle) {
      void ensureBaseStyle();
      return payload;
    }
    const theme = isThemeId(basemap.theme) ? basemap.theme : 'sage';
    const stopTheme = basemap.stopTheme && isThemeId(basemap.stopTheme) ? basemap.stopTheme : theme;
    const key = JSON.stringify([theme, stopTheme, basemap.language]);
    if (!always && key === sentKey) return payload;
    let style = styles.get(key);
    if (!style) {
      style = compileNativeBaseStyle(baseStyle, theme, stopTheme, basemap.language);
      if (styles.size >= 24) styles.clear();
      styles.set(key, style);
    }
    sentKey = key;
    return JSON.stringify({ ...JSON.parse(payload), baseStyleJSON: style });
  };
  return {
    async initialize({ payload }) {
      await listenerReady;
      await ensureBaseStyle();
      return plugin.initialize({ payload: withStyle(payload, JSON.parse(payload).initialScene.basemap, true) });
    },
    suspend: () => plugin.suspend(),
    resume: ({ payload }) => plugin.resume({ payload: withStyle(payload, JSON.parse(payload).snapshot.basemap, true) }),
    dispose: () => plugin.dispose(),
    applyStyleConfig: opts => plugin.applyStyleConfig(opts),
    getDiagnostics: () => plugin.getDiagnostics(),
    resetDiagnostics: () => plugin.resetDiagnostics(),
    postDirect: payload => {
      // Fleet and camera envelopes are frequent and never carry a basemap: skip re-parsing them.
      const basemap = payload.includes('"basemap"') ? JSON.parse(payload).transaction?.replace?.basemap : undefined;
      void plugin.submit({ payload: withStyle(payload, basemap, false) }).catch(() => {});
    },
    subscribeDirect: fn => {
      const handle = plugin.addListener('rendererEvent', fn);
      listenerReady = handle;
      return () =>
        void handle.then(
          h => h.remove(),
          () => {},
        );
    },
  };
}

export class NativeAndroidRenderer extends NativeRendererClient {
  constructor(bridge: NativeRendererBridge = androidBridge()) {
    super(bridge, { loadBaseStyleJson: async () => undefined });
  }
}
