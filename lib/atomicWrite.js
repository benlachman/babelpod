/*
  Crash-safe file replacement. Writes to a temporary file in the same
  directory, fsyncs it, renames it over the target, then fsyncs the directory,
  so a power cut leaves either the complete old file or the complete new one.
*/

const fs = require('fs');
const path = require('path');

function writeFileAtomically(targetPath, contents) {
  const directory = path.dirname(targetPath);
  const temporaryPath = path.join(directory, `.${path.basename(targetPath)}.${process.pid}.tmp`);
  let temporaryFileDescriptor;
  try {
    temporaryFileDescriptor = fs.openSync(temporaryPath, 'w');
    fs.writeFileSync(temporaryFileDescriptor, contents);
    fs.fsyncSync(temporaryFileDescriptor);
    fs.closeSync(temporaryFileDescriptor);
    temporaryFileDescriptor = undefined;
    fs.renameSync(temporaryPath, targetPath);
  } catch (error) {
    if (temporaryFileDescriptor !== undefined) fs.closeSync(temporaryFileDescriptor);
    fs.rmSync(temporaryPath, { force: true });
    throw error;
  }
  const directoryFileDescriptor = fs.openSync(directory, 'r');
  try {
    fs.fsyncSync(directoryFileDescriptor);
  } finally {
    fs.closeSync(directoryFileDescriptor);
  }
}

module.exports = { writeFileAtomically };
