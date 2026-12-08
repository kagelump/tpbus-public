// The prediction contract's conformance suite (tests/contracts/prediction-conformance.ts) on the public reference predictor; the
// production predictor's run is prediction-conformance-production.test.ts.
import { createPredictor } from '../src/core/prediction/reference';
import { NO_GEO } from '../src/core/prediction/contract';
import { describePredictorConformance } from './contracts/prediction-conformance';

describePredictorConformance('reference', createPredictor({ simEnabled: false, log: () => {}, geo: NO_GEO }));
