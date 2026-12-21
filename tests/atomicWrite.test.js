const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFileAtomically } = require('../lib/atomicWrite');
const { matterLogLevel } = require('../lib/plugController');

describe('writeFileAtomically', () => {
  let directory;
  beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'babelpod-atomic-')); });
  afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); });

  test('writes content and leaves no temporary file behind', () => {
    const target = path.join(directory, 'config.json');
    writeFileAtomically(target, '{"a":1}');
    expect(fs.readFileSync(target, 'utf8')).toBe('{"a":1}');
    expect(fs.readdirSync(directory)).toEqual(['config.json']);
  });

  test('replaces existing content', () => {
    const target = path.join(directory, 'config.json');
    fs.writeFileSync(target, 'old');
    writeFileAtomically(target, 'new');
    expect(fs.readFileSync(target, 'utf8')).toBe('new');
  });

  test('a failure before rename keeps the old file and removes the temporary file', () => {
    const target = path.join(directory, 'config.json');
    fs.writeFileSync(target, 'old');
    const renameSpy = jest.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('power cut'); });
    try {
      expect(() => writeFileAtomically(target, 'new')).toThrow('power cut');
    } finally {
      renameSpy.mockRestore();
    }
    expect(fs.readFileSync(target, 'utf8')).toBe('old');
    expect(fs.readdirSync(directory)).toEqual(['config.json']);
  });
});

describe('matterLogLevel', () => {
  test('defaults to info and follows valid LOG_LEVEL values', () => {
    expect(matterLogLevel(undefined)).toBe('info');
    expect(matterLogLevel('nonsense')).toBe('info');
    expect(matterLogLevel('DEBUG')).toBe('debug');
    expect(matterLogLevel('warn')).toBe('warn');
  });
});
