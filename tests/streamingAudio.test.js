const audio = require('./streaming/audio');

describe('streaming test audio helpers', () => {
  const tone = audio.generateTone(2);
  const frameCount = tone.length / audio.BYTES_PER_FRAME;

  test('the generated tone sits at the documented level', () => {
    expect(audio.rmsDbfs(tone)).toBeCloseTo(audio.TONE_RMS_DBFS, 1);
    expect(audio.TONE_RMS_DBFS).toBeCloseTo(-15.01, 1);
  });

  test('the dominant frequency of the tone is 1 kHz and carries nearly all its energy', () => {
    const dominant = audio.dominantFrequency(tone, 0, audio.SAMPLE_RATE);
    expect(dominant.frequencyHertz).toBe(1000);
    expect(dominant.share).toBeGreaterThan(0.99);
  });

  test('a different tone is not mistaken for 1 kHz', () => {
    const other = Buffer.alloc(audio.SAMPLE_RATE * audio.BYTES_PER_FRAME);
    for (let frame = 0; frame < audio.SAMPLE_RATE; frame++) {
      other.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 1500 * frame / audio.SAMPLE_RATE)), frame * audio.BYTES_PER_FRAME);
    }
    expect(audio.dominantFrequency(other, 0, audio.SAMPLE_RATE).frequencyHertz).toBe(1500);
  });

  test('a dropout is measured as a silent gap', () => {
    const damaged = Buffer.from(tone);
    const gapStartFrame = Math.round(0.5 * audio.SAMPLE_RATE);
    const gapFrames = Math.round(0.08 * audio.SAMPLE_RATE);
    damaged.fill(0, gapStartFrame * audio.BYTES_PER_FRAME, (gapStartFrame + gapFrames) * audio.BYTES_PER_FRAME);
    const levels = audio.windowLevels(damaged, 10);
    expect(audio.longestGapMilliseconds(levels, 10, -50)).toBe(80);
    expect(audio.longestGapMilliseconds(audio.windowLevels(tone, 10), 10, -50)).toBe(0);
    expect(frameCount).toBe(2 * audio.SAMPLE_RATE);
  });

  test('the tone loops without a discontinuity', () => {
    const tenSeconds = audio.generateTone(10);
    const last = tenSeconds.readInt16LE(tenSeconds.length - audio.BYTES_PER_FRAME);
    const first = tenSeconds.readInt16LE(0);
    expect(first).toBe(0);
    expect(Math.abs(last)).toBeLessThan(2000); // one sample before a zero crossing
  });
});
