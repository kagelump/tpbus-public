// Versioned appearance tokens and rendering preferences: atomic validation, safety clamping, and LKG fallback.
import type { AppearanceTokens, RendererStyleConfig, RenderingPreferences } from './index';

export const DEFAULT_APPEARANCE_TOKENS: AppearanceTokens = {
  schemaVersion: 1,
  approachColorHex: '#ad480f',
  selectedColorHex: '#c7703a',
  defaultVehicleColorHex: '#26598f',
  dotRadiusPt: { minZoom: 2.5, midZoom: 5, closeZoom: 7.5 },
  vehicle3dMetres: { length: 11.2, width: 2.5, height: 3.3 },
  closeUpZoomThreshold: 15.8,
  minFleetZoom: 12,
  badgeFontSizePt: 11,
};

export const DEFAULT_RENDERING_PREFERENCES: RenderingPreferences = {
  schemaVersion: 1,
  focusedFleetHz: 20,
  contextFleetHz: 12,
  lowPowerFleetHz: 8,
  normalMaxFps: 60,
  lowPowerMaxFps: 30,
  maxCachedPaths: 160,
};

export const DEFAULT_STYLE_CONFIG: RendererStyleConfig = {
  schemaVersion: 1,
  configRevision: 'bundled-v1',
  appearance: DEFAULT_APPEARANCE_TOKENS,
  preferences: DEFAULT_RENDERING_PREFERENCES,
};

export interface ConfigSafetyLimits {
  focusedFleetHz: readonly [min: number, max: number];
  contextFleetHz: readonly [min: number, max: number];
  lowPowerFleetHz: readonly [min: number, max: number];
  normalMaxFps: readonly [min: number, max: number];
  lowPowerMaxFps: readonly [min: number, max: number];
  maxCachedPaths: readonly [min: number, max: number];
}

