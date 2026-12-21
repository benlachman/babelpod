/*
  Audio helpers for the hardware-free streaming test (tests/streaming/).
  Raw PCM here is always 2-channel, signed 16-bit little-endian, 44.1 kHz.
*/

const SAMPLE_RATE = 44100;
const BYTES_PER_FRAME = 4;
const FULL_SCALE = 32768;
const SILENCE_FLOOR_DBFS = -90;

const TONE_FREQUENCY_HERTZ = 1000;
const TONE_PEAK_DBFS = -12;
// A sine's RMS is its peak minus 3.01 dB
const TONE_RMS_DBFS = TONE_PEAK_DBFS + 20 * Math.log10(Math.SQRT1_2);

// A whole number of seconds of a 1 kHz tone contains a whole number of
// cycles (44100 / 1000 = 44.1 samples per cycle, 10 cycles every 441 samples),
// so the file loops without a click.
function generateTone(seconds) {
  const frameCount = Math.round(seconds * SAMPLE_RATE);
  const buffer = Buffer.alloc(frameCount * BYTES_PER_FRAME);
  const amplitude = FULL_SCALE * 10 ** (TONE_PEAK_DBFS / 20);
  for (let frame = 0; frame < frameCount; frame++) {
    const sample = Math.round(amplitude * Math.sin(2 * Math.PI * TONE_FREQUENCY_HERTZ * frame / SAMPLE_RATE));
    buffer.writeInt16LE(sample, frame * BYTES_PER_FRAME);
    buffer.writeInt16LE(sample, frame * BYTES_PER_FRAME + 2);
  }
  return buffer;
}

function toDecibels(meanSquare) {
  if (meanSquare <= 0) return SILENCE_FLOOR_DBFS;
  return Math.max(SILENCE_FLOOR_DBFS, 10 * Math.log10(meanSquare));
}

// RMS level in dBFS of both channels over frames [startFrame, endFrame)
function rmsDbfs(buffer, startFrame = 0, endFrame = buffer.length / BYTES_PER_FRAME) {
  let sumOfSquares = 0;
  for (let frame = startFrame; frame < endFrame; frame++) {
    const left = buffer.readInt16LE(frame * BYTES_PER_FRAME) / FULL_SCALE;
    const right = buffer.readInt16LE(frame * BYTES_PER_FRAME + 2) / FULL_SCALE;
    sumOfSquares += left * left + right * right;
  }
  return toDecibels(sumOfSquares / (2 * (endFrame - startFrame)));
}

// RMS level of each consecutive window of `windowMilliseconds`
function windowLevels(buffer, windowMilliseconds) {
  const windowFrames = Math.round(SAMPLE_RATE * windowMilliseconds / 1000);
  const totalFrames = Math.floor(buffer.length / BYTES_PER_FRAME);
  const levels = [];
  for (let start = 0; start + windowFrames <= totalFrames; start += windowFrames) {
    levels.push(rmsDbfs(buffer, start, start + windowFrames));
  }
  return levels;
}

// Power of the left channel at one frequency (Goertzel algorithm), relative to
// the window's total power, so a pure tone at that frequency scores 1
function goertzelShare(buffer, startFrame, endFrame, frequencyHertz) {
  const coefficient = 2 * Math.cos(2 * Math.PI * frequencyHertz / SAMPLE_RATE);
  let previous = 0;
  let beforePrevious = 0;
  let totalPower = 0;
  for (let frame = startFrame; frame < endFrame; frame++) {
    const sample = buffer.readInt16LE(frame * BYTES_PER_FRAME) / FULL_SCALE;
    const current = sample + coefficient * previous - beforePrevious;
    beforePrevious = previous;
    previous = current;
    totalPower += sample * sample;
  }
  const frameCount = endFrame - startFrame;
  const power = previous * previous + beforePrevious * beforePrevious - coefficient * previous * beforePrevious;
  // A sine of amplitude A has total power A^2 * N / 2 and a Goertzel magnitude^2 of (A * N / 2)^2
  return totalPower === 0 ? 0 : (power * 2 / frameCount) / totalPower;
}

// Strongest frequency between lowHertz and highHertz, scanned in `stepHertz` steps
function dominantFrequency(buffer, startFrame, endFrame, { lowHertz = 100, highHertz = 8000, stepHertz = 5 } = {}) {
  let best = { frequencyHertz: 0, share: -1 };
  for (let frequencyHertz = lowHertz; frequencyHertz <= highHertz; frequencyHertz += stepHertz) {
    const share = goertzelShare(buffer, startFrame, endFrame, frequencyHertz);
    if (share > best.share) best = { frequencyHertz, share };
  }
  return best;
}

// Longest run of consecutive windows quieter than `thresholdDbfs`, in milliseconds
function longestGapMilliseconds(levels, windowMilliseconds, thresholdDbfs) {
  let longestRun = 0;
  let currentRun = 0;
  for (const level of levels) {
    currentRun = level < thresholdDbfs ? currentRun + 1 : 0;
    longestRun = Math.max(longestRun, currentRun);
  }
  return longestRun * windowMilliseconds;
}

module.exports = {
  SAMPLE_RATE,
  BYTES_PER_FRAME,
  TONE_FREQUENCY_HERTZ,
  TONE_PEAK_DBFS,
  TONE_RMS_DBFS,
  generateTone,
  rmsDbfs,
  windowLevels,
  dominantFrequency,
  longestGapMilliseconds,
};
