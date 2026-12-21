/*
  Volume for AirPlay sessions that are still connecting.

  node_airtunes2 silently drops `setVolume` unless the receiver's RTSP session is
  playing: nothing is queued and nothing is reported. A volume change that arrives
  while a session connects (issue #58) would otherwise never reach the receiver,
  which keeps the level the session was added with.

  So a volume is only sent to a receiver that has reported `ready`. When it does,
  the current level is sent. Even then the session can still be finishing its own
  volume and progress requests (RAOP reports `ready` before it is playing), so a
  send is repeated until node_airtunes2 acknowledges it through the callback it
  only runs for a request it accepted. The latest level wins.
*/

const RETRY_MILLISECONDS = 200;
const MAXIMUM_ATTEMPTS = 25;

// `sendVolume(deviceKey, value, acknowledge)` passes the level to node_airtunes2.
function createAirplayVolumeSender({
  sendVolume,
  schedule = setTimeout,
  cancel = clearTimeout,
  retryMilliseconds = RETRY_MILLISECONDS,
  maximumAttempts = MAXIMUM_ATTEMPTS,
}) {
  const readyDeviceKeys = new Set();
  const latestValues = new Map();
  const retryTimers = new Map();

  function stopRetrying(deviceKey) {
    cancel(retryTimers.get(deviceKey));
    retryTimers.delete(deviceKey);
  }

  function attempt(deviceKey, attemptNumber) {
    stopRetrying(deviceKey);
    let acknowledged = false;
    try {
      sendVolume(deviceKey, latestValues.get(deviceKey), () => { acknowledged = true; });
    } catch (error) {
      forget(deviceKey);
      throw error;
    }
    retryTimers.set(deviceKey, schedule(() => {
      retryTimers.delete(deviceKey);
      if (!acknowledged && attemptNumber < maximumAttempts && readyDeviceKeys.has(deviceKey)) {
        attempt(deviceKey, attemptNumber + 1);
      }
    }, retryMilliseconds));
  }

  function forget(deviceKey) {
    readyDeviceKeys.delete(deviceKey);
    latestValues.delete(deviceKey);
    stopRetrying(deviceKey);
  }

  return {
    // The level wanted now. Sent at once to a ready receiver; otherwise it waits
    // for markReady, which is given the level then wanted.
    apply(deviceKey, value) {
      latestValues.set(deviceKey, value);
      if (readyDeviceKeys.has(deviceKey)) attempt(deviceKey, 1);
    },
    // The receiver reported `ready`: send it the level wanted now.
    markReady(deviceKey, value) {
      readyDeviceKeys.add(deviceKey);
      latestValues.set(deviceKey, value);
      attempt(deviceKey, 1);
    },
    // The session ended or was dropped.
    forget,
  };
}

module.exports = { createAirplayVolumeSender, RETRY_MILLISECONDS, MAXIMUM_ATTEMPTS };
