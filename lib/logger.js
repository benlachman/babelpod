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

module.exports = { createLogger, LOG_LEVELS };
