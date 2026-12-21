const { createLogger } = require('../lib/logger');

const recordingSinks = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn() });

describe('createLogger', () => {
  test('with LOG_LEVEL unset, debug lines (whole objects, chatty events) are not printed', () => {
    const sinks = recordingSinks();
    const log = createLogger(undefined, sinks);
    log.debug('Loaded config:', { displayName: 'BabelPod' });
    log.info('Client connected');
    log.warn('careful');
    log.error('broken');
    expect(sinks.log.mock.calls).toEqual([['Client connected']]);
    expect(sinks.warn).toHaveBeenCalledWith('careful');
    expect(sinks.error).toHaveBeenCalledWith('broken');
  });

  test('LOG_LEVEL=debug prints debug lines, case-insensitively', () => {
    const sinks = recordingSinks();
    createLogger('DEBUG', sinks).debug('Loaded config:', { a: 1 });
    expect(sinks.log).toHaveBeenCalledWith('Loaded config:', { a: 1 });
  });

  test('warn level hides info, and an unknown level falls back to info', () => {
    const quiet = recordingSinks();
    createLogger('warn', quiet).info('hidden');
    expect(quiet.log).not.toHaveBeenCalled();
    const fallback = recordingSinks();
    createLogger('nonsense', fallback).debug('hidden');
    expect(fallback.log).not.toHaveBeenCalled();
  });
});

describe('redactSecrets', () => {
  const { redactSecrets, redactText } = require('../lib/logger');
  const configWithSecrets = {
    displayName: 'BabelPod',
    turntablePlugPairingCode: '3497-011-2332',
    nested: { passcode: 20202021, discriminator: 3840, qrPayload: 'MT:Y.K9042C00KA0648G00', apiKey: 'abc', token: 't' },
    outputs: [{ password: 'hunter2', name: 'Kitchen' }],
  };

  test('no secret value appears in what a debug logger prints', () => {
    const sinks = recordingSinks();
    createLogger('debug', sinks).debug('Loaded config:', redactSecrets(configWithSecrets));
    const printed = JSON.stringify(sinks.log.mock.calls);
    ['3497-011-2332', '20202021', '3840', 'MT:Y.K9042C00KA0648G00', 'abc', 'hunter2'].forEach(secret =>
      expect(printed).not.toContain(secret));
    expect(printed).toContain('BabelPod');
    expect(printed).toContain('Kitchen');
  });

  test('does not modify the object it redacts', () => {
    redactSecrets(configWithSecrets);
    expect(configWithSecrets.turntablePlugPairingCode).toBe('3497-011-2332');
  });

  test('removes a code, dashed or digits only, from an error message', () => {
    expect(redactText('bad code 3497-011-2332 / 34970112332', ['3497-011-2332'])).toBe('bad code [redacted] / [redacted]');
    expect(redactText('unrelated', [null])).toBe('unrelated');
  });
});
