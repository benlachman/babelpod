// Starts the real server against a hand-written config file and checks what
// it loads. Uses its own port and config path so it never touches the
// developer's babelpod.config.json.
const { spawn } = require('child_process');
const { io: ioClient } = require('socket.io-client');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3998;

function loadedConfigFor(fileContents) {
  const configPath = path.join(os.tmpdir(), `babelpod-config-test-${process.pid}-${Math.random()}.json`);
  if (fileContents !== null) fs.writeFileSync(configPath, JSON.stringify(fileContents));
  return new Promise((resolve, reject) => {
    const serverProcess = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], {
      env: { ...process.env, BABEL_PORT: String(PORT), DISABLE_PCM: '1', BABEL_CONFIG_PATH: configPath },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const finish = (error, config) => {
      serverProcess.kill('SIGKILL');
      fs.rmSync(configPath, { force: true });
      error ? reject(error) : resolve(config);
    };
    serverProcess.stdout.on('data', data => {
      if (!data.toString().includes('Babelpod listening')) return;
      const socket = ioClient(`http://localhost:${PORT}`, { forceNew: true, transports: ['websocket'] });
      socket.on('state', state => {
        socket.disconnect();
        finish(null, state.config);
      });
    });
    serverProcess.on('error', finish);
  });
}

describe('config loading validation', () => {
  test('idle limit is off by default with no config file', async () => {
    const config = await loadedConfigFor(null);
    expect(config.autoOffIdleEnabled).toBe(false);
    expect(config.autoOffIdleMinutes).toBe(30);
    expect(config.autoOffSilenceThresholdDb).toBe(-43);
  });

  test('hand-edited invalid values fall back to defaults', async () => {
    const config = await loadedConfigFor({
      autoOffIdleEnabled: 'false', autoOffIdleMinutes: 0, autoOffSilenceThresholdDb: -5
    });
    expect(config.autoOffIdleEnabled).toBe(false);
    expect(config.autoOffIdleMinutes).toBe(30);
    expect(config.autoOffSilenceThresholdDb).toBe(-43);
  });

  test('negative minutes and below-range thresholds fall back too', async () => {
    const config = await loadedConfigFor({ autoOffIdleMinutes: -10, autoOffSilenceThresholdDb: -120 });
    expect(config.autoOffIdleMinutes).toBe(30);
    expect(config.autoOffSilenceThresholdDb).toBe(-43);
  });

  test('valid values are kept', async () => {
    const config = await loadedConfigFor({
      autoOffIdleEnabled: true, autoOffIdleMinutes: 60, autoOffSilenceThresholdDb: -50
    });
    expect(config.autoOffIdleEnabled).toBe(true);
    expect(config.autoOffIdleMinutes).toBe(60);
    expect(config.autoOffSilenceThresholdDb).toBe(-50);
  });
});
