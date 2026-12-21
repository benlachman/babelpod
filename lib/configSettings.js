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

// What each setting accepts, as shown to the user when `setConfig` drops it.
// Keep in step with the rules above and with API.md. No rule contains a
// semicolon: `rejectedSettingsMessage` uses it as the separator.
const SETTING_RULE_TEXT = {
  displayName: 'Display name must be at most 64 characters',
  defaultInputId: 'Default input must be text of at most 256 characters, or empty',
  defaultOutputIds: 'Default outputs must be a list of at most 64 entries, each at most 256 characters',
  defaultVolume: 'Default volume must be from 0 to 100',
  autoconnectEnabled: 'Autoconnect must be on or off',
  autoconnectThreshold: 'Autoconnect threshold must be greater than 0 and at most 1',
  allowedHosts: 'Allowed hosts must be a list of at most 32 valid host names',
  autoOffEnabled: 'Silence auto-off must be on or off',
  autoOffSilenceThresholdDb: 'Silence threshold must be from \u221290 to \u221220 dB and at least 3 dB above the noise floor',
  autoOffNoiseFloorDb: 'Noise floor must be from \u221290 to \u221230 dB and at least 3 dB below the silence threshold',
  autoOffSilenceMinutes: 'Silence minutes must be a whole number from 1 to 240',
  autoOffIdleEnabled: 'Idle limit must be on or off',
  autoOffIdleMinutes: 'Idle minutes must be a whole number from 15 to 240'
};

// One message for every setting a `setConfig` payload had rejected, or null
// when nothing was rejected.
function rejectedSettingsMessage(rejectedKeys) {
  const rules = rejectedKeys.map((key) => SETTING_RULE_TEXT[key] ?? `${key} is not valid`);
  if (rules.length === 0) return null;
  if (rules.length === 1) return `${rules[0]}; not saved.`;
  return `Not saved: ${rules.join('; ')}.`;
}

module.exports = { validConfigSettings, rejectedSettingsMessage, VALIDATED_CONFIG_KEYS };