export const DEFAULT_SAFETY_LIMITS: ConfigSafetyLimits = {
  focusedFleetHz: [4, 30],
  contextFleetHz: [1, 20],
  lowPowerFleetHz: [1, 10],
  normalMaxFps: [20, 60],
  lowPowerMaxFps: [10, 30],
  maxCachedPaths: [32, 512],
};

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function finitePos(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function clamp(v: number, [lo, hi]: readonly [number, number]): { value: number; clamped: boolean } {
  if (v < lo) return { value: lo, clamped: true };
  if (v > hi) return { value: hi, clamped: true };
  return { value: v, clamped: false };
}

export type ConfigValidationResult = { ok: true; clamped: boolean; config: RendererStyleConfig } | { ok: false; reason: string };

/**
 * Validate the complete style config set atomically and clamp out-of-range numeric preferences
 * to backend safety limits. Invalid/incompatible schemas are rejected with no partial mutation.
 */
export function validateStyleConfig(input: unknown, limits: ConfigSafetyLimits = DEFAULT_SAFETY_LIMITS): ConfigValidationResult {
  if (!input || typeof input !== 'object') return { ok: false, reason: 'config must be an object' };
  const c = input as Partial<RendererStyleConfig>;
  if (c.schemaVersion !== 1) return { ok: false, reason: `unsupported config schemaVersion: ${String(c.schemaVersion)}` };
  if (typeof c.configRevision !== 'string' || !c.configRevision.trim()) return { ok: false, reason: 'missing configRevision' };

  const a = c.appearance as Partial<AppearanceTokens> | undefined;
  if (!a || typeof a !== 'object' || a.schemaVersion !== 1) return { ok: false, reason: 'invalid appearance schemaVersion' };
  if (
    !HEX_RE.test(String(a.approachColorHex)) ||
    !HEX_RE.test(String(a.selectedColorHex)) ||
    !HEX_RE.test(String(a.defaultVehicleColorHex))
  ) {
    return { ok: false, reason: 'invalid appearance hex colour' };
  }
  const dr = a.dotRadiusPt;
  if (!dr || !finitePos(dr.minZoom) || !finitePos(dr.midZoom) || !finitePos(dr.closeZoom)) {
    return { ok: false, reason: 'invalid dotRadiusPt' };
  }
  const v3 = a.vehicle3dMetres;
  if (!v3 || !finitePos(v3.length) || !finitePos(v3.width) || !finitePos(v3.height)) {
    return { ok: false, reason: 'invalid vehicle3dMetres' };
  }
  if (!finitePos(a.closeUpZoomThreshold) || !finitePos(a.minFleetZoom) || !finitePos(a.badgeFontSizePt)) {
    return { ok: false, reason: 'invalid appearance numeric fields' };
  }

  const p = c.preferences as Partial<RenderingPreferences> | undefined;
  if (!p || typeof p !== 'object' || p.schemaVersion !== 1) return { ok: false, reason: 'invalid preferences schemaVersion' };
  const fields = ['focusedFleetHz', 'contextFleetHz', 'lowPowerFleetHz', 'normalMaxFps', 'lowPowerMaxFps', 'maxCachedPaths'] as const;
  for (const k of fields) {
    if (!finitePos(p[k])) return { ok: false, reason: `invalid preference ${k}` };
  }

  const fHz = clamp(p.focusedFleetHz!, limits.focusedFleetHz);
  const cHz = clamp(p.contextFleetHz!, limits.contextFleetHz);
  const lpHz = clamp(p.lowPowerFleetHz!, limits.lowPowerFleetHz);
  const nFps = clamp(Math.round(p.normalMaxFps!), limits.normalMaxFps);
  const lpFps = clamp(Math.round(p.lowPowerMaxFps!), limits.lowPowerMaxFps);
  const maxPaths = clamp(Math.round(p.maxCachedPaths!), limits.maxCachedPaths);
  const clamped = fHz.clamped || cHz.clamped || lpHz.clamped || nFps.clamped || lpFps.clamped || maxPaths.clamped;

  return {
    ok: true,
    clamped,
    config: {
      schemaVersion: 1,
      configRevision: c.configRevision.trim(),
      appearance: {
        schemaVersion: 1,
        approachColorHex: a.approachColorHex!,
        selectedColorHex: a.selectedColorHex!,
        defaultVehicleColorHex: a.defaultVehicleColorHex!,
        dotRadiusPt: { minZoom: dr.minZoom, midZoom: dr.midZoom, closeZoom: dr.closeZoom },
        vehicle3dMetres: { length: v3.length, width: v3.width, height: v3.height },
        closeUpZoomThreshold: a.closeUpZoomThreshold,
        minFleetZoom: a.minFleetZoom,
        badgeFontSizePt: a.badgeFontSizePt,
      },
      preferences: {
        schemaVersion: 1,
        focusedFleetHz: fHz.value,
        contextFleetHz: cHz.value,
        lowPowerFleetHz: lpHz.value,
        normalMaxFps: nFps.value,
        lowPowerMaxFps: lpFps.value,
        maxCachedPaths: maxPaths.value,
      },
    },
  };
}

export interface ConfigKV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const LKG_STYLE_CONFIG_KEY = 'tpbus.renderer.lkgStyleConfig.v1';

/**
 * Atomic config activation store with Last-Known-Good (LKG) persistence and bundled defaults fallback.
 * Failed activations never partially mutate active or persisted config.
 */
export class StyleConfigStore {
  private active: RendererStyleConfig;

  constructor(
    private kv: ConfigKV | null = null,
    private limits: ConfigSafetyLimits = DEFAULT_SAFETY_LIMITS,
    bundled: RendererStyleConfig = DEFAULT_STYLE_CONFIG,
  ) {
    const saved = this.loadLkg();
    this.active = saved ?? bundled;
  }

  get current(): RendererStyleConfig {
    return this.active;
  }

  activate(candidate: unknown): { accepted: boolean; clamped: boolean; effective: RendererStyleConfig; reason?: string } {
    const res = validateStyleConfig(candidate, this.limits);
    if (!res.ok) return { accepted: false, clamped: false, effective: this.active, reason: res.reason };
    this.active = res.config;
    try {
      this.kv?.setItem(LKG_STYLE_CONFIG_KEY, JSON.stringify(res.config));
    } catch {
      // Storage unavailability must not break active config activation.
    }
    return { accepted: true, clamped: res.clamped, effective: this.active };
  }

  private loadLkg(): RendererStyleConfig | null {
    try {
      const raw = this.kv?.getItem(LKG_STYLE_CONFIG_KEY);
      if (!raw) return null;
      const parsed = validateStyleConfig(JSON.parse(raw), this.limits);
      return parsed.ok ? parsed.config : null;
    } catch {
      return null;
    }
  }
}
