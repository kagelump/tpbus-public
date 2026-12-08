// The camera director's interactivity for a SceneController under test that does not look at gestures (ui/controller's
// `MapInteractivity`, step 3.5d): it switches nothing. Tests that check gestures pass a real director (controller-interactivity).
import type { MapInteractivity } from '../../src/ui/controller';

export const NO_INTERACTIVITY: MapInteractivity = { interactive() {} };
