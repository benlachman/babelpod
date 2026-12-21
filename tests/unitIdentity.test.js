const { parseCpuSerial, generateUnitId, isStockHostname, defaultDisplayName } = require('../lib/unitIdentity');

const piZero2WCpuInfo = [
  'processor\t: 0',
  'BogoMIPS\t: 108.00',
  'Features\t: fp asimd evtstrm crc32 cpuid',
  'CPU implementer\t: 0x41',
  'CPU part\t: 0xd03',
  '',
  'Hardware\t: BCM2835',
  'Revision\t:902120',
  'Serial\t\t: 10000000a1b2c3d4',
  'Model\t\t: Raspberry Pi Zero 2 W Rev 1.0',
  ''
].join('\n');

const nonPiCpuInfo = [
  'processor\t: 0',
  'vendor_id\t: GenuineIntel',
  'model name\t: Intel(R) Core(TM) i7',
  ''
].join('\n');

describe('parseCpuSerial', () => {
  test('reads the serial from Pi Zero 2 W cpuinfo', () => {
    expect(parseCpuSerial(piZero2WCpuInfo)).toBe('10000000a1b2c3d4');
  });

  test('lowercases the serial', () => {
    expect(parseCpuSerial('Serial\t\t: 10000000A1B2C3D4\n')).toBe('10000000a1b2c3d4');
  });

  test('returns null when there is no Serial line', () => {
    expect(parseCpuSerial(nonPiCpuInfo)).toBeNull();
  });

  test('returns null for empty or missing text', () => {
    expect(parseCpuSerial('')).toBeNull();
    expect(parseCpuSerial(undefined)).toBeNull();
  });

  test('returns null for an all-zero-length or malformed serial', () => {
    expect(parseCpuSerial('Serial\t\t: 1234\n')).toBeNull();
    expect(parseCpuSerial('Serial\t\t: zzzzzzzzzzzzzzzz\n')).toBeNull();
  });
});

describe('generateUnitId', () => {
  test('returns 16 lowercase hex digits and differs between calls', () => {
    const first = generateUnitId();
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(generateUnitId()).not.toBe(first);
  });
});

describe('isStockHostname', () => {
  test.each(['raspberrypi', 'RaspberryPi', 'localhost', '', undefined])('%p is stock', (hostname) => {
    expect(isStockHostname(hostname)).toBe(true);
  });

  test('a custom hostname is not stock', () => {
    expect(isStockHostname('PattyPi')).toBe(false);
  });
});

describe('defaultDisplayName', () => {
  const unitId = '10000000a1b2c3d4';

  test.each(['raspberrypi', 'raspberrypi.local', 'localhost', ''])('stock hostname %p becomes AirSpin-XXXX', (hostname) => {
    expect(defaultDisplayName(hostname, unitId)).toBe('AirSpin-C3D4');
  });

  test('keeps a custom hostname', () => {
    expect(defaultDisplayName('PattyPi', unitId)).toBe('PattyPi');
    expect(defaultDisplayName('PattyPi.local', unitId)).toBe('PattyPi');
  });
});
