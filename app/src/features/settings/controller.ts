// features/settings/controller: the headless half of the ⋯ menu's dialogs (Phase 2 step 2.1a). It holds what About shows beyond the
// language (the platform data's snapshot and coverage, the native shell's version), the version-line taps that switch the update
// channel, and the Map colours choice; it takes everything platform-specific as `Deps`. No DOM: view.ts binds it to the dialogs.

import { store, type ReadStore } from '../../core/store';
import type { AboutPlatforms } from '../../ui/about';
import { aboutNative, otherChannel, themeChoice, versionTap, type UpdateChannel } from './model';
import type { ThemeId } from '../../core/theme';

export interface AboutInfo {
  platforms: AboutPlatforms | null;
  native: { platform: 'ios' | 'android'; version: string } | null;
}

export interface SettingsControllerDeps {
  /** The platform data bundle About summarises (cached by the loader after the first call). */
  loadPlatforms(): Promise<AboutPlatforms | null>;
  /** The native shell's version, or null on the web. */
  nativeVersion(): Promise<string | null>;
  /** Capacitor's platform name: 'ios', 'android' or 'web'. */
  platform(): string;
  /** The update channel, kept on this device. */
  channel: { get(): UpdateChannel; set(c: UpdateChannel): void };
  /** Save a Map colours choice (the map behind the dialog recolours from the settings subscription). */
  setTheme(key: 'mapTheme' | 'stopTheme', value: ThemeId): void;
  now(): number;
}

export class SettingsController {
  private readonly info = store<AboutInfo>({ platforms: null, native: null });
  /** What About shows besides the language and the channel. */
  readonly about: ReadStore<AboutInfo> = { get: this.info.get, subscribe: this.info.subscribe };
  private taps: number[] = [];

  constructor(private readonly deps: SettingsControllerDeps) {}

  get channel(): UpdateChannel {
    return this.deps.channel.get();
  }

  /**
   * Load what About shows. The platform data lands first and the native version after it, each as soon as it is known, as bootstrap.ts
   * set them before: a re-render in between (a language change) sees the new data with the previous native version.
   */
  async loadAbout(): Promise<void> {
    const platforms = await this.deps.loadPlatforms();
    this.info.set({ ...this.info.get(), platforms });
    const version = await this.deps.nativeVersion();
    this.info.set({ ...this.info.get(), native: aboutNative(version, this.deps.platform()) });
  }

  /** A tap on About's version line; true when it was the seventh in the window and switched the update channel. */
  tapVersion(): boolean {
    const r = versionTap(this.taps, this.deps.now());
    this.taps = r.taps;
    if (r.switchChannel) this.deps.channel.set(otherChannel(this.deps.channel.get()));
    return r.switchChannel;
  }

  /** A change in the Map colours dialog; false when it was not a theme choice. */
  chooseTheme(name: string, type: string, value: string): boolean {
    const c = themeChoice(name, type, value);
    if (!c) return false;
    this.deps.setTheme(c.key, c.value);
    return true;
  }
}
