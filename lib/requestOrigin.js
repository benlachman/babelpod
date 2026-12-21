const net = require('net');

const DEFAULT_PORTS = { 'http:': '80', 'https:': '443' };

// Splits a Host header value or URL host into lowercase hostname and port.
// IPv6 literals arrive in brackets ("[::1]:3000") and leave without them.
function splitHostAndPort(hostValue) {
  const value = String(hostValue).trim().toLowerCase();
  const bracketed = value.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (bracketed) {
    return { hostname: bracketed[1], port: bracketed[2] || '' };
  }
  const separatorIndex = value.lastIndexOf(':');
  if (separatorIndex !== -1 && value.indexOf(':') === separatorIndex) {
    return { hostname: value.slice(0, separatorIndex), port: value.slice(separatorIndex + 1) };
  }
  return { hostname: value, port: '' };
}

function withoutLocalSuffix(name) {
  return name.toLowerCase().replace(/\.local\.?$/, '');
}

// A DNS-rebinding attacker's Host is a domain they control, which is never
// under the mDNS-only ".local" suffix, so any ".local" name is safe to accept.
function isAllowedHostname(requestHostname, boxHostname, allowedHosts) {
  if (net.isIP(requestHostname)) return true;
  if (requestHostname === 'localhost') return true;
  if (/\.local\.?$/.test(requestHostname)) return true;
  if (boxHostname && withoutLocalSuffix(requestHostname) === withoutLocalSuffix(boxHostname)) return true;
  return allowedHosts.some((allowedHost) => String(allowedHost).toLowerCase() === requestHostname);
}

// Decides whether a request may reach the server.
//  - Host must be an IP literal, localhost, any ".local" name, this box's own
//    bare name, or listed in allowedHosts. Defeats DNS rebinding.
//  - Origin, when present, must be http(s) on the same host and port as Host.
//    Defeats cross-site WebSocket hijacking. A missing Origin is allowed
//    because native apps don't send one.
//  - While setupModeActive() returns true the Host check is skipped. The
//    provisioning captive portal answers every name (captive.apple.com and
//    so on), so no Host can be vetted. Not implemented yet; see
//    docs/firmware-image.md. The Origin check still applies.
// Returns { allowed: true } or { allowed: false, reason }.
function checkRequestOrigin({ hostHeader, originHeader, hostname, allowedHosts = [], setupModeActive = () => false }) {
  if (!hostHeader) {
    return { allowed: false, reason: 'missing Host header' };
  }
  const requestHost = splitHostAndPort(hostHeader);
  if (!setupModeActive() && !isAllowedHostname(requestHost.hostname, hostname, allowedHosts)) {
    return { allowed: false, reason: `Host "${hostHeader}" is not allowed` };
  }

  if (originHeader === undefined) {
    return { allowed: true };
  }

  let originUrl;
  try {
    originUrl = new URL(originHeader);
  } catch {
    return { allowed: false, reason: `Origin "${originHeader}" is not a valid origin` };
  }
  const defaultPort = DEFAULT_PORTS[originUrl.protocol];
  if (!defaultPort) {
    return { allowed: false, reason: `Origin "${originHeader}" is not http or https` };
  }
  const originHost = splitHostAndPort(originUrl.host);
  const originPort = originHost.port || defaultPort;
  const requestPort = requestHost.port || defaultPort;
  if (originHost.hostname !== requestHost.hostname || originPort !== requestPort) {
    return { allowed: false, reason: `Origin "${originHeader}" does not match Host "${hostHeader}"` };
  }
  return { allowed: true };
}

// Wraps a logging function so each distinct reason is logged at most once per
// interval, keeping a hostile page from flooding the journal.
function createRateLimitedLogger(writeLine, intervalMilliseconds = 60000, now = Date.now) {
  const lastLoggedAt = new Map();
  return (reason) => {
    const currentTime = now();
    const previous = lastLoggedAt.get(reason);
    if (previous !== undefined && currentTime - previous < intervalMilliseconds) return;
    lastLoggedAt.set(reason, currentTime);
    writeLine(reason);
  };
}

const DENIED_HOST_MESSAGE = 'Forbidden: this AirSpin answers on its IP address, localhost, *.local names, or names in allowedHosts';

module.exports = { DENIED_HOST_MESSAGE, checkRequestOrigin, createRateLimitedLogger, splitHostAndPort };
