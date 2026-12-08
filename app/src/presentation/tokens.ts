// Presentation tokens (docs/architecture/map-presentation.md#tokens): the constants both map backends must agree on, in one place.
// Refactor Phase 0 step 0.6. The GL JS layers (ui/) and the native host (renderers/) import these instead of keeping copies. For the Swift
// and Kotlin renderers' own copies (BusTrack.staleGrey, its malformed-colour fallback, and approach, LaneStyle.fadeLenM, NativeRendererController.paletteHex) the file
// tests/fixtures/renderer/tokens.json is generated from this one (`npm run build:tokens`); their tests adopt it with the next native
// change, since a test under native/, ios/ or android/ changes the native fingerprint and so needs a store release.
// core/ cannot import presentation/, so its copy (bus-box) is pinned to these by tests/tokens.test.ts instead.
// The web map's lane length and bay come from the lanes channel (step 3.4g), so ui/tune.ts no longer has knobs for them.
import { NEXT_BUS } from '../core/prediction/policy';
import { PALS } from '../core/theme';
import { DEFAULT_APPEARANCE_TOKENS } from '../renderer-api/config';

export const TOKENS = {
  /** Bumped when a token is renamed or its meaning changes (the fixture's readers check it). */
  version: 2,
  bus: {
    /**
     * A bus whose colour is malformed is drawn in this grey. A silent bus is never greyed: it is hidden past its hide limit (version 2
     * removed the 60 s `staleAfterS` grey and renamed `staleGreyHex` to this).
     */
    fallbackHex: '#8d939b',
    /** The followed bus and the road ahead of it (the renderer contract's appearance token). */
    approachHex: DEFAULT_APPEARANCE_TOKENS.approachColorHex,
  },
  lane: {
    /** Lanes are drawn this far from the stop, fading out along it (iOS LaneStyle.fadeLenM). */
    fadeLenM: 180,
    /** The boarding bay's length back along the approach. */
    bayM: 16,
  },
  stop: {
    /** A bus within this many metres of a stop is at it (the predictor's next-bus rule). */
    atStopM: NEXT_BUS.atStopM,
  },
  signal: {
    /** Off a ride, signal heads show from this zoom (below it none are drawn or sent)... */
    minZoom: 15.5,
    /** ...for at most this many controllers... */
    maxInView: 60,
    /** ...within the view's bounds grown by this fraction of their width and height on each side (0: the exact view). */
    boundsPad: 0,
  },
  /** The boarding sides' colours, by side index (core/theme.ts PALS, the `c` of each). */
  palette: PALS.map(p => p.c),
} as const;

export type PresentationTokens = typeof TOKENS;
