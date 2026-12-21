/*
  Validation for the scalar settings accepted by `setConfig` and read from
  babelpod.config.json. Invalid values are rejected (dropped), never clamped,
  so the previous value stays. `defaultOutputVolumes` (sanitized, clamped per
  entry) and `allowedHosts` (normalizeAllowedHosts) have their own handling.
*/
const { validAutoOffSettings } = require('./turntable');

const MAXIMUM_TEXT_LENGTH = 256;
const MAXIMUM_DISPLAY_NAME_LENGTH = 64;
const MAXIMUM_DEFAULT_OUTPUTS = 64;

const isTextWithin = (value, maximumLength) => typeof value === 'string' && value.length <= maximumLength;

const GENERAL_RULES = {
  displayName: (value) => isTextWithin(value, MAXIMUM_DISPLAY_NAME_LENGTH),
  defaultInputId: (value) => value === null || isTextWithin(value, MAXIMUM_TEXT_LENGTH),
  defaultOutputIds: (value) => Array.isArray(value) && value.length <= MAXIMUM_DEFAULT_OUTPUTS &&
    value.every((entry) => isTextWithin(entry, MAXIMUM_TEXT_LENGTH)),
  defaultVolume: (value) => Number.isFinite(value) && value >= 0 && value <= 100,
  autoconnectEnabled: (value) => typeof value === 'boolean',
  // Linear RMS, 0.0-1.0; 0 would trigger on digital silence
  autoconnectThreshold: (value) => Number.isFinite(value) && value > 0 && value <= 1
};

const AUTO_OFF_KEYS = [
  'autoOffEnabled', 'autoOffSilenceThresholdDb', 'autoOffNoiseFloorDb', 'autoOffSilenceMinutes',
  'autoOffIdleEnabled', 'autoOffIdleMinutes'
];

const VALIDATED_CONFIG_KEYS = [...Object.keys(GENERAL_RULES), ...AUTO_OFF_KEYS];

// Returns only the settings in `settings` that pass their rule. `current` is
// the configuration the result will be applied on top of (for the noise
// floor / threshold pair rule).
function validConfigSettings(settings = {}, current = {}) {
  const valid = {};
  for (const [key, isValid] of Object.entries(GENERAL_RULES)) {
    if (key in settings && isValid(settings[key])) valid[key] = settings[key];
  }
  return { ...valid, ...validAutoOffSettings(settings, current) };
}

module.exports = { validConfigSettings, VALIDATED_CONFIG_KEYS };
