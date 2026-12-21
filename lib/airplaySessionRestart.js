/*
  Restarting an AirPlay session that is on the wrong address (issue #59).

  An early mDNS announcement can carry only a link-local IPv6 address (fe80::),
  which cannot be connected to without the interface it belongs to. A session
  started on it fails, and the IPv4 address that arrives a moment later used to be
  ignored because the output was already selected. When a receiver's address
  changes, or a better one is waiting, an output that is selected but has no
  session that is ready is started again on the new address.
*/

const { outputForDevice } = require('./devices');

// The selected outputs that should be started again, given the receivers before
// and after an address change. A receiver counts when its address moved, or a
// better one is pending, and its session on the old address never became ready
// (still connecting, dropped, or never started). A session that is ready keeps
// streaming: the new address is applied when it stops.
function airplayOutputsToRestart({ devicesBefore, devicesAfter, unifiedOutputs, selectedOutputIds, readyDeviceKeys }) {
  const outputIds = new Set();
  devicesAfter.forEach(device => {
    const before = devicesBefore.find(({ name, port }) => name === device.name && port === device.port);
    if (!before) return;
    const addressMoved = before.host !== device.host;
    if (!addressMoved && !device.pendingHost) return;
    if (readyDeviceKeys.has(`${before.host}:${before.port}`)) return;
    const output = outputForDevice(unifiedOutputs, `${device.host}:${device.port}`);
    if (output && selectedOutputIds.includes(output.uiId)) outputIds.add(output.uiId);
  });
  return [...outputIds];
}

module.exports = { airplayOutputsToRestart };
