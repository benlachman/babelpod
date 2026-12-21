const { configFromFile } = require('../lib/configSettings');

const defaults = {
  displayName: 'Pi', defaultVolume: 50, autoconnectThreshold: 0.01, autoOffSilenceThresholdDb: -43,
  autoOffNoiseFloorDb: -62, autoOffSilenceMinutes: 20
};

describe('configFromFile', () => {
  test('keeps a finite pair without a dead band and warns once', () => {
    const warn = jest.fn();
    expect(configFromFile({ autoOffSilenceThresholdDb: -50, autoOffNoiseFloorDb: -49 }, defaults, warn))
      .toEqual({ autoOffSilenceThresholdDb: -50, autoOffNoiseFloorDb: -49 });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('checks the pair against the stored value merged over the defaults', () => {
    const warn = jest.fn();
    // Kept, not dropped; the default floor -62 is above -70, so it warns about the pair
    expect(configFromFile({ autoOffSilenceThresholdDb: -70 }, defaults, warn)).toEqual({ autoOffSilenceThresholdDb: -70 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('(-62)');
    warn.mockClear();
    configFromFile({ autoOffSilenceThresholdDb: -50 }, defaults, warn); // default floor -62 leaves 12 dB
    expect(warn).not.toHaveBeenCalled();
  });

  test('rounds and clamps silence minutes; falls back below 1', () => {
    const warn = jest.fn();
    expect(configFromFile({ autoOffSilenceMinutes: 300.4 }, defaults, warn)).toEqual({ autoOffSilenceMinutes: 240 });
    expect(configFromFile({ autoOffSilenceMinutes: '12.6' }, defaults, warn)).toEqual({ autoOffSilenceMinutes: 13 });
    expect(configFromFile({ autoOffSilenceMinutes: 0 }, defaults, warn)).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('autoconnectThreshold 0 reads as 0.002, as it did before; display name is truncated', () => {
    const warn = jest.fn();
    expect(configFromFile({ autoconnectThreshold: 0, displayName: 'x'.repeat(70) }, defaults, warn))
      .toEqual({ autoconnectThreshold: 0.002, displayName: 'x'.repeat(64) });
    expect(configFromFile({ autoconnectThreshold: -1 }, defaults, warn)).toEqual({});
  });

  test('still rejects what the previous version rejected: threshold outside -90..-20', () => {
    expect(configFromFile({ autoOffSilenceThresholdDb: -10 }, defaults, jest.fn())).toEqual({});
  });
});
