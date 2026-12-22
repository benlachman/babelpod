// Preloaded into a server child process (NODE_OPTIONS=--require) so AirPlay can
// be tested without the LAN: discovery finds only the receivers in
// FAKE_AIRPLAY_RECEIVERS (JSON, name to local port), never a real speaker.
// With FAKE_AIRTUNES_CLOSE_MILLISECONDS the AirPlay library is replaced too, by
// one that logs "closed <key>" that long after each stop().
// FAKE_AIRTUNES_SIGNAL_ON_STOP makes it send this process that signal from stop(),
// and FAKE_AIRTUNES_THROW_ON_STOP makes stop() of that key throw.
// With FAKE_AIRPLAY_MOVE_ON_SIGTERM every receiver is announced again at that
// address shortly after SIGTERM. "exited <n> ms after SIGTERM" is logged on exit.
const { EventEmitter } = require('events');
const Module = require('module');
const { Writable } = require('stream');

class FakeBrowser extends EventEmitter {
  start() {
    if (this.started) return;
    this.started = true;
    setImmediate(() => this.announce('127.0.0.1'));
    const movedAddress = process.env.FAKE_AIRPLAY_MOVE_ON_SIGTERM;
    if (movedAddress) process.on('SIGTERM', () => setTimeout(() => this.announce(movedAddress), 20));
  }
  announce(address) {
    Object.entries(JSON.parse(process.env.FAKE_AIRPLAY_RECEIVERS)).forEach(([name, port]) => {
      this.emit('serviceUp', { fullname: `${name}._airplay._tcp.local.`, addresses: [address], port, txt: {} });
    });
  }
  stop() {}
}

class FakeAirTunes extends Writable {
  _write(chunk, encoding, callback) { callback(); }
  add(host, { port }) { console.log(`added ${host}:${port}`); }
  setVolume() {}
  stop(deviceKey) {
    if (deviceKey === process.env.FAKE_AIRTUNES_THROW_ON_STOP) throw new Error('stop failed');
    setTimeout(() => console.log(`closed ${deviceKey}`), Number(process.env.FAKE_AIRTUNES_CLOSE_MILLISECONDS));
    this.emit('device', deviceKey, 'stopped');
    if (process.env.FAKE_AIRTUNES_SIGNAL_ON_STOP) process.kill(process.pid, process.env.FAKE_AIRTUNES_SIGNAL_ON_STOP);
  }
}

// Measured in the process, so a busy machine's process start and exit don't count
process.once('SIGTERM', () => {
  const signalledAt = Date.now();
  process.on('exit', () => console.log(`exited ${Date.now() - signalledAt} ms after SIGTERM`));
});

const realLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'airtunes2' && process.env.FAKE_AIRTUNES_CLOSE_MILLISECONDS) return FakeAirTunes;
  const loaded = realLoad.call(this, request, ...rest);
  return request === 'dnssd2' ? { ...loaded, tcp: loaded.tcp, Browser: () => new FakeBrowser() } : loaded;
};
