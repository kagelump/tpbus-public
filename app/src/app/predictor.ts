/**
 * The build's predictor (#543): `@tpbus/predictor` is a build-time alias (vite.config.ts, tsconfig.json `paths`), the production one
 * by default. This is its one importer; main.ts hands the factory to the fleet service.
 */
import { createPredictor as fromBuild } from '@tpbus/predictor';
import type { PredictorEnv, PredictorFactory } from '../core/prediction/contract';

/** Typed against the contract, so a swapped-in module that does not match it fails to type-check here
 * (presubmit also type-checks the app with `paths` on the reference predictor: tsconfig.reference.json). */
export const createPredictor: (env: PredictorEnv) => PredictorFactory = fromBuild;
