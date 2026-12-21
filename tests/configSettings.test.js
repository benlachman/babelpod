const { validConfigSettings, rejectedSettingsMessage, VALIDATED_CONFIG_KEYS } = require('../lib/configSettings');

describe('rejectedSettingsMessage', () => {
  test('returns null when nothing was rejected', () => {
    expect(rejectedSettingsMessage([])).toBeNull();
  });

  test('names one setting with its range and pair rule', () => {
    expect(rejectedSettingsMessage(['autoOffNoiseFloorDb'])).toBe(
      'Noise floor must be from \u221290 to \u221230 dB and at least 3 dB below the silence threshold; not saved.'
    );
  });

  test('lists every rejected setting in one message', () => {
    expect(rejectedSettingsMessage(['defaultVolume', 'autoOffIdleMinutes'])).toBe(
      'Not saved: Default volume must be from 0 to 100; Idle minutes must be a whole number from 15 to 240.'
    );
  });

  test('has a human rule for every validated key and allowedHosts', () => {
    for (const key of [...VALIDATED_CONFIG_KEYS, 'allowedHosts']) {
      const message = rejectedSettingsMessage([key]);
      expect(message).not.toContain('is not valid');
      expect(message.endsWith('; not saved.')).toBe(true);
    }
  });

  test('falls back to the key name for an unknown setting', () => {
    expect(rejectedSettingsMessage(['mystery'])).toBe('mystery is not valid; not saved.');
  });

  test('stated ranges match what validConfigSettings accepts', () => {
    expect(validConfigSettings({ autoOffSilenceMinutes: 240 })).toHaveProperty('autoOffSilenceMinutes');
    expect(validConfigSettings({ autoOffSilenceMinutes: 241 })).not.toHaveProperty('autoOffSilenceMinutes');
    expect(validConfigSettings({ autoOffIdleMinutes: 14 })).not.toHaveProperty('autoOffIdleMinutes');
    expect(validConfigSettings({ defaultVolume: 100 })).toHaveProperty('defaultVolume');
    expect(validConfigSettings({ defaultVolume: 101 })).not.toHaveProperty('defaultVolume');
  });
});
