const crypto = require('crypto');

const STOCK_HOSTNAMES = ['raspberrypi', 'localhost', ''];

// Raspberry Pi boards report a 16 hex digit `Serial` line in /proc/cpuinfo.
// Returns it lowercased, or null on machines without one (non-Pi dev machines).
function parseCpuSerial(cpuInfoText) {
  const match = /^Serial\s*:\s*([0-9a-fA-F]{16})\s*$/m.exec(cpuInfoText || '');
  return match ? match[1].toLowerCase() : null;
}

// Fallback unit id with the same shape as a Pi serial: 16 random hex digits.
function generateUnitId() {
  return crypto.randomBytes(8).toString('hex');
}

function isStockHostname(hostname) {
  return STOCK_HOSTNAMES.includes((hostname || '').trim().toLowerCase());
}

// Stock hostnames are no use for telling units apart, so name the unit after
// the end of its id. Any other hostname is kept as it is.
function defaultDisplayName(hostname, unitId) {
  const cleanHostname = (hostname || '').replace('.local', '');
  if (!isStockHostname(cleanHostname)) return cleanHostname;
  return `AirSpin-${unitId.slice(-4).toUpperCase()}`;
}

module.exports = { parseCpuSerial, generateUnitId, isStockHostname, defaultDisplayName };
