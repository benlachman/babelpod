/*
  Known BabelPod bugs found by the streaming test (tests/streaming/run.js). These are
  placeholders, skipped until the bug is fixed: they need a receiver that records what
  BabelPod sends it, which only the streaming job provides, so each one states the
  behaviour the streaming job must assert. Remove the placeholder when the fix lands and
  drop the matching workaround and TODO in run.js (see the issue for the evidence).
*/

describe('known issues', () => {
  // https://github.com/benlachman/babelpod/issues/58
  test.skip('setVolume sent while an AirPlay session is still connecting reaches the receiver (#58)', () => {
    // Streaming job, airplay1: emit setOutput, then setVolume { value: 100 } straight away
    // (no waiting), and expect the receiver's decoded tone at -15.01 dBFS +/- 1 dB,
    // i.e. the receiver logged a volume of 0 dB, not only the initial -15 dB.
    throw new Error('enable together with the removal of the TODO(#58) ordering in tests/streaming/run.js');
  });
});
