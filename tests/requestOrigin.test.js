const { checkRequestOrigin, createRateLimitedLogger } = require('../lib/requestOrigin');

const boxHostname = 'airspin-1a2b';
function check(hostHeader, originHeader, extra = {}) {
  return checkRequestOrigin({ hostHeader, originHeader, hostname: boxHostname, allowedHosts: [], ...extra });
}

describe('checkRequestOrigin Host', () => {
  test.each([
    ['192.168.1.20'], ['192.168.1.20:3000'], ['[::1]'], ['[::1]:3000'], ['[fe80::1]:3000'],
    ['localhost'], ['localhost:3000'], ['LOCALHOST:3000'],
    ['airspin-1a2b'], ['airspin-1a2b.local'], ['airspin-1a2b.local:3000'], ['AirSpin-1A2B.LOCAL:3000'],
    ['other-box.local'], ['living-room.local:3000'], ['Other-Box.LOCAL'], ['other-box.local.']
  ])('allows %s', (hostHeader) => {
    expect(check(hostHeader, undefined).allowed).toBe(true);
  });

  test('allows a box hostname that already includes .local', () => {
    expect(check('airspin-1a2b.local', undefined, { hostname: 'airspin-1a2b.local' }).allowed).toBe(true);
    expect(check('airspin-1a2b', undefined, { hostname: 'airspin-1a2b.local' }).allowed).toBe(true);
  });

  test('allows hosts listed in allowedHosts, case-insensitively', () => {
    expect(check('music.example.home:3000', undefined, { allowedHosts: ['Music.Example.Home'] }).allowed).toBe(true);
  });

  test.each([['evil.example'], ['evil.example:3000'], ['airspin-1a2b.evil.example'], ['local.evil.example'], ['evil.local.example'], ['notlocal']])(
    'denies rebinding host %s', (hostHeader) => {
      const decision = check(hostHeader, undefined);
      expect(decision.allowed).toBe(false);
      expect(decision.reason).toMatch(/Host/);
    });

  test('allows any Host while setup mode is active, but still checks Origin', () => {
    const setupModeActive = () => true;
    expect(check('captive.apple.com', undefined, { setupModeActive }).allowed).toBe(true);
    expect(check('evil.example:3000', 'http://evil.example:3000', { setupModeActive }).allowed).toBe(true);
    expect(check('captive.apple.com', 'http://evil.example', { setupModeActive }).allowed).toBe(false);
    expect(check('captive.apple.com', undefined, { setupModeActive: () => false }).allowed).toBe(false);
  });

  test('denies a missing Host header', () => {
    expect(check(undefined, undefined).allowed).toBe(false);
  });
});

describe('checkRequestOrigin Origin', () => {
  test('allows a missing Origin', () => {
    expect(check('airspin-1a2b.local:3000', undefined).allowed).toBe(true);
  });

  test('allows an Origin matching Host', () => {
    expect(check('airspin-1a2b.local:3000', 'http://airspin-1a2b.local:3000').allowed).toBe(true);
    expect(check('192.168.1.20:3000', 'http://192.168.1.20:3000').allowed).toBe(true);
    expect(check('[::1]:3000', 'http://[::1]:3000').allowed).toBe(true);
    expect(check('airspin-1a2b.local', 'https://airspin-1a2b.local').allowed).toBe(true);
    expect(check('airspin-1a2b.local', 'http://airspin-1a2b.local:80').allowed).toBe(true);
    expect(check('AirSpin-1A2B.local:3000', 'http://airspin-1a2b.LOCAL:3000').allowed).toBe(true);
  });

  test('denies an Origin on another site', () => {
    expect(check('airspin-1a2b.local:3000', 'http://evil.example').allowed).toBe(false);
    expect(check('airspin-1a2b.local:3000', 'http://evil.example:3000').allowed).toBe(false);
  });

  test('denies an Origin with a different port', () => {
    expect(check('airspin-1a2b.local:3000', 'http://airspin-1a2b.local:4000').allowed).toBe(false);
    expect(check('airspin-1a2b.local:3000', 'http://airspin-1a2b.local').allowed).toBe(false);
  });

  test('denies the null Origin', () => {
    expect(check('airspin-1a2b.local:3000', 'null').allowed).toBe(false);
  });

  test('denies empty, malformed and non-http Origins', () => {
    expect(check('airspin-1a2b.local:3000', '').allowed).toBe(false);
    expect(check('airspin-1a2b.local:3000', 'not a url').allowed).toBe(false);
    expect(check('airspin-1a2b.local:3000', 'file://airspin-1a2b.local:3000').allowed).toBe(false);
  });
});

describe('createRateLimitedLogger', () => {
  test('logs each reason at most once per interval', () => {
    const lines = [];
    let currentTime = 0;
    const logReason = createRateLimitedLogger((line) => lines.push(line), 60000, () => currentTime);
    logReason('a'); logReason('a'); logReason('b');
    expect(lines).toEqual(['a', 'b']);
    currentTime = 61000;
    logReason('a');
    expect(lines).toEqual(['a', 'b', 'a']);
  });
});
