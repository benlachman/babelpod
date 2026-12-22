const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./helpers/server');

jest.setTimeout(30000);

const reportOptions = {
  NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require "${path.join(__dirname, 'helpers', 'reportAirTunesOptions.js')}"`
};

// Starts the server once on `dataDirectory` and returns what it gave the library
async function senderIdOnStart(dataDirectory) {
  const server = await startServer({ dataDirectory, environment: reportOptions });
  await server.stop();
  const reported = /AirTunes options: (.*)/.exec(server.output.stdout);
  return JSON.parse(reported[1])[0].senderId;
}

const storedUnitId = (dataDirectory) =>
  JSON.parse(fs.readFileSync(path.join(dataDirectory, 'babelpod.config.json'), 'utf8')).unitId;

describe('AirPlay sender id', () => {
  let dataDirectory;
  beforeEach(() => { dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'babelpod-sender-id-')); });
  afterEach(() => { fs.rmSync(dataDirectory, { recursive: true, force: true }); });

  test('the unit id is the sender id, and stays the same across a restart', async () => {
    const first = await senderIdOnStart(dataDirectory);
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(first).toBe(storedUnitId(dataDirectory));
    expect(await senderIdOnStart(dataDirectory)).toBe(first);
  });

  test.each([['empty', ''], ['malformed', 'not a unit id'], ['not a string', 42], ['null', null]])(
    'a stored unit id that is %s is replaced before the library sees it', async (_, unitId) => {
      fs.writeFileSync(path.join(dataDirectory, 'babelpod.config.json'), JSON.stringify({ unitId }));
      const senderId = await senderIdOnStart(dataDirectory);
      expect(senderId).toMatch(/^[0-9a-f]{16}$/);
      expect(senderId).toBe(storedUnitId(dataDirectory));
    });

  // 2.4.9-babelpod.5 has fixed sender identifiers and ignores the option. Moving to
  // babelpod.6 makes this fail: replace it then with one that expects the derived id.
  test('the pinned library ignores the option, so nothing changes yet', () => {
    const script = `
      const AirTunes = require('airtunes2');
      const dacpIdWith = (...options) => new AirTunes(...options).add('127.0.0.1', { port: 9, txt: [] }).rtsp.dacpId;
      const ids = [dacpIdWith(), dacpIdWith({ senderId: '0123456789abcdef' })];
      process.stdout.write('RESULT ' + JSON.stringify(ids), () => process.exit(0));`;
    const output = execFileSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 20000 });
    expect(JSON.parse(/RESULT (.*)/.exec(output)[1])).toEqual(['04F8191D99BEC6E9', '04F8191D99BEC6E9']);
  });
});
