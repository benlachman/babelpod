// Stopping the server closes its AirPlay sessions first, for a bounded time.
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const ioClient = require('socket.io-client');
const { startServer } = require('./helpers/server');

const PRELOAD = path.join(__dirname, 'helpers', 'fakeAirplay.js');
// Far above the server's 500 ms so a busy machine passes, far below the helper's
// SIGKILL and the 60 s the never-closing stand-in takes
const EXIT_LIMIT_MILLISECONDS = 4000;

let directory, server, client, receivers;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'babelpod-shutdown-'));
  receivers = [];
  ['arecord', 'aplay'].forEach(name => fs.writeFileSync(path.join(directory, name),
    `#!${process.execPath}\nprocess.stdin.resume();\nsetInterval(() => process.stdout.write(Buffer.alloc(4096)), 23);\n`, { mode: 0o755 }));
});

afterEach(async () => {
  client?.disconnect();
  client = null;
  await server?.stop('SIGKILL');
  receivers.forEach(({ close }) => close());
  fs.rmSync(directory, { recursive: true, force: true });
});

// A local AirPlay 1 receiver. It answers every request with success, or never
// answers, and records the requests it was sent.
async function startReceiver({ answers = true } = {}) {
  const requests = [];
  const sockets = [];
  const listener = net.createServer(socket => {
    sockets.push(socket);
    socket.on('error', () => {});
    socket.on('data', data => {
      for (const [, method, sequence] of data.toString('latin1').matchAll(/([A-Z_]+) [^\r\n]*RTSP\/1\.0\r\nCSeq: (\d+)/g)) {
        requests.push(method);
        if (answers && method !== 'TEARDOWN') {
          socket.write(`RTSP/1.0 200 OK\r\nCSeq: ${sequence}\r\nSession: 1\r\n`
            + 'Transport: RTP/AVP/UDP;unicast;server_port=6001;control_port=6002;timing_port=6003\r\nContent-Length: 0\r\n\r\n');
        }
      }
    });
  });
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const receiver = {
    port: listener.address().port,
    requests,
    close: () => { sockets.forEach(socket => socket.destroy()); listener.close(); }
  };
  receivers.push(receiver);
  return receiver;
}

async function waitFor(condition, what) {
  const deadline = Date.now() + 10000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}\n${server.output.stdout}\n${server.output.stderr}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

function start(speakers, environment = {}) {
  return startServer({
    dataDirectory: directory,
    environment: {
      NODE_OPTIONS: `--require=${PRELOAD}`,
      FAKE_AIRPLAY_RECEIVERS: JSON.stringify(speakers),
      PATH: `${directory}${path.delimiter}${process.env.PATH}`,
      ...environment
    }
  });
}

// Connects as the owner; `client.state` is the state sent on connection.
async function connect() {
  client = ioClient(`http://localhost:${server.port}`, { forceNew: true, transports: ['websocket'], reconnection: false });
  client.errors = [];
  client.on('serverError', ({ message }) => client.errors.push(message));
  client.state = await new Promise((resolve, reject) => { client.once('state', resolve); client.once('connect_error', reject); });
}

async function selectOutputs(ids) {
  await connect();
  await waitFor(() => server.output.stdout.includes('AirPlay device discovered'), 'discovery');
  const selected = new Promise(resolve => client.on('output', ({ ids: now }) => { if (ids.every(id => now.includes(id))) resolve(); }));
  client.emit('setOutput', { ids });
  await selected;
}

// Sends the signal and gives the exit code and how long the exit took.
async function stopAndTime(signal) {
  const startedAt = Date.now();
  const code = await server.stop(signal);
  return { code, milliseconds: Date.now() - startedAt };
}

function expectCleanExit({ code, milliseconds }) {
  expect(code).toBe(0);
  expect(milliseconds).toBeLessThan(EXIT_LIMIT_MILLISECONDS);
  expect(server.output.stdout).not.toMatch(/dropped|exiting for systemd restart/);
  expect(server.output.stderr).not.toMatch(/dropped|stopped unexpectedly|exiting for systemd restart|Uncaught/);
  expect(client?.errors ?? []).toEqual([]);
}

test.each(['SIGTERM', 'SIGINT'])('%s sends TEARDOWN to a connected receiver and exits 0', async signal => {
  const receiver = await startReceiver();
  server = await start({ Speaker: receiver.port });
  await selectOutputs(['air:Speaker']);
  await waitFor(() => receiver.requests.includes('RECORD'), 'the session');
  expect(receiver.requests).not.toContain('TEARDOWN');

  expectCleanExit(await stopAndTime(signal));
  await waitFor(() => receiver.requests.includes('TEARDOWN'), 'TEARDOWN');
}, 30000);

test('a receiver that never answers does not delay the exit', async () => {
  const receiver = await startReceiver({ answers: false });
  server = await start({ Speaker: receiver.port });
  await selectOutputs(['air:Speaker']);
  await waitFor(() => receiver.requests.length > 0, 'the first request');
  expectCleanExit(await stopAndTime('SIGTERM'));
}, 30000);

