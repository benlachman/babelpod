/*
  Hardware-free streaming test: BabelPod -> real AirPlay receiver (shairport-sync).

  Starts the real server with a stand-in `arecord` that loops a 1 kHz tone,
  selects the receiver as an output over Socket.IO, streams for a while, and
  checks the PCM the receiver decoded. The receiver runs in a container
  (see .github/workflows/streaming.yml); its "pipe" output backend writes the
  decoded audio to the FIFO named by STREAMING_CAPTURE_FIFO.

  Environment:
    STREAMING_LABEL            airplay1 | airplay2 (names the artifacts)
    STREAMING_EXPECT_AIRPLAY2  "1" if BabelPod must use its AirPlay 2 path, "0" for RAOP
    STREAMING_RECEIVER_NAME    the receiver's AirPlay name (output id is "air:<name>")
    STREAMING_CAPTURE_FIFO     FIFO the receiver writes decoded PCM to
    STREAMING_ADVERTISE_AIRPLAY_PORT
                               classic (AirPlay 1) shairport-sync only advertises _raop._tcp, which
                               BabelPod does not browse. Set this to its RTSP port and the test
                               publishes the _airplay._tcp record (without AirPlay 2 features) that
                               a RAOP-only speaker with AirPlay discovery would, so BabelPod's
                               RAOP path runs against a real RAOP receiver.
    STREAMING_CONTAINER        container name, for `docker logs` (sender identifiers)
    STREAMING_REQUIRE_AUDIO    "0" if a run with no audio arriving is acceptable (default "1")
    STREAMING_SECONDS          how long to stream (default 60)
    STREAMING_OUTPUT_DIRECTORY where to write artifacts (default streaming-output/<label>)
*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { io: connectSocket } = require('socket.io-client');
const dnssd = require('dnssd2');
const audio = require('./audio');

const label = process.env.STREAMING_LABEL || 'airplay1';
const expectAirplay2 = process.env.STREAMING_EXPECT_AIRPLAY2 === '1';
const receiverName = process.env.STREAMING_RECEIVER_NAME || 'BabelPodTestReceiver';
const captureFifo = process.env.STREAMING_CAPTURE_FIFO;
const containerName = process.env.STREAMING_CONTAINER;
const advertiseAirplayPort = Number(process.env.STREAMING_ADVERTISE_AIRPLAY_PORT || 0);
// STREAMING_REQUIRE_AUDIO=0 accepts a run where no audio arrives (AirPlay 2 against
// shairport-sync, see README), but still checks any audio that does arrive
const requireAudio = process.env.STREAMING_REQUIRE_AUDIO !== '0';
const streamSeconds = Number(process.env.STREAMING_SECONDS || 60);
const outputDirectory = path.resolve(process.env.STREAMING_OUTPUT_DIRECTORY || path.join('streaming-output', label));
const serverPort = 3998;

// Pass/fail thresholds
const LEVEL_TOLERANCE_DB = 3;
const MINIMUM_FREQUENCY_SHARE = 0.8;
const FREQUENCY_TOLERANCE_HERTZ = 15;
const GAP_WINDOW_MILLISECONDS = 10;
const GAP_THRESHOLD_DBFS = -50;
const MAXIMUM_GAP_MILLISECONDS = 100;
const STARTUP_ALLOWANCE_SECONDS = 15;
const FIRST_AUDIO_TIMEOUT_SECONDS = 20;

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function waitUntil(condition, timeoutMilliseconds) {
  const deadline = Date.now() + timeoutMilliseconds;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await sleep(250);
  }
  return condition();
}

function waitForEvent(socket, event, predicate = () => true, timeoutMilliseconds = 60000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for '${event}'`));
    }, timeoutMilliseconds);
    function handler(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.on(event, handler);
  });
}

// Each chunk of decoded audio is stamped with its arrival time. A child shell
// opens the FIFO read-write (which never blocks, and keeps the FIFO from
// reporting end-of-file between writers) and copies it to us; a child, because
// a read blocked on a FIFO inside this process would keep it from exiting.
function startCapture(fifoPath, rawPath) {
  const rawDescriptor = fs.openSync(rawPath, 'w');
  const arrivals = [];
  let totalBytes = 0;
  const reader = spawn('sh', ['-c', 'exec 3<>"$0"; exec cat <&3', fifoPath], { stdio: ['ignore', 'pipe', 'inherit'] });
  reader.stdout.on('data', (chunk) => {
    fs.writeSync(rawDescriptor, chunk);
    totalBytes += chunk.length;
    arrivals.push({ atMilliseconds: Date.now(), bytes: chunk.length });
  });
  return {
    get totalBytes() { return totalBytes; },
    arrivals,
    stop() {
      reader.kill('SIGKILL');
      reader.stdout.removeAllListeners('data');
      fs.closeSync(rawDescriptor);
    },
  };
}

// Sender identifiers as shairport-sync logs them (log_verbosity 3): the RTSP
// request headers that name the sender, and the AirPlay 2 SETUP plist keys
const IDENTIFYING_HEADERS = /^(User-Agent|DACP-ID|Active-Remote|Client-Instance|X-Apple-[\w-]+)$/i;
const IDENTIFYING_PLIST_KEYS = /^(deviceID|sessionUUID|name|model|macAddress|osName|osVersion|osBuildVersion|sourceVersion)$/;
function dockerLogs() {
  const result = spawnSync('docker', ['logs', containerName], { encoding: 'utf8', maxBuffer: 1 << 28 });
  return `${result.stdout || ''}${result.stderr || ''}`;
}
function extractIdentifierLines(log) {
  const found = new Set();
  const lines = log.split('\n');
  lines.forEach((line, index) => {
    const header = /Type: "([^"]+)", content: "([^"]*)"/.exec(line);
    if (header && IDENTIFYING_HEADERS.test(header[1])) {
      found.add(`${header[1]}: ${header[2]}`);
      return;
    }
    const plistKey = /<key>([^<]+)<\/key>/.exec(line);
    const plistValue = /<(?:string|integer)>([^<]*)<\/(?:string|integer)>/.exec(lines[index + 1] || '');
    if (plistKey && plistValue && IDENTIFYING_PLIST_KEYS.test(plistKey[1])) {
      found.add(`SETUP ${plistKey[1]}: ${plistValue[1]}`);
    }
  });
  return [...found];
}

async function main() {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const workDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'babelpod-streaming-'));
  const failures = [];
  const check = (condition, message) => { if (!condition) failures.push(message); };

  // Input: a 10 second tone file, looped by the stand-in arecord
  const toneFile = path.join(workDirectory, 'tone.raw');
  fs.writeFileSync(toneFile, audio.generateTone(10));
  const binDirectory = path.join(workDirectory, 'bin');
  fs.mkdirSync(binDirectory);
  fs.writeFileSync(path.join(binDirectory, 'arecord'),
    `#!${process.execPath}\nrequire(${JSON.stringify(path.join(__dirname, 'fake-arecord.js'))});\n`, { mode: 0o755 });

  const rawPath = path.join(outputDirectory, 'receiver-capture.raw');
  const capture = startCapture(captureFifo, rawPath);

  let advertisement = null;
  if (advertiseAirplayPort) {
    advertisement = new dnssd.Advertisement(dnssd.tcp('airplay'), advertiseAirplayPort, {
      name: receiverName,
      // AirPlay 1 era feature flags: no AirPlay 2, no transient pairing (bit 48)
      txt: { deviceid: 'AA:BB:CC:DD:EE:01', features: '0x5A7FFFF7,0x1E', model: 'ShairportSync', srcvers: '220.68' },
    });
    advertisement.start();
  }

  const serverLogPath = path.join(outputDirectory, 'babelpod.log');
  const serverLog = fs.createWriteStream(serverLogPath);
  let serverLogText = '';
  const server = spawn(process.execPath, [path.join(__dirname, '..', '..', 'index.js')], {
    env: {
      ...process.env,
      PATH: `${binDirectory}${path.delimiter}${process.env.PATH}`,
      STREAMING_TONE_FILE: toneFile,
      BABEL_PORT: String(serverPort),
      DISABLE_PCM: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const pipe of [server.stdout, server.stderr]) {
    pipe.on('data', (data) => { serverLogText += data; serverLog.write(data); });
  }

  const socket = connectSocket(`http://localhost:${serverPort}`, { transports: ['websocket'], reconnectionDelay: 500, reconnectionDelayMax: 1000 });
  const serverErrors = [];
  socket.on('serverError', (payload) => serverErrors.push(payload.message));

  let summary = {};
  try {
    // Wait for the server, then for it to discover the receiver over mDNS.
    // Listeners go on before connecting: the server sends `state` immediately.
    const receiverId = `air:${receiverName}`;
    const ownerPromise = new Promise((resolve) => socket.once('state', (state) => resolve(state.sessionOwner)));
    const discoveredPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for BabelPod to discover "${receiverName}" over mDNS`)), 90000);
      const consider = ({ outputs }) => {
        const found = outputs.find((output) => output.id === receiverId);
        if (!found) return;
        clearTimeout(timer);
        resolve(found);
      };
      socket.on('state', consider);
      socket.on('outputs', consider);
    });
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      setTimeout(() => reject(new Error('Timed out connecting to BabelPod')), 30000);
    });
    const discovered = await discoveredPromise;
    console.log('Discovered receiver:', JSON.stringify(discovered));

    // The first client may already own the session; otherwise take it over
    if (socket.id !== (await ownerPromise)) {
      const sessionPromise = waitForEvent(socket, 'session', () => true, 5000);
      socket.emit('takeover');
      await sessionPromise;
    }

    socket.emit('setInput', { id: 'plughw:9,9' }); // served by the stand-in arecord
    await waitForEvent(socket, 'input', (payload) => payload.id === 'plughw:9,9', 10000);
    // Early mDNS announcements can carry only a link-local IPv6 address, which
    // cannot be connected to; BabelPod replaces it once the IPv4 record arrives
    const receiverHasIpv4Address = () => {
      const announcements = [...serverLogText.matchAll(/(?:discovered: .+ at|moved from \S+ to) (\S+)/g)];
      return /^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(announcements.at(-1)?.[1] || '');
    };
    await waitUntil(receiverHasIpv4Address, 30000);

    // Full volume (0 dB at the receiver) has to be set before the output is
    // selected: a setVolume sent while the session is still connecting is lost
    socket.emit('setVolume', { value: 100 });
    socket.emit('setOutput', { ids: [receiverId] });

    const streamStartedAt = Date.now();
    const audioArrived = await waitUntil(() => capture.totalBytes > 0, FIRST_AUDIO_TIMEOUT_SECONDS * 1000);
    if (audioArrived || requireAudio) await sleep(streamSeconds * 1000);
    const bytesAtStop = capture.totalBytes;
    const streamStoppedAt = Date.now();
    socket.emit('setOutput', { ids: [] });
    await sleep(2000);

    // ---- Analysis ----
    const pcm = fs.readFileSync(rawPath).subarray(0, bytesAtStop);
    const frameCount = Math.floor(pcm.length / audio.BYTES_PER_FRAME);
    const windowLevels = audio.windowLevels(pcm, GAP_WINDOW_MILLISECONDS);
    const firstAudibleWindow = windowLevels.findIndex((level) => level > GAP_THRESHOLD_DBFS);
    if (requireAudio) check(firstAudibleWindow >= 0, 'no audible audio reached the receiver (capture is silent or empty)');

    const identifiersLog = containerName ? dockerLogs() : '';
    const identifierLines = extractIdentifierLines(identifiersLog);
    fs.writeFileSync(path.join(outputDirectory, 'receiver.log'), identifiersLog);
    fs.writeFileSync(path.join(outputDirectory, 'sender-identifiers.txt'), `${identifierLines.join('\n')}\n`);

    summary = {
      label,
      capturedSeconds: frameCount / audio.SAMPLE_RATE,
      streamSeconds,
      discoveredReceiver: discovered,
      babelpodServerErrors: serverErrors,
      senderIdentifiers: identifierLines,
      audioStreamed: audioArrived,
    };
    if (!audioArrived && !requireAudio) {
      summary.noAudioNote = 'no audio arrived; only the handshake was verified';
      check(identifierLines.some((line) => line.startsWith('SETUP sessionUUID')),
        'the AirPlay 2 handshake never reached SETUP at the receiver');
    }

    if (firstAudibleWindow >= 0) {
      const activeStartFrame = Math.round(firstAudibleWindow * GAP_WINDOW_MILLISECONDS / 1000 * audio.SAMPLE_RATE);
      const activeLevels = windowLevels.slice(firstAudibleWindow);
      const activeSeconds = (frameCount - activeStartFrame) / audio.SAMPLE_RATE;
      const overallLevel = audio.rmsDbfs(pcm, activeStartFrame, frameCount);
      const middleFrame = activeStartFrame + Math.floor((frameCount - activeStartFrame) / 2);
      const analysisEnd = Math.min(frameCount, middleFrame + audio.SAMPLE_RATE);
      const dominant = audio.dominantFrequency(pcm, middleFrame, analysisEnd, { lowHertz: 100, highHertz: 4000 });
      const longestGap = audio.longestGapMilliseconds(activeLevels, GAP_WINDOW_MILLISECONDS, GAP_THRESHOLD_DBFS);
      const arrivalGaps = capture.arrivals.slice(1).map((arrival, index) => arrival.atMilliseconds - capture.arrivals[index].atMilliseconds);
      const longestArrivalGap = arrivalGaps.length ? Math.max(...arrivalGaps) : null;
      const startupSeconds = (capture.arrivals[0]?.atMilliseconds - streamStartedAt) / 1000;

      Object.assign(summary, {
        firstAudioAfterSeconds: Number(startupSeconds.toFixed(2)),
        activeSeconds: Number(activeSeconds.toFixed(2)),
        expectedRmsDbfs: Number(audio.TONE_RMS_DBFS.toFixed(2)),
        measuredRmsDbfs: Number(overallLevel.toFixed(2)),
        dominantFrequencyHertz: dominant.frequencyHertz,
        dominantFrequencyShare: Number(dominant.share.toFixed(4)),
        longestSilentGapMilliseconds: longestGap,
        longestArrivalGapMilliseconds: longestArrivalGap,
      });

      check(Math.abs(overallLevel - audio.TONE_RMS_DBFS) <= LEVEL_TOLERANCE_DB,
        `RMS level ${overallLevel.toFixed(2)} dBFS is not within ${LEVEL_TOLERANCE_DB} dB of ${audio.TONE_RMS_DBFS.toFixed(2)} dBFS`);
      check(Math.abs(dominant.frequencyHertz - audio.TONE_FREQUENCY_HERTZ) <= FREQUENCY_TOLERANCE_HERTZ,
        `dominant frequency ${dominant.frequencyHertz} Hz is not ${audio.TONE_FREQUENCY_HERTZ} Hz`);
      check(dominant.share >= MINIMUM_FREQUENCY_SHARE,
        `only ${(dominant.share * 100).toFixed(1)}% of the signal is at the dominant frequency`);
      check(longestGap <= MAXIMUM_GAP_MILLISECONDS,
        `longest silent gap ${longestGap} ms exceeds ${MAXIMUM_GAP_MILLISECONDS} ms`);
      check(activeSeconds >= streamSeconds - STARTUP_ALLOWANCE_SECONDS,
        `only ${activeSeconds.toFixed(1)} s of audio arrived in a ${streamSeconds} s stream`);
    }

    // The sender must have used the AirPlay generation this run is meant to cover
    const usedAirplay2 = /AirPlay 2 session to/.test(serverLogText);
    const usedRaop = /RAOP session to/.test(serverLogText);
    summary.babelpodSession = usedAirplay2 ? 'AirPlay 2' : usedRaop ? 'RAOP' : 'none';
    check(expectAirplay2 ? usedAirplay2 : usedRaop,
      `BabelPod used ${summary.babelpodSession}, expected ${expectAirplay2 ? 'AirPlay 2' : 'RAOP'}`);
    summary.streamWallClockSeconds = (streamStoppedAt - streamStartedAt) / 1000;
  } catch (error) {
    failures.push(`test aborted: ${error.message}`);
  } finally {
    socket.close();
    if (advertisement) advertisement.stop();
    server.kill('SIGTERM');
    capture.stop();
    serverLog.end();
  }

  summary.failures = failures;
  summary.passed = failures.length === 0;
  fs.writeFileSync(path.join(outputDirectory, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\n===== Streaming test (${label}) =====`);
  console.log(JSON.stringify({ ...summary, senderIdentifiers: undefined }, null, 2));
  console.log('\n----- Sender identifiers seen by the receiver -----');
  console.log((summary.senderIdentifiers || []).join('\n') || '(none logged)');
  if (failures.length) {
    console.error(`\nFAILED:\n - ${failures.join('\n - ')}`);
    console.error('\n----- BabelPod log (tail) -----');
    console.error(serverLogText.split('\n').slice(-60).join('\n'));
    process.exit(1);
  }
  console.log('\nPASSED');
  process.exit(0);
}

main().catch((error) => { console.error(error); process.exit(1); });
