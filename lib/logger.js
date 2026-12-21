// Leveled logging: debug | info | warn | error (default: info). `debug` is for
// whole objects and chatty per-event lines; it is only printed with LOG_LEVEL=debug.
const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };

function createLogger(levelName, sinks = console) {
  const currentLogLevel = LOG_LEVELS[(levelName || 'info').toLowerCase()] ?? LOG_LEVELS.info;
  const writeAt = (level, write) => (...args) => { if (currentLogLevel <= LOG_LEVELS[level]) write(...args); };
  return {
    debug: writeAt('debug', (...args) => sinks.log(...args)),
    info: writeAt('info', (...args) => sinks.log(...args)),
    warn: writeAt('warn', (...args) => sinks.warn(...args)),
    error: writeAt('error', (...args) => sinks.error(...args)),
  };
}

// Config and request objects are logged whole at debug level, so anything that
// could be a secret is replaced first: Matter pairing codes, passcodes,
// discriminators and QR payloads, plus passwords, tokens, secrets and API keys.
const SECRET_FIELD_PATTERN = /pairing|passcode|discriminator|qr|password|token|secret|api_?key/i;

function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
    [key, SECRET_FIELD_PATTERN.test(key) && entry ? '[redacted]' : redactSecrets(entry)]));
}

// An error message that quotes a code (or its digits-only form) must not leak it.
function redactText(message, secrets) {
  return secrets.filter(Boolean).reduce((text, secret) => {
    const digits = String(secret).replace(/\D/g, '');
    return [String(secret), digits].filter(Boolean).reduce((result, needle) => result.split(needle).join('[redacted]'), text);
  }, String(message));
}

module.exports = { createLogger, LOG_LEVELS, redactSecrets, redactText };