describe('with a stand-in AirPlay library', () => {
  const speakers = { Kitchen: 7001, Office: 7002 };

  test('every session gets time to close, and the killed input and local output are not reported as failures', async () => {
    server = await start(speakers, { FAKE_AIRTUNES_CLOSE_MILLISECONDS: '100' });
    await selectOutputs(['air:Kitchen', 'air:Office', 'plughw:7,0']);
    client.emit('setInput', { id: 'plughw:9,0' });
    await new Promise(resolve => client.once('input', resolve));
    expectCleanExit(await stopAndTime('SIGTERM'));
    expect(server.output.stdout).toContain('closed 127.0.0.1:7001');
    expect(server.output.stdout).toContain('closed 127.0.0.1:7002');
    expect(server.output.stdout).toContain('Client disconnected'); // before the exit, so it can't ask for anything more
  }, 30000);

  test('a speaker that cannot be stopped does not keep the next one from closing', async () => {
    server = await start(speakers, { FAKE_AIRTUNES_CLOSE_MILLISECONDS: '100', FAKE_AIRTUNES_THROW_ON_STOP: '127.0.0.1:7001' });
    await selectOutputs(['air:Kitchen', 'air:Office']);
    expectCleanExit(await stopAndTime('SIGTERM'));
    expect(server.output.stderr).toContain('Error stopping AirPlay device 127.0.0.1:7001');
    expect(server.output.stdout).toContain('closed 127.0.0.1:7002');
  }, 30000);

  test('a speaker announced at a new address during the wait gets no new session', async () => {
    server = await start(speakers, { FAKE_AIRTUNES_CLOSE_MILLISECONDS: '100', FAKE_AIRPLAY_MOVE_ON_SIGTERM: '127.0.0.2' });
    await selectOutputs(['air:Kitchen']);
    expectCleanExit(await stopAndTime('SIGTERM'));
    expect(server.output.stdout).toContain('Kitchen moved from 127.0.0.1 to 127.0.0.2');
    expect(server.output.stdout).toContain('added 127.0.0.1:7001');
    expect(server.output.stdout).not.toContain('added 127.0.0.2');
  }, 30000);

  test('a session that never closes does not hold the exit', async () => {
    server = await start(speakers, { FAKE_AIRTUNES_CLOSE_MILLISECONDS: '60000' });
    await selectOutputs(['air:Kitchen']);
    expectCleanExit(await stopAndTime('SIGTERM'));
    expect(server.output.stdout).not.toContain('closed 127');
  }, 30000);

  test('a second signal exits at once', async () => {
    // The second signal arrives while the first is being handled. It must neither
    // wait (the session would close, and say so) nor run the shutdown again
    server = await start(speakers, { FAKE_AIRTUNES_CLOSE_MILLISECONDS: '200', FAKE_AIRTUNES_SIGNAL_ON_STOP: 'SIGINT' });
    await selectOutputs(['air:Kitchen']);
    expectCleanExit(await stopAndTime('SIGTERM'));
    expect(server.output.stdout).not.toContain('closed 127');
    expect(server.output.stdout.match(/Shutting down gracefully/g)).toHaveLength(1);
  }, 30000);

  test('with no speaker selected there is no wait and nothing is stopped', async () => {
    server = await start(speakers, { FAKE_AIRTUNES_CLOSE_MILLISECONDS: '0' });
    await connect();
    expectCleanExit(await stopAndTime('SIGTERM'));
    expect(Number(/exited (\d+) ms after SIGTERM/.exec(server.output.stdout)[1])).toBeLessThan(300);
    expect(server.output.stdout).not.toContain('closed 127');
  }, 30000);

  test('the saved default outputs are unchanged and loaded by the next start', async () => {
    const configFile = path.join(directory, 'babelpod.config.json');
    const defaultOutputIds = ['air:Office', 'air:Somewhere Else'];
    fs.writeFileSync(configFile, JSON.stringify({ defaultOutputIds }));
    server = await start(speakers, { FAKE_AIRTUNES_CLOSE_MILLISECONDS: '100' });
    await selectOutputs(['air:Kitchen', 'air:Office']); // Kitchen is not a default
    const before = fs.readFileSync(configFile);
    expectCleanExit(await stopAndTime('SIGTERM'));
    expect(fs.readFileSync(configFile).equals(before)).toBe(true);

    client.disconnect();
    server = await start(speakers, { FAKE_AIRTUNES_CLOSE_MILLISECONDS: '0' });
    await connect();
    expect(client.state.config.defaultOutputIds).toEqual(defaultOutputIds);
  }, 30000);

  test('an input gain change made just before the stop is saved', async () => {
    server = await start(speakers, { FAKE_AIRTUNES_CLOSE_MILLISECONDS: '100' });
    await selectOutputs(['air:Kitchen']);
    client.emit('setInputGain', { db: 12 });
    await new Promise(resolve => client.once('inputGain', resolve));
    expectCleanExit(await stopAndTime('SIGTERM'));
    expect(JSON.parse(fs.readFileSync(path.join(directory, 'babelpod.config.json'))).inputGainDb).toBe(12);
  }, 30000);
});
