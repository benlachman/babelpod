/*
  Test-only stand-in for `arecord`, used by tests/streaming/run.js.

  BabelPod spawns `arecord` to read its input. The streaming test puts a
  wrapper for this script first on PATH, so the server's production code runs
  unchanged while "recording" a looped raw S16_LE 44.1 kHz stereo file in
  real time (STREAMING_TONE_FILE). Nothing in index.js knows about it.
*/
const fs = require('fs');
const { SAMPLE_RATE, BYTES_PER_FRAME } = require('./audio');

const tone = fs.readFileSync(process.env.STREAMING_TONE_FILE);
const startedAt = process.hrtime.bigint();
let framesWritten = 0;
let position = 0;

setInterval(() => {
  const elapsedSeconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
  let framesDue = Math.floor(elapsedSeconds * SAMPLE_RATE) - framesWritten;
  while (framesDue > 0) {
    const bytesLeftInFile = tone.length - position;
    const bytes = Math.min(framesDue * BYTES_PER_FRAME, bytesLeftInFile);
    process.stdout.write(tone.subarray(position, position + bytes));
    position = (position + bytes) % tone.length;
    framesWritten += bytes / BYTES_PER_FRAME;
    framesDue -= bytes / BYTES_PER_FRAME;
  }
}, 10);

process.stdout.on('error', () => process.exit(0));
