/*
  Startup housekeeping for BABELPOD_DATA_DIR: one-time copy of data from the
  legacy location (the app directory) and cleanup of temporary files left by
  an interrupted atomic write.
*/

const fs = require('fs');
const path = require('path');

const LEGACY_ENTRIES = ['babelpod.config.json', '.matter-storage'];

// Copy (never move) config and Matter credentials from the legacy directory
// into the data directory, skipping anything the data directory already has.
function migrateLegacyData(legacyDirectory, dataDirectory, log = console) {
  const migrated = [];
  if (path.resolve(legacyDirectory) === path.resolve(dataDirectory)) return migrated;
  for (const entry of LEGACY_ENTRIES) {
    const source = path.join(legacyDirectory, entry);
    const destination = path.join(dataDirectory, entry);
    if (!fs.existsSync(source) || fs.existsSync(destination)) continue;
    fs.cpSync(source, destination, { recursive: true });
    log.info(`Copied ${source} to ${destination} (the original was left in place)`);
    migrated.push(entry);
  }
  return migrated;
}

function removeStaleTemporaryFiles(dataDirectory, log = console) {
  const removed = [];
  for (const entry of fs.readdirSync(dataDirectory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.tmp')) continue;
    fs.rmSync(path.join(dataDirectory, entry.name), { force: true });
    log.info(`Removed stale temporary file ${entry.name}`);
    removed.push(entry.name);
  }
  return removed;
}

module.exports = { migrateLegacyData, removeStaleTemporaryFiles };
