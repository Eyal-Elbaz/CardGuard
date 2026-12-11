export { extractCandidates } from "./candidates";
export {
  hasStrongCardMetadata,
  hasWeakCardMetadata,
  isCardFieldMetadata,
  type CardFieldMetadata,
} from "./card-field";
export { luhn, looksLikeCardNumber } from "./cards";
export { registrableDomain } from "./domains";
export {
  getPageReputationSignals,
  type PageReputationContext,
} from "./reputation";
export { isKnownProcessorOrigin } from "./processors";
export {
  DEFAULT_SETTINGS,
  normalizeSettings,
  type CardGuardSettings,
} from "./settings";
export {
  SIGNAL_SCORE_CONFIG,
  LOW_TIER_MIN_SENSITIVITY,
  scoreSignals,
  scoreSignalsForSensitivity,
  thresholdsForSensitivity,
  type Signal,
  type SignalLevel,
  type SignalScore,
} from "./scoring";
